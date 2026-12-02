package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
	"tailscale.com/client/local"

	"osota/internal/browser"
	"osota/internal/pinative"
	"osota/internal/remotedesktop"
	"osota/internal/terminal"
	"osota/internal/workspace"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var err error
	if len(os.Args) > 1 && os.Args[1] == "terminal" {
		flags := flag.NewFlagSet("terminal", flag.ExitOnError)
		socket := flags.String("socket", "data/run/terminal.sock", "workspace Unix socket")
		dir := flags.String("workspace", "data/workspace", "initial working directory")
		loginShell := flags.String("login-shell", "", "absolute path to the host login shell")
		_ = flags.Parse(os.Args[2:])
		err = terminal.Serve(ctx, terminal.Config{
			Socket: *socket, Workspace: *dir, LoginShell: *loginShell, Tmux: os.Getenv("OSOTA_TMUX"),
		})
	} else if len(os.Args) > 1 && os.Args[1] == "linux-apps" {
		flags := flag.NewFlagSet("linux-apps", flag.ExitOnError)
		socket := flags.String("socket", "", "private Unix socket for the desktop gateway")
		apps := flags.String("apps", "", "path to the Linux Apps allowlist")
		workspace := flags.String("workspace", "", "initial working directory")
		_ = flags.Parse(os.Args[2:])
		err = remotedesktop.ServeX11(ctx, remotedesktop.X11Config{Socket: *socket, AppsFile: *apps, Workspace: *workspace})
	} else {
		err = serve(ctx, os.Args[1:])
	}
	if err != nil {
		slog.Error("osota stopped", "error", err)
		os.Exit(1)
	}
}

type config struct {
	address, origin, assets, data, socket, owner, cert, key, piLibrary string
	dev                                                                bool
}

const remoteDesktopPath = "/remote-desktop"
const waylandDesktopPath = remoteDesktopPath + "/wayland"

