package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"

	"osota/internal/terminal"
)

func TestOwnerAndTransportGuards(t *testing.T) {
	const origin = "https://osota.example"
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	check := protect("osota.example", origin, false, func(r *http.Request, protocol string) bool {
		return r.RemoteAddr == "100.64.0.2:1234" && protocol == r.Header.Get("Test-Transport")
	}, `h3=":443"; ma=3600`, next)
	for _, test := range []struct {
		name, method, target, from, proto, peer string
		code                                    int
	}{
		{"bootstrap", "GET", origin + "/", "", "tcp", "100.64.0.2:1234", 204},
		{"api over tcp", "GET", origin + "/api/files", "", "tcp", "100.64.0.2:1234", 421},
		{"api over quic", "GET", origin + "/api/files", "", "udp", "100.64.0.2:1234", 204},
		{"health over tcp", "GET", origin + "/api/health", "", "tcp", "100.64.0.2:1234", 421},
		{"health different owner", "GET", origin + "/api/health", "", "udp", "100.64.0.4:1234", 403},
		{"Linux catalog different owner", "GET", origin + "/api/linux-apps", "", "udp", "100.64.0.4:1234", 403},
		{"agent usage different owner", "GET", origin + "/api/agent-usage", "", "udp", "100.64.0.4:1234", 403},
		{"tailnet different owner", "GET", origin + "/api/tailscale", "", "udp", "100.64.0.4:1234", 403},
		{"manifest different owner", "GET", origin + "/manifest.webmanifest", "", "tcp", "100.64.0.4:1234", 403},
		{"cross origin", "PUT", origin + "/api/file", "https://other.example", "udp", "100.64.0.2:1234", 403},
		{"different owner", "GET", origin + "/", "", "udp", "100.64.0.4:1234", 403},
		{"wrong host", "GET", "https://other.example/", "", "tcp", "100.64.0.2:1234", 403},
		{"terminal tcp", "CONNECT", origin + "/terminal", origin, "tcp", "100.64.0.2:1234", 421},
		{"remote desktop discovery over tcp", "GET", origin + "/remote-desktop", "", "tcp", "100.64.0.2:1234", 204},
		{"remote desktop tcp", "CONNECT", origin + "/remote-desktop", origin, "tcp", "100.64.0.2:1234", 421},
		{"remote desktop different owner", "CONNECT", origin + "/remote-desktop", origin, "udp", "100.64.0.4:1234", 403},
		{"wayland discovery over tcp", "GET", origin + waylandDesktopPath, "", "tcp", "100.64.0.2:1234", 204},
		{"wayland tcp", "CONNECT", origin + waylandDesktopPath, origin, "tcp", "100.64.0.2:1234", 421},
		{"wayland wrong origin", "CONNECT", origin + waylandDesktopPath, "https://other.example", "udp", "100.64.0.2:1234", 403},
		{"wayland different owner", "CONNECT", origin + waylandDesktopPath, origin, "udp", "100.64.0.4:1234", 403},
	} {
		t.Run(test.name, func(t *testing.T) {
			r := httptest.NewRequest(test.method, test.target, nil)
			if test.method == "CONNECT" {
				r.Host, r.URL.Path = "osota.example", strings.TrimPrefix(test.target, origin)
			}
			r.RemoteAddr = test.peer
			r.Header.Set("Origin", test.from)
			r.Header.Set("Test-Transport", test.proto)
			if test.proto == "udp" {
				r.ProtoMajor = 3
			}
			w := httptest.NewRecorder()
			check.ServeHTTP(w, r)
			if w.Code != test.code {
				t.Fatalf("got %d, want %d", w.Code, test.code)
			}
			if test.name == "bootstrap" && !strings.Contains(w.Header().Get("Alt-Svc"), "h3=") {
				t.Fatalf("missing HTTP/3 advertisement: %v", w.Header())
			}
			if test.name == "bootstrap" {
				policy := w.Header().Get("Content-Security-Policy")
				for _, directive := range []string{"img-src 'self' data: https: http:;", "manifest-src 'self';"} {
					if !strings.Contains(policy, directive) {
						t.Fatalf("content security policy missing %q: %s", directive, policy)
					}
				}
			}
		})
	}
}

