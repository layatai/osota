package browser

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/publicsuffix"
)

const (
	maxRoutes = 16
	startPath = "/.osota-browser/start"
)

type Route struct {
	Address string `json:"address"`
	URL     string `json:"url"`
}

type relay struct {
	server        *http.Server
	transport     *http.Transport
	origin        string
	upstream      string
	port          uint16
	lastUsed      time.Time
	start         string
	started       bool
	navigationKey string
	parent        *relay
	dependencies  map[string]string
}

type Relays struct {
	bind         netip.AddrPort
	origin       *url.URL
	tls          *tls.Config
	authorise    func(*http.Request, string) bool
	resolve      func(context.Context, string) ([]netip.Addr, error)
	mu           sync.Mutex
	routes       map[string]*relay
	dependencies map[string][]*url.URL
	closed       bool
}

func NewRelays(bind netip.AddrPort, origin *url.URL, config *tls.Config, authorise func(*http.Request, string) bool) *Relays {
	return &Relays{
		bind: bind, origin: origin, tls: config, authorise: authorise, resolve: serverAddresses,
		routes: make(map[string]*relay),
	}
}

var ErrRelayUnavailable = errors.New("Could not open a Browser relay on the server")

func (m *Relays) Open(value string) (Route, error) {
	return m.open(value, false)
}

func (m *Relays) OpenHTML(value string) (Route, error) {
	return m.open(value, true)
}

func (m *Relays) open(value string, intercept bool) (Route, error) {
	normalized, err := address(value)
	if err != nil {
		return Route{}, err
	}
	target, _ := url.Parse(normalized)
	key := frameOriginKey(target)
	if intercept {
		key += "\x00html"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Route{}, ErrRelayUnavailable
	}
	now := time.Now()
	for key, route := range m.routes {
		if now.Sub(route.root().lastUsed) > 15*time.Minute {
			route.close()
			delete(m.routes, key)
		}
	}
	route := m.routes[key]
	if route == nil {
		needed := 1
		if intercept {
			needed += len(m.dependencies[frameOriginKey(target)])
		}
		if len(m.routes)+needed > maxRoutes {
			return Route{}, errors.New("Too many Browser sites are open. Try again after an idle site expires.")
		}
		route, err = m.listen(target, intercept, nil)
		if err != nil {
			return Route{}, fmt.Errorf("%w: %v", ErrRelayUnavailable, err)
		}
		m.routes[key] = route
	}
	route.lastUsed = now
	path := requestPath(target)
	destination := route.origin + path
	initial := destination
	if !route.started {
		query := url.Values{"key": {route.start}, "path": {path}}
		initial = route.origin + startPath + "?" + query.Encode()
	}
	return Route{Address: normalized, URL: initial}, nil
}

func (m *Relays) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	for _, route := range m.routes {
		route.close()
	}
	clear(m.routes)
}

func (r *relay) close() {
	_ = r.server.Close()
	r.transport.CloseIdleConnections()
}

func (r *relay) root() *relay {
	if r.parent != nil {
		return r.parent
	}
	return r
}

func (m *Relays) listen(target *url.URL, intercept bool, parent *relay) (*relay, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp", net.JoinHostPort(m.bind.Addr().String(), "0"))
	if err != nil {
		return nil, err
	}
	port := uint16(listener.Addr().(*net.TCPAddr).Port)
	host := net.JoinHostPort(m.origin.Hostname(), strconv.Itoa(int(port)))
	route := &relay{origin: "https://" + host, upstream: upstreamOrigin(target), port: port, start: hex.EncodeToString(nonce[:]), parent: parent}
	if intercept {
		route.navigationKey = rand.Text()
		route.dependencies = make(map[string]string)
		var added []string
		for _, target := range m.dependencies[frameOriginKey(target)] {
			child, err := m.listen(target, false, route)
			if err != nil {
				_ = listener.Close()
				for _, key := range added {
					m.routes[key].close()
					delete(m.routes, key)
				}
				return nil, err
			}
			targetKey := frameOriginKey(target)
			key := route.origin + "\x00" + targetKey
			m.routes[key] = child
			added = append(added, key)
			route.dependencies[targetKey] = child.origin
		}
	}
	proxy := m.proxy(route, &url.URL{Scheme: target.Scheme, Host: target.Host}, intercept)
	policy := "worker-src 'none'; frame-ancestors 'self' " + m.origin.String()
	if intercept {
		policy += "; " + relayContentPolicy(route.origin, route.dependencies)
	}
	if parent != nil {
		policy = "frame-ancestors 'none'; sandbox"
	}
	route.server = &http.Server{
		TLSConfig: m.tls.Clone(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 32 * 1024,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !strings.EqualFold(r.Host, host) || !m.authorise(r, "tcp") {
				http.Error(w, "Owner access required", http.StatusForbidden)
				return
			}
			origin := r.Header.Get("Origin")
			if route.parent != nil {
				if !dependencyOriginAllowed(r, route.parent.origin) {
					http.Error(w, "This proxy origin only serves app dependencies", http.StatusForbidden)
					return
				}
			} else if (origin != "" && origin != route.origin) ||
				(r.Method != http.MethodGet && r.Method != http.MethodHead && origin != route.origin) {
				http.Error(w, "Same-origin request required", http.StatusForbidden)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.Header().Set("Content-Security-Policy", policy)
			m.mu.Lock()
			root := route.root()
			root.lastUsed = time.Now()
			if route.parent == nil && r.URL.Path == startPath && r.URL.Query().Get("key") == route.start {
				path := r.URL.Query().Get("path")
				if !safePath(path) {
					m.mu.Unlock()
					http.Error(w, "Invalid Browser path", http.StatusBadRequest)
					return
				}
				if !route.started {
					w.Header().Set("Clear-Site-Data", `"storage"`)
					route.started = true
				}
				m.mu.Unlock()
				http.Redirect(w, r, path, http.StatusSeeOther)
				return
			}
			started := root.started
			m.mu.Unlock()
			if !started {
				http.Error(w, "Open this site from Osota first", http.StatusForbidden)
				return
			}
			if intercept && r.Method == http.MethodGet && r.URL.Path == interceptorPath {
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
				w.Header().Set("X-Content-Type-Options", "nosniff")
				_, _ = w.Write([]byte(relayInterceptor))
				return
			}
			proxy.ServeHTTP(w, r)
		}),
	}
	go func() { _ = route.server.ServeTLS(listener, "", "") }()
	return route, nil
}