func serve(ctx context.Context, args []string) error {
	listen := flag.NewFlagSet("osota", flag.ContinueOnError)
	cfg := config{}
	listen.StringVar(&cfg.address, "listen", "127.0.0.1:8443", "exact IP address and port for TCP and QUIC")
	listen.StringVar(&cfg.origin, "origin", "https://127.0.0.1:8443", "canonical HTTPS browser origin")
	listen.StringVar(&cfg.assets, "assets", "web/dist", "Bun frontend build")
	listen.StringVar(&cfg.data, "data", "data", "persistent data directory")
	listen.StringVar(&cfg.socket, "terminal-socket", "", "workspace Unix socket (default: data/run/terminal.sock)")
	listen.StringVar(&cfg.owner, "owner", "", "Tailscale owner login")
	listen.StringVar(&cfg.cert, "cert", "", "TLS certificate file")
	listen.StringVar(&cfg.key, "key", "", "TLS key file")
	listen.StringVar(&cfg.piLibrary, "pi-native-library", os.Getenv("OSOTA_PI_NATIVE_LIBRARY"), "optional absolute path to the trusted Pi Native ABI 1 shared library")
	listen.BoolVar(&cfg.dev, "dev", false, "allow the local loopback preview")
	remoteDemo := listen.Bool("remote-windows-demo", false, "enable the synthetic remote desktop fixture in the loopback preview")
	desktopSocket := listen.String("remote-desktop-socket", os.Getenv("OSOTA_REMOTE_DESKTOP_SOCKET"), "optional private Linux Apps agent socket")
	waylandSocket := listen.String("wayland-desktop-socket", os.Getenv("OSOTA_WAYLAND_DESKTOP_SOCKET"), "optional private Wayland preview agent socket")
	agentUsageDir := listen.String("agent-usage-dir", os.Getenv("OSOTA_AGENT_USAGE_DIR"), "optional Omarchy agent usage cache directory")
	if err := listen.Parse(args); err != nil {
		return err
	}
	if *remoteDemo && !cfg.dev {
		return errors.New("remote windows demo requires -dev")
	}
	agents := []struct{ path, socket string }{{remoteDesktopPath, *desktopSocket}, {waylandDesktopPath, *waylandSocket}}
	for _, agent := range agents {
		if agent.socket != "" && (*remoteDemo || !filepath.IsAbs(agent.socket)) {
			return errors.New("remote desktop needs an absolute agent socket and cannot run with the demo")
		}
	}
	if *desktopSocket != "" && filepath.Clean(*desktopSocket) == filepath.Clean(*waylandSocket) {
		return errors.New("remote desktop agents need distinct sockets")
	}
	if *agentUsageDir != "" && !filepath.IsAbs(*agentUsageDir) {
		return errors.New("agent usage needs an absolute cache directory")
	}
	if cfg.socket == "" {
		cfg.socket = filepath.Join(cfg.data, "run", "terminal.sock")
	}
	addr, err := netip.ParseAddrPort(cfg.address)
	if err != nil || addr.Port() == 0 {
		return errors.New("listen must specify an IP and nonzero port")
	}
	origin, err := url.Parse(cfg.origin)
	if err != nil || origin.Scheme != "https" || origin.Host == "" || origin.User != nil || origin.RequestURI() != "/" || origin.Fragment != "" || cfg.origin != "https://"+origin.Host {
		return errors.New("origin must be an HTTPS origin without a path")
	}
	originPort := origin.Port()
	if originPort == "" {
		originPort = "443"
	}
	if originPort != fmt.Sprint(addr.Port()) {
		return errors.New("origin and listener ports must match")
	}
	authorise, err := ownerCheck(ctx, cfg, addr.Addr())
	if err != nil {
		return err
	}
	if cfg.cert == "" || cfg.key == "" {
		return errors.New("TLS certificate and key are required")
	}
	certificate, err := tls.LoadX509KeyPair(cfg.cert, cfg.key)
	if err != nil {
		return err
	}
	tlsConfig := &tls.Config{
		MinVersion: tls.VersionTLS13,
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			cert, err := tls.LoadX509KeyPair(cfg.cert, cfg.key)
			return &cert, err
		},
	}

	if _, err := os.Stat(filepath.Join(cfg.assets, "index.html")); err != nil {
		return fmt.Errorf("frontend build: %w", err)
	}
	workspaceDir := filepath.Join(cfg.data, "workspace")
	if err := seedWorkspace(workspaceDir); err != nil {
		return err
	}
	privatePaths := []string{cfg.data, filepath.Join(filepath.Dir(cfg.data), "config"), cfg.cert, cfg.key, cfg.assets}
	if *agentUsageDir != "" {
		privatePaths = append(privatePaths, *agentUsageDir)
	}
	for _, agent := range agents {
		if agent.socket != "" {
			privatePaths = append(privatePaths, filepath.Dir(agent.socket))
		}
	}
	if cfg.piLibrary != "" {
		privatePaths = append(privatePaths, cfg.piLibrary)
	}
	if executable, err := os.Executable(); err == nil {
		privatePaths = append(privatePaths, executable)
	}
	locations, err := workspace.OpenLocations(workspaceDir, filepath.Join(cfg.data, "app", "folders.json"), privatePaths...)
	if err != nil {
		return fmt.Errorf("file locations: %w", err)
	}
	defer locations.Close()
	notes, err := workspace.OpenNotes(filepath.Join(cfg.data, "app"))
	if err != nil {
		return err
	}
	defer notes.Close()

	tcp, err := net.Listen("tcp", cfg.address)
	if err != nil {
		return err
	}
	defer tcp.Close()
	udp, err := net.ListenPacket("udp", cfg.address)
	if err != nil {
		return err
	}
	defer udp.Close()

	quicTLS := tlsConfig.Clone()
	quicTLS.NextProtos = []string{http3.NextProtoH3}
	h3 := &http3.Server{
		Addr: cfg.address, TLSConfig: quicTLS, MaxHeaderBytes: 32 * 1024, IdleTimeout: 2 * time.Minute,
		QUICConfig: &quic.Config{MaxIdleTimeout: 90 * time.Second, KeepAlivePeriod: 15 * time.Second},
	}
	wt := &webtransport.Server{
		H3:          h3,
		CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == cfg.origin },
	}
	mux := http.NewServeMux()
	registerAPI(mux, locations, notes, filepath.Join(cfg.data, "app", "linux-catalog.json"), *agentUsageDir, cfg.dev)
	pi := pinative.New(ctx, cfg.piLibrary)
	defer pi.Close()
	pi.Register(mux)
	relays := browser.NewRelays(addr, origin, tlsConfig, authorise)
	defer relays.Close()
	registerBrowser(mux, relays, wt)
	if cfg.dev {
		digest := sha256.Sum256(certificate.Certificate[0])
		pin := base64.StdEncoding.EncodeToString(digest[:])
		mux.HandleFunc("GET /api/preview-certificate", func(w http.ResponseWriter, _ *http.Request) {
			reply(w, pin, nil)
		})
	}
	mux.HandleFunc("CONNECT /terminal", serveTerminal(wt, cfg.socket))
	if *remoteDemo {
		mux.HandleFunc("CONNECT "+remoteDesktopPath, remotedesktop.Handler(wt, remotedesktop.NewDemo()))
	}
	for _, agent := range agents {
		if agent.socket != "" {
			mux.HandleFunc("GET "+agent.path, func(w http.ResponseWriter, _ *http.Request) { reply(w, nil, nil) })
			mux.HandleFunc("CONNECT "+agent.path, remotedesktop.Handler(wt, remotedesktop.LocalBackend(agent.socket)))
		}
	}
	mux.HandleFunc("GET /manifest.webmanifest", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/manifest+json")
		http.ServeFile(w, r, filepath.Join(cfg.assets, "manifest.webmanifest"))
	})
	mux.Handle("GET /", http.FileServer(http.Dir(cfg.assets)))
	altSvc := fmt.Sprintf(`h3=":%d"; ma=3600`, addr.Port())
	handler := protect(origin.Host, cfg.origin, cfg.dev, authorise, altSvc, mux)
	h3.Handler = handler
	https := &http.Server{Handler: handler, TLSConfig: tlsConfig, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 32 * 1024}

	results := make(chan error, 2)
	go func() { results <- https.ServeTLS(tcp, "", "") }()
	go func() { results <- wt.Serve(udp) }()
	slog.Info("osota ready", "origin", cfg.origin, "quic", cfg.address, "preview", cfg.dev)
	defer func() {
		_ = wt.Close()
		shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = https.Shutdown(shutdown)
	}()
	select {
	case <-ctx.Done():
		return nil
	case err := <-results:
		return err
	}
}

