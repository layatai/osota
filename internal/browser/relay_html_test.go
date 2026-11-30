package browser

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func TestInterceptMarkupPreservesUpstreamResourcesAndPolicyOrder(t *testing.T) {
	upstream, _ := url.Parse("http://dev.test:3000")
	relay := "https://osota.test:46000"
	source := `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src 'self'">
<link rel="stylesheet" href="http://dev.test:3000/site.css"><script src="http://dev.test:3000/site.js"></script></head>
<body><img srcset="//dev.test:3000/a.png 1x, https://cdn.example/a.png 2x">
<form action="http://dev.test:3000/save?x=1&amp;y=2"><img src="https://cdn.example/a.png"></form>
<a href="http://dev.test:3001/other">Another service</a><a href="/relative">Relative</a></body></html>`
	got := string(interceptMarkup([]byte(source), relay, "https://osota.test:8443", upstream))
	for _, expected := range []string{
		relay + "/site.css", relay + "/site.js", relay + "/a.png 1x",
		relay + "/save?x=1&amp;y=2", "https://cdn.example/a.png", "http://dev.test:3001/other",
		`href="/relative"`, `data-parent="https://osota.test:8443"`,
	} {
		if !strings.Contains(got, expected) {
			t.Errorf("page missing %q: %s", expected, got)
		}
	}
	meta := strings.Index(got, "<meta")
	bridge := strings.Index(got, relay+interceptorPath)
	script := strings.Index(got, relay+"/site.js")
	if !(meta >= 0 && meta < bridge && bridge < script) {
		t.Fatalf("interceptor must run after the site CSP and before the app script: %s", got)
	}
}

func TestFramePolicyRecognizesExplicitDenials(t *testing.T) {
	parent, _ := url.Parse("https://osota.example:8443")
	for _, test := range []struct {
		name, csp, xfo string
		blocked        bool
	}{
		{"legacy", "", "SAMEORIGIN", true},
		{"none", "frame-ancestors 'none'; default-src 'self'", "", true},
		{"different site", "frame-ancestors https://*.vnexpress.net https://vnexpress.net", "SAMEORIGIN", true},
		{"explicit opt-in", "frame-ancestors https://osota.example:8443", "DENY", false},
		{"unknown form", "frame-ancestors *.example", "", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			headers := http.Header{}
			if test.csp != "" {
				headers.Set("Content-Security-Policy", test.csp)
			}
			if test.xfo != "" {
				headers.Set("X-Frame-Options", test.xfo)
			}
			if got := frameBlocked(headers, parent); got != test.blocked {
				t.Fatalf("frameBlocked = %t, want %t", got, test.blocked)
			}
		})
	}
}

func TestHTMLFetchFragmentsAreNotInterceptedAsDocuments(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "https://relay.example/fragment", nil)
	req.Header.Set("Accept", "text/html")
	req.Header.Set("Sec-Fetch-Dest", "empty")
	if isDocumentRequest(req) {
		t.Fatal("HTML fragment requested by Fetch would receive the document interceptor")
	}
}