func relayContentPolicy(origin string, dependencies map[string]string) string {
	sources := []string{origin}
	for _, dependency := range dependencies {
		sources = append(sources, dependency)
	}
	sort.Strings(sources)
	resourceOrigins := strings.Join(sources, " ")
	sockets := strings.ReplaceAll(resourceOrigins, "https://", "wss://")
	return "frame-src 'self'; object-src 'none'; form-action 'self'; base-uri 'self'; " +
		"connect-src " + resourceOrigins + " " + sockets + "; " +
		"default-src " + resourceOrigins + " data: blob:; " +
		"script-src " + resourceOrigins + " data: blob: 'unsafe-inline' 'unsafe-eval'; " +
		"style-src " + resourceOrigins + " data: blob: 'unsafe-inline'"
}

func (m *Relays) proxy(route *relay, target *url.URL, intercept bool) *httputil.ReverseProxy {
	jar, _ := cookiejar.New(&cookiejar.Options{PublicSuffixList: publicsuffix.List})
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = m.dial
	transport.ResponseHeaderTimeout = 15 * time.Second
	route.transport = transport
	return &httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(target)
			r.Out.Header.Del("Cookie")
			r.Out.Header.Del("Referer")
			if intercept && isDocumentRequest(r.In) {
				r.Out.Header.Del("Accept-Encoding")
			}
			if route.parent != nil {
				if r.Out.Header.Get("Origin") == route.parent.origin {
					r.Out.Header.Set("Origin", route.parent.upstream)
				}
				r.Out.Header.Set("Sec-Fetch-Site", "cross-site")
			} else if r.Out.Header.Get("Origin") == route.origin {
				r.Out.Header.Set("Origin", route.upstream)
			}
			for _, cookie := range jar.Cookies(r.Out.URL) {
				r.Out.AddCookie(cookie)
			}
		},
		ModifyResponse: func(r *http.Response) error {
			jar.SetCookies(r.Request.URL, r.Cookies())
			r.Header.Del("Set-Cookie")
			r.Header.Del("Cache-Control")
			r.Header.Del("Referrer-Policy")
			r.Header.Del("Clear-Site-Data")
			if route.parent != nil && r.Request.Header.Get("Origin") == route.parent.upstream {
				if allow := r.Header.Values("Access-Control-Allow-Origin"); len(allow) == 1 && allow[0] == route.parent.upstream {
					r.Header.Set("Access-Control-Allow-Origin", route.parent.origin)
				}
			}
			if location, err := r.Location(); err == nil {
				if frameOriginKey(location) == frameOriginKey(target) {
					r.Header.Set("Location", route.origin+requestPath(location))
				} else if intercept && r.Request.Header.Get("Sec-Fetch-Dest") == "iframe" &&
					route.interceptFrameRedirect(r, m.origin.String(), target, location) {
					return nil
				}
			}
			if intercept {
				if r.Request.Header.Get("Sec-Fetch-Dest") == "iframe" && route.offerFrameFallback(r, m.origin.String()) {
					return nil
				}
				return interceptHTMLResponse(r, route.origin, m.origin, target, route.dependencies)
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "The server could not reach this site. Check the hostname, port, and HTTP or HTTPS scheme.", http.StatusBadGateway)
		},
	}
}

func requestPath(target *url.URL) string {
	path := target.RequestURI()
	if target.Fragment != "" {
		path += "#" + target.EscapedFragment()
	}
	return path
}

func safePath(path string) bool {
	return strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") && !strings.ContainsAny(path, "\\\r\n")
}

func (m *Relays) dial(ctx context.Context, network, destination string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	host, port, err := net.SplitHostPort(destination)
	if err != nil {
		return nil, err
	}
	addresses, err := m.resolve(ctx, host)
	if err != nil {
		return nil, err
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	var last = errors.New("no eligible server address")
	for _, ip := range addresses {
		if m.protected(ip, port) {
			continue
		}
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
		last = err
	}
	return nil, last
}

func (m *Relays) protected(ip netip.Addr, port string) bool {
	if !ip.IsLoopback() && !ip.IsUnspecified() && ip.Unmap() != m.bind.Addr().Unmap() {
		return false
	}
	n, _ := strconv.ParseUint(port, 10, 16)
	if uint16(n) == m.bind.Port() {
		return true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, route := range m.routes {
		if uint16(n) == route.port {
			return true
		}
	}
	return false
}