func ownerCheck(ctx context.Context, cfg config, bind netip.Addr) (func(*http.Request, string) bool, error) {
	if cfg.dev {
		if !bind.IsLoopback() {
			return nil, errors.New("preview must bind to loopback")
		}
		return func(r *http.Request, _ string) bool {
			peer, err := netip.ParseAddrPort(r.RemoteAddr)
			return err == nil && peer.Addr().IsLoopback()
		}, nil
	}
	if cfg.owner == "" {
		return nil, errors.New("configured Tailscale owner required")
	}
	client := &local.Client{}
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	status, err := client.StatusWithoutPeers(checkCtx)
	if err != nil {
		return nil, fmt.Errorf("Tailscale status: %w", err)
	}
	assigned := false
	for _, ip := range status.TailscaleIPs {
		assigned = assigned || ip == bind
	}
	if !assigned || bind.IsLoopback() {
		return nil, errors.New("listen must use this host's assigned Tailscale IP")
	}
	return func(r *http.Request, protocol string) bool {
		peer, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil || peer.Addr().IsLoopback() {
			return false
		}
		timeout, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		who, err := client.WhoIsProto(timeout, protocol, peer.String())
		return err == nil && who != nil && who.UserProfile != nil && who.UserProfile.LoginName == cfg.owner
	}, nil
}

func protect(host, origin string, dev bool, authorise func(*http.Request, string) bool, altSvc string, next http.Handler) http.Handler {
	originURL, _ := url.Parse(origin)
	frameSource := "https://" + net.JoinHostPort(originURL.Hostname(), "*")
	policy := "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self'; manifest-src 'self'; connect-src 'self' " + origin + "; frame-src " + frameSource + "; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		isQUIC := r.ProtoMajor == 3 || r.Proto == "webtransport" || r.Proto == "webtransport-h3"
		protocol := "tcp"
		if isQUIC {
			protocol = "udp"
		}
		if !strings.EqualFold(r.Host, host) || !authorise(r, protocol) {
			http.Error(w, "Owner access required", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", policy)
		if !isQUIC {
			w.Header().Set("Alt-Svc", altSvc)
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("Origin") != origin {
			http.Error(w, "Same-origin request required", http.StatusForbidden)
			return
		}
		path := r.URL.Path
		if !isQUIC && (path == "/terminal" || path == "/browser-render" || (r.Method == http.MethodConnect && (path == remoteDesktopPath || path == waylandDesktopPath)) || (!dev && strings.HasPrefix(path, "/api/"))) {
			http.Error(w, "An HTTP/3 connection is required", http.StatusMisdirectedRequest)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func serveTerminal(server *webtransport.Server, socket string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		session, err := server.Upgrade(w, r)
		if err != nil {
			http.Error(w, "Terminal connection rejected", http.StatusBadRequest)
			return
		}
		defer session.CloseWithError(0, "")
		ctx, cancel := context.WithTimeout(session.Context(), 10*time.Second)
		stream, err := session.AcceptStream(ctx)
		cancel()
		if err != nil {
			return
		}
		defer stream.Close()
		if attached, err := terminal.Bridge(session.Context(), socket, stream); err != nil && !attached {
			_ = session.CloseWithError(1, "Workspace terminal unavailable")
		}
	}
}

func seedWorkspace(dir string) error {
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		return err
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return nil
		}
		return err
	}
	if err := os.Mkdir(filepath.Join(dir, "Projects"), 0755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "Start here.md"), []byte("# Welcome to Osota\n\nThis is your workspace. Files, Text Editor, and Terminal work on this same directory.\n\n- Open a file to edit it.\n- Keep projects in Projects.\n- Open Terminal to use your Linux tools.\n"), 0644)
}