func TestHTMLRelayInterceptsDocumentsAndRespectsFraming(t *testing.T) {
	parent, _ := url.Parse("https://127.0.0.1:8443")
	const asset = "https://cdn.example.com/lead.png"
	policy := "default-src 'self'; img-src https://cdn.example.com; connect-src https://api.example.com; frame-ancestors " + parent.String()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/same-origin":
			http.Redirect(w, r, "/allowed", http.StatusFound)
			return
		case "/other-origin":
			http.Redirect(w, r, "https://www.example.test/article?x=1&y=2", http.StatusMovedPermanently)
			return
		case "/reject-iframe":
			w.Header().Set("Content-Type", "text/html")
			if r.Header.Get("Sec-Fetch-Dest") == "iframe" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, "<p>Upstream iframe error</p>")
				return
			}
			_, _ = io.WriteString(w, "<p>Top-level page</p>")
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.URL.Path == "/denied" || r.URL.Path == "/legacy" {
			w.Header().Set("X-Frame-Options", "DENY")
			if r.URL.Path == "/denied" {
				w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
			}
			_, _ = io.WriteString(w, "<p>Upstream page</p>")
			return
		}
		w.Header().Set("Content-Security-Policy", policy)
		_, _ = io.WriteString(w, `<p>Allowed page</p><img src="`+asset+`">`)
	}))
	defer upstream.Close()
	cert := httptest.NewTLSServer(http.NotFoundHandler())
	defer cert.Close()
	relays := NewRelays(netip.MustParseAddrPort("127.0.0.1:8443"), parent, cert.TLS, func(_ *http.Request, _ string) bool { return true })
	defer relays.Close()
	route, err := relays.OpenHTML(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	client := cert.Client()
	get := func(address, dest, site string) (*http.Response, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, address, nil)
		req.Header.Set("Sec-Fetch-Dest", dest)
		req.Header.Set("Sec-Fetch-Site", site)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return res, string(body)
	}
	allowed, body := get(route.URL, "iframe", "same-site")
	wantPolicies := []string{
		"worker-src 'none'; frame-ancestors 'self' " + parent.String() + "; frame-src 'self'; object-src 'none'; form-action 'self'; base-uri 'self'",
		policy,
	}
	if allowed.StatusCode != http.StatusOK || !strings.Contains(body, interceptorPath) ||
		!strings.Contains(body, `src="`+asset+`"`) || !slices.Equal(allowed.Header.Values("Content-Security-Policy"), wantPolicies) {
		t.Fatalf("unexpected allowed page status %d, headers %v and body %s", allowed.StatusCode, allowed.Header, body)
	}
	origin, _ := url.Parse(allowed.Request.URL.Scheme + "://" + allowed.Request.URL.Host)
	sameOrigin, body := get(origin.String()+"/same-origin", "iframe", "same-origin")
	if sameOrigin.StatusCode != http.StatusOK || sameOrigin.Request.URL.Path != "/allowed" ||
		!strings.Contains(body, "Allowed page") {
		t.Fatalf("same-origin redirect stopped using the relay: %v %s", sameOrigin.Status, body)
	}
	otherOrigin, body := get(origin.String()+"/other-origin", "iframe", "same-origin")
	if otherOrigin.StatusCode != http.StatusOK || otherOrigin.Header.Get("Location") != "" ||
		!strings.Contains(body, `>Continue to www.example.test</button>`) || !strings.Contains(body, interceptorPath) {
		t.Fatalf("cross-origin redirect left the iframe relay: %v %s", otherOrigin.Header, body)
	}
	ticket := frameHandoffTicket(t, body)
	if _, ok := relays.ResolveFrameNavigation(origin.String(), ticket, false); ok {
		t.Fatal("cross-site navigation did not require a click")
	}
	if nav, ok := relays.ResolveFrameNavigation(origin.String(), ticket, true); !ok || nav.Interactive ||
		nav.Address != "https://www.example.test/article?x=1&y=2" {
		t.Fatalf("unexpected redirect handoff: %+v, accepted %t", nav, ok)
	}
	blocked, body := get(origin.String()+"/reject-iframe", "iframe", "same-site")
	if blocked.StatusCode != http.StatusBadRequest || !strings.Contains(body, ">Open in server-rendered view</button>") ||
		!strings.Contains(strings.Join(blocked.Header.Values("Content-Security-Policy"), ";"), "frame-ancestors "+parent.String()) {
		t.Fatalf("iframe rejection did not offer a fallback: %s %s", blocked.Status, body)
	}
	ticket = frameHandoffTicket(t, body)
	if _, ok := relays.ResolveFrameNavigation(origin.String(), ticket, false); ok {
		t.Fatal("renderer fallback did not require a click")
	}
	if nav, ok := relays.ResolveFrameNavigation(origin.String(), ticket, true); !ok || !nav.Interactive ||
		nav.Address != upstream.URL+"/reject-iframe" {
		t.Fatalf("unexpected fallback handoff: %+v, accepted %t", nav, ok)
	}
	unframed, body := get(origin.String()+"/reject-iframe", "document", "none")
	if unframed.StatusCode != http.StatusOK || !strings.Contains(body, "Top-level page") {
		t.Fatalf("top-level page was affected by fallback: %s %s", unframed.Status, body)
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	topRedirect, _ := get(origin.String()+"/other-origin", "document", "none")
	if topRedirect.StatusCode != http.StatusMovedPermanently ||
		topRedirect.Header.Get("Location") != "https://www.example.test/article?x=1&y=2" {
		t.Fatalf("top-level redirect changed: %d %v", topRedirect.StatusCode, topRedirect.Header)
	}
	for _, test := range []struct{ path, site string }{
		{"/denied", "same-origin"},
		{"/legacy", "same-site"},
	} {
		framed, body := get(origin.String()+test.path, "iframe", test.site)
		if framed.StatusCode != http.StatusForbidden || !strings.Contains(body, "This site blocks embedding") ||
			strings.Contains(body, "Upstream page") {
			t.Fatalf("%s: upstream frame denial was not respected: %d %s", test.path, framed.StatusCode, body)
		}
	}
	top, body := get(origin.String()+"/denied", "document", "none")
	if top.Header.Get("X-Frame-Options") != "DENY" || !strings.Contains(body, "Upstream page") ||
		!strings.Contains(strings.Join(top.Header.Values("Content-Security-Policy"), "\n"), "frame-ancestors 'none'") {
		t.Fatalf("top-level navigation lost the site's framing policy or content: %v %s", top.Header, body)
	}
	script, body := get(origin.String()+interceptorPath, "script", "same-origin")
	if script.Header.Get("Content-Type") != "text/javascript; charset=utf-8" || !strings.Contains(body, "XMLHttpRequest.prototype.open") {
		t.Fatalf("interceptor from the isolated relay is missing: %v", script.Header)
	}
}

func frameHandoffTicket(t *testing.T, markup string) string {
	t.Helper()
	match := regexp.MustCompile(`data-navigation="([A-Za-z0-9_-]+)"`).FindStringSubmatch(markup)
	if len(match) != 2 {
		t.Fatalf("handoff ticket missing from %s", markup)
	}
	return match[1]
}
