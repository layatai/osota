package browser

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
)

func TestAddress(t *testing.T) {
	for input, want := range map[string]string{
		"localhost:3000/a?b=c": "http://localhost:3000/a?b=c",
		"127.0.0.2:8000":       "http://127.0.0.2:8000",
		"[::1]:3000":           "http://[::1]:3000",
		"::1":                  "http://[::1]",
		"devbox":               "http://devbox",
		"example.com/path":     "https://example.com/path",
		"https://dellom:8443":  "https://dellom:8443",
	} {
		if got, err := address(input); err != nil || got != want {
			t.Errorf("address(%q) = %q, %v, want %q", input, got, err, want)
		}
	}
	for _, input := range []string{"", "/files", "file:///etc/hosts", "javascript:alert(1)", "ftp://example.com", "https://user:p@x.example", "localhost:65536"} {
		if got, err := address(input); err == nil {
			t.Errorf("address(%q) unexpectedly accepted as %q", input, got)
		}
	}
}

func TestExactOrigin(t *testing.T) {
	for input, want := range map[string]string{
		"https://example.net:443":       "https://example.net:443",
		"https://EXAMPLE.NET":           "https://example.net:443",
		"https://sub.example.net":       "https://sub.example.net:443",
		"https://example.net.evil.test": "https://example.net.evil.test:443",
		"https://example.net:8443":      "https://example.net:8443",
		"http://example.net":            "http://example.net:80",
		"http://localhost:3000":         "http://localhost:3000",
	} {
		origin, err := exactOrigin(input)
		if err != nil {
			t.Fatal(err)
		}
		if got := frameOriginKey(origin); got != want {
			t.Errorf("origin key for %q = %q, want %q", input, got, want)
		}
	}
	for _, input := range []string{"*", "https://*.example.net", "https://example.net/foo", "https://user@example.net", "https://example.net:70000"} {
		if _, err := exactOrigin(input); err == nil {
			t.Errorf("exactOrigin(%q) unexpectedly accepted", input)
		}
	}
}

func TestRelayIsolatesOriginAndPreservesSitePolicy(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != desiredHost(r.Host) {
			t.Errorf("upstream Host = %s", r.Host)
		}
		switch r.URL.Path {
		case "/redirect":
			http.SetCookie(w, &http.Cookie{Name: "site", Value: "private"})
			http.Redirect(w, r, "http://"+r.Host+"/page", http.StatusFound)
		case "/page":
			w.Header().Set("X-Frame-Options", "DENY")
			w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
			_, _ = fmt.Fprint(w, r.Header.Get("Cookie"))
		}
	}))
	defer upstream.Close()
	upstreamURL, _ := url.Parse(upstream.URL)
	tlsServer := httptest.NewTLSServer(http.NotFoundHandler())
	defer tlsServer.Close()
	owner := func(r *http.Request, protocol string) bool {
		return protocol == "tcp" && r.Header.Get("X-Test-Owner") == "allowed"
	}
	origin, _ := url.Parse("https://127.0.0.1:8443")
	relays := NewRelays(netip.MustParseAddrPort("127.0.0.1:8443"), origin, tlsServer.TLS, owner)
	defer relays.Close()
	names := make(chan string, 3)
	relays.resolve = func(_ context.Context, name string) ([]netip.Addr, error) {
		names <- name
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	route, err := relays.Open("http://dellom.test:" + upstreamURL.Port() + "/redirect")
	if err != nil {
		t.Fatal(err)
	}
	second, err := relays.Open("http://another.test:" + upstreamURL.Port())
	if err != nil {
		t.Fatal(err)
	}
	start, _ := url.Parse(route.URL)
	other, _ := url.Parse(second.URL)
	if start.Host == origin.Host || start.Host == other.Host {
		t.Fatal("relay origins were not isolated")
	}
	client := tlsServer.Client()
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
	get := func(address string, authorised bool) *http.Response {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, address, nil)
		req.Header.Set("Cookie", "osota=secret")
		if authorised {
			req.Header.Set("X-Test-Owner", "allowed")
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = res.Body.Close() })
		return res
	}
	if res := get(route.URL, false); res.StatusCode != http.StatusForbidden {
		t.Fatalf("unauthorised relay status %d", res.StatusCode)
	}
	bootstrap := get(route.URL, true)
	if bootstrap.StatusCode != http.StatusSeeOther || bootstrap.Header.Get("Clear-Site-Data") != `"storage"` {
		t.Fatalf("unexpected bootstrapping status %d and headers %v", bootstrap.StatusCode, bootstrap.Header)
	}
	redirect, _ := bootstrap.Location()
	next := get(redirect.String(), true)
	if next.Header.Get("Set-Cookie") != "" {
		t.Fatal("upstream cookie escaped the isolated relay")
	}
	destination, _ := next.Location()
	if destination.Host != start.Host || destination.Path != "/page" {
		t.Fatalf("redirect escaped the relay: %s", destination)
	}
	result := get(destination.String(), true)
	body, _ := io.ReadAll(result.Body)
	if string(body) != "site=private" || result.Header.Get("X-Frame-Options") != "DENY" ||
		!strings.Contains(strings.Join(result.Header.Values("Content-Security-Policy"), ";"), "frame-ancestors 'none'") {
		t.Fatalf("relay body %q and headers %v", body, result.Header)
	}
	select {
	case name := <-names:
		if name != "dellom.test" {
			t.Fatalf("resolved %q", name)
		}
	default:
		t.Fatal("relay did not use the server resolver")
	}
}

func desiredHost(host string) string {
	_, port, ok := strings.Cut(host, ":")
	if !ok {
		return "dellom.test"
	}
	return "dellom.test:" + port
}