func TestHTTP3FilesAndTerminalReconnect(t *testing.T) {
	base, err := os.MkdirTemp("", "osota-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	assets := filepath.Join(base, "assets")
	if err := os.MkdirAll(assets, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assets, "index.html"), []byte("<title>Osota</title>"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assets, "manifest.webmanifest"), []byte(`{"name":"Osota"}`), 0600); err != nil {
		t.Fatal(err)
	}
	usage := filepath.Join(base, "agent-usage")
	if err := os.Mkdir(usage, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(usage, "codex.json"), []byte(`{"schemaVersion":1,"id":"codex","name":"Codex","ready":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	data := filepath.Join(base, "data")
	socket := filepath.Join(base, "relay.sock")
	_ = os.Mkdir(data, 0700)
	cert, key, roots := certificate(t, base)

	reserve, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := reserve.Addr().String()
	reserve.Close()
	origin := "https://" + addr
	ctx, cancel := context.WithCancel(context.Background())
	app := make(chan error, 1)
	go func() {
		app <- serve(ctx, []string{"-dev", "-remote-windows-demo", "-listen", addr, "-origin", origin, "-assets", assets, "-data", data, "-cert", cert, "-key", key, "-terminal-socket", socket, "-agent-usage-dir", usage})
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-app:
			if err != nil {
				t.Errorf("app: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("app did not stop")
		}
	})

	tlsClient := &tls.Config{RootCAs: roots}
	tcp := &http.Client{Transport: &http.Transport{TLSClientConfig: tlsClient}, Timeout: 2 * time.Second}
	deadline := time.Now().Add(5 * time.Second)
	for {
		response, err := tcp.Get(origin + "/")
		if err == nil {
			_ = response.Body.Close()
			if response.StatusCode != 200 || !strings.Contains(response.Header.Get("Alt-Svc"), "h3=") {
				t.Fatalf("bootstrap status %d, headers %v", response.StatusCode, response.Header)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("bootstrap: %v", err)
		}
		time.Sleep(30 * time.Millisecond)
	}

	relay := make(chan error, 1)
	workspace := filepath.Join(data, "workspace")
	go func() { relay <- terminal.Serve(ctx, terminal.Config{Socket: socket, Workspace: workspace}) }()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-relay:
			if err != nil {
				t.Errorf("relay: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("relay did not stop")
		}
		_ = exec.Command("tmux", "-S", filepath.Join(base, "tmux.sock"), "kill-server").Run()
	})
	for {
		if _, err := os.Stat(socket); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("relay did not start")
		}
		time.Sleep(20 * time.Millisecond)
	}

	h3 := &http3.Transport{TLSClientConfig: tlsClient}
	defer h3.Close()
	client := &http.Client{Transport: h3, Timeout: 5 * time.Second}
	response, err := client.Get(origin + "/api/files")
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 200 || response.ProtoMajor != 3 {
		t.Fatalf("HTTP/3 files: %s %s", response.Status, response.Proto)
	}
	response.Body.Close()

	for _, test := range []struct {
		path, header, value string
		status              int
	}{
		{"/api/health", "Cache-Control", "no-store", 204},
		{"/api/agent-usage", "Cache-Control", "no-store", 200},
		{"/api/tailscale", "Cache-Control", "no-store", 204},
		{"/manifest.webmanifest", "Content-Type", "application/manifest+json", 200},
	} {
		response, err := client.Get(origin + test.path)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != test.status || response.Header.Get(test.header) != test.value {
			t.Fatalf("%s: %s, %s=%q", test.path, response.Status, test.header, response.Header.Get(test.header))
		}
	}

	t.Run("remote desktop", func(t *testing.T) {
		transport := &webtransport.Transport{TLSClientConfig: tlsClient}
		defer transport.Close()
		checkRemoteDesktop(t, transport, origin)
	})

	withTerminal := func(slot byte, run func(*webtransport.Stream)) {
		t.Helper()
		transport := &webtransport.Transport{TLSClientConfig: tlsClient}
		defer transport.Close()
		timeout, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		_, session, err := transport.Dial(timeout, origin+"/terminal", http.Header{"Origin": {origin}})
		if err != nil {
			t.Fatal(err)
		}
		defer session.CloseWithError(0, "")
		stream, err := session.OpenStreamSync(timeout)
		if err != nil {
			t.Fatal(err)
		}
		defer stream.Close()
		if err := stream.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
			t.Fatal(err)
		}
		greeting := []byte{0, 100, 0, 24}
		if slot != 1 {
			greeting = append(greeting, slot)
		}
		frame(t, stream, 2, greeting)
		run(stream)
	}
	pidPattern := regexp.MustCompile(`osota_pid_([0-9]+)`)
	var pid1 string
	withTerminal(1, func(stream *webtransport.Stream) {
		frame(t, stream, 1, []byte("printf 'osota_pid_%s\\n' \"$$\"; printf 'hello from terminal' > shared.txt; "+
			"while [ ! -e resume-gate ]; do sleep 0.05; done; printf 'osota_continued_%s\\n' \"$$\"\r"))
		pid1 = terminalOutput(t, stream, pidPattern)
	})

	deadline = time.Now().Add(5 * time.Second)
	for {
		response, err := client.Get(origin + "/api/file?path=shared.txt")
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(response.Body)
		_ = response.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		if response.StatusCode == 200 && bytes.Contains(body, []byte("hello from terminal")) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("file created in the shell: %s %q", response.Status, body)
		}
		time.Sleep(25 * time.Millisecond)
	}
	var pid2 string
	withTerminal(2, func(stream *webtransport.Stream) {
		// Tab 1 is still waiting for resume-gate; tab 2 must have its own shell.
		frame(t, stream, 1, []byte("printf 'osota_pid_%s\\n' \"$$\"\r"))
		pid2 = terminalOutput(t, stream, pidPattern)
		if pid2 == pid1 {
			t.Fatal("terminal tabs share a shell process")
		}
	})
	withTerminal(2, func(stream *webtransport.Stream) {
		if restored := terminalOutput(t, stream, pidPattern); restored != pid2 {
			t.Fatalf("tab 2 reopened in PID %s, want %s", restored, pid2)
		}
	})
	withTerminal(1, func(stream *webtransport.Stream) {
		// Restore the screen before releasing the command that ran through detach.
		if restored := terminalOutput(t, stream, pidPattern); restored != pid1 {
			t.Fatalf("replay PID %s, want %s", restored, pid1)
		}
		if err := os.WriteFile(filepath.Join(workspace, "resume-gate"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		if continued := terminalOutput(t, stream, regexp.MustCompile(`osota_continued_([0-9]+)`)); continued != pid1 {
			t.Fatalf("command continued in PID %s, want %s", continued, pid1)
		}
	})
}

func frame(t *testing.T, w io.Writer, kind byte, body []byte) {
	t.Helper()
	message := append([]byte{kind, 0, 0, 0, 0}, body...)
	binary.BigEndian.PutUint32(message[1:], uint32(len(body)))
	if _, err := w.Write(message); err != nil {
		t.Fatal(err)
	}
}

func terminalOutput(t *testing.T, r io.Reader, pattern *regexp.Regexp) string {
	t.Helper()
	var seen []byte
	chunk := make([]byte, 4096)
	for len(seen) < 1024*1024 {
		n, err := r.Read(chunk)
		seen = append(seen, chunk[:n]...)
		if match := pattern.FindSubmatch(seen); match != nil {
			return string(match[1])
		}
		if err != nil {
			t.Fatalf("terminal output %s: %v (%q)", pattern, err, seen)
		}
	}
	t.Fatal(errors.New("unexpected volume of terminal output"))
	return ""
}

func certificate(t *testing.T, dir string) (string, string, *x509.CertPool) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour), IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	certPath, keyPath := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certPath, cert, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0600); err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(cert) {
		t.Fatal(fmt.Errorf("invalid generated test certificate"))
	}
	return certPath, keyPath, roots
}
