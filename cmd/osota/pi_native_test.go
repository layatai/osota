package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/quic-go/http3"
)

func TestHTTP3PiNative(t *testing.T) {
	library := os.Getenv("OSOTA_PI_NATIVE_TEST_LIBRARY")
	if library == "" {
		t.Skip("set OSOTA_PI_NATIVE_TEST_LIBRARY for native execution over real HTTP/3")
	}
	base := t.TempDir()
	assets := filepath.Join(base, "assets")
	if err := os.Mkdir(assets, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assets, "index.html"), []byte("<title>Osota</title>"), 0600); err != nil {
		t.Fatal(err)
	}
	cert, key, roots := certificate(t, base)
	reserve, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := reserve.Addr().String()
	_ = reserve.Close()
	origin := "https://" + address
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- serve(ctx, []string{"-dev", "-listen", address, "-origin", origin, "-assets", assets, "-data", filepath.Join(base, "data"), "-cert", cert, "-key", key, "-pi-native-library", library})
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("server: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("server did not close native sessions")
		}
	})
	transport := &http3.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}
	defer transport.Close()
	client := &http.Client{Transport: transport, Timeout: 2 * time.Second}
	deadline := time.Now().Add(5 * time.Second)
	for {
		response, err := client.Get(origin + "/api/pi")
		if err == nil {
			_ = response.Body.Close()
			if response.StatusCode != 200 || response.ProtoMajor != 3 {
				t.Fatalf("native status %s %s", response.Status, response.Proto)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}
	call := func(method, path string, value any, target any) int {
		t.Helper()
		var body bytes.Buffer
		if value != nil {
			if err := json.NewEncoder(&body).Encode(value); err != nil {
				t.Fatal(err)
			}
		}
		request, err := http.NewRequest(method, origin+path, &body)
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Origin", origin)
		request.Header.Set("Content-Type", "application/json")
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		if response.ProtoMajor != 3 {
			t.Fatalf("not HTTP/3: %s", response.Proto)
		}
		if target != nil {
			if err := json.NewDecoder(response.Body).Decode(target); err != nil {
				t.Fatal(err)
			}
		}
		return response.StatusCode
	}
	var session struct {
		ID string `json:"id"`
	}
	if code := call("POST", "/api/pi/sessions", nil, &session); code != 201 {
		t.Fatalf("create %d", code)
	}
	defer call("DELETE", "/api/pi/sessions/"+session.ID, nil, nil)
	if code := call("POST", "/api/pi/sessions/"+session.ID+"/commands", map[string]string{"op": "prompt", "text": "HTTP/3 世界 🦀"}, nil); code != 202 {
		t.Fatalf("prompt %d", code)
	}
	cursor := uint64(0)
	var answer strings.Builder
	finished := false
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && !finished {
		var reply struct {
			Cursor uint64 `json:"cursor"`
			Events []struct {
				Event struct {
					Type  string `json:"type"`
					Delta string `json:"delta"`
				} `json:"event"`
			} `json:"events"`
		}
		number, _ := json.Marshal(cursor)
		if code := call("GET", "/api/pi/sessions/"+session.ID+"/events?after="+string(number), nil, &reply); code != 200 {
			t.Fatalf("poll %d", code)
		}
		cursor = reply.Cursor
		for _, item := range reply.Events {
			if item.Event.Type == "text_delta" {
				answer.WriteString(item.Event.Delta)
			}
			if item.Event.Type == "agent_end" {
				finished = true
			}
		}
		if !finished {
			time.Sleep(20 * time.Millisecond)
		}
	}
	if !finished || answer.String() != "Native Pi 🦀: HTTP/3 世界 🦀" {
		t.Fatalf("native HTTP/3 response %q complete=%v", answer.String(), finished)
	}
}
