package browser

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

func TestDependencyProxyPreservesCORSAndOriginBoundaries(t *testing.T) {
	var appOrigin string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions || r.Method == http.MethodPost {
			if r.Header.Get("Origin") != appOrigin || r.Header.Get("Sec-Fetch-Site") != "cross-site" {
				t.Errorf("API received incorrect origin or fetch metadata: %v", r.Header)
			}
			w.Header().Set("Access-Control-Allow-Origin", appOrigin)
			w.Header().Set("Access-Control-Allow-Methods", "POST")
		}
		if r.URL.Path == "/denied" {
			w.Header().Del("Access-Control-Allow-Origin")
		}
		_, _ = io.WriteString(w, "dependency")
	}))
	defer api.Close()
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "script-src 'self'; connect-src "+api.URL+"; img-src "+api.URL)
		_, _ = io.WriteString(w, `<meta content="img-src `+api.URL+`" http-equiv="Content-Security-Policy">`+
			`<img src="`+api.URL+`/image" data-src="`+api.URL+`/lazy"><a href="`+api.URL+`/docs">API docs</a>`+
			`<img src="https://unconfigured.example/pixel">`)
	}))
	defer site.Close()
	appOrigin = site.URL
	parent, _ := url.Parse("https://127.0.0.1:8443")
	cert := httptest.NewTLSServer(http.NotFoundHandler())
	defer cert.Close()
	relays := NewRelays(netip.MustParseAddrPort("127.0.0.1:8443"), parent, cert.TLS, func(_ *http.Request, _ string) bool { return true })
	defer relays.Close()
	config, _ := json.Marshal(map[string][]string{site.URL: {api.URL}})
	if err := relays.SetHTMLProxyDependencies(string(config)); err != nil {
		t.Fatal(err)
	}
	route, err := relays.OpenHTML(site.URL)
	if err != nil {
		t.Fatal(err)
	}
	client := cert.Client()
	get := func(method, address, origin, dest string) (*http.Response, string) {
		t.Helper()
		req, _ := http.NewRequest(method, address, nil)
		req.Header.Set("Origin", origin)
		req.Header.Set("Sec-Fetch-Dest", dest)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		return res, string(data)
	}
	res, body := get(http.MethodGet, route.URL, "", "iframe")
	appRelay := res.Request.URL.Scheme + "://" + res.Request.URL.Host
	var dependencyAddress string
	z := html.NewTokenizer(bytes.NewBufferString(body))
	for kind := z.Next(); kind != html.ErrorToken; kind = z.Next() {
		token := z.Token()
		if token.Data != "img" {
			continue
		}
		for _, attr := range token.Attr {
			if attr.Key == "src" && strings.HasSuffix(attr.Val, "/image") {
				dependencyAddress = attr.Val
			}
		}
	}
	dependency := strings.TrimSuffix(dependencyAddress, "/image")
	if dependency == "" || dependency == appRelay || strings.HasPrefix(dependency, api.URL) {
		t.Fatalf("dependency did not receive a separate relay: %q", dependency)
	}
	if !strings.Contains(body, api.URL+"/docs") || !strings.Contains(body, "https://unconfigured.example/pixel") ||
		!strings.Contains(strings.Join(res.Header.Values("Content-Security-Policy"), " "), "connect-src "+dependency) {
		t.Fatalf("unexpected document rewriting: %v %s", res.Header, body)
	}
	if !strings.Contains(body, `content="img-src `+dependency+`"`) ||
		!strings.Contains(body, `data-src="`+dependency+`/lazy"`) {
		t.Fatalf("approved origin missing from the inline policy or lazy image: %s", body)
	}
	wantPolicy := "worker-src 'none'; frame-ancestors 'self' " + parent.String() +
		"; frame-src 'self'; object-src 'none'; connect-src " + relayConnections(appRelay, map[string]string{"api": dependency})
	if res.Header.Get("Content-Security-Policy") != wantPolicy ||
		!strings.Contains(wantPolicy, strings.Replace(dependency, "https:", "wss:", 1)) {
		t.Fatalf("missing relay-only connection policy: %v", res.Header.Values("Content-Security-Policy"))
	}

	preflight, _ := get(http.MethodOptions, dependency+"/api", appRelay, "empty")
	if preflight.StatusCode != http.StatusOK || preflight.Header.Get("Access-Control-Allow-Origin") != appRelay {
		t.Fatalf("preflight did not preserve upstream CORS: %d %v", preflight.StatusCode, preflight.Header)
	}
	post, body := get(http.MethodPost, dependency+"/api", appRelay, "empty")
	if post.StatusCode != http.StatusOK || post.Header.Get("Access-Control-Allow-Origin") != appRelay || body != "dependency" {
		t.Fatalf("approved API request failed: %d %v %s", post.StatusCode, post.Header, body)
	}
	denied, _ := get(http.MethodPost, dependency+"/denied", appRelay, "empty")
	if denied.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("proxy granted CORS that the upstream did not return")
	}
	unrelated, _ := get(http.MethodPost, dependency+"/api", "https://unrelated.example", "empty")
	if unrelated.StatusCode != http.StatusForbidden {
		t.Fatal("unrelated origin used the dependency proxy")
	}
	document, _ := get(http.MethodGet, dependency+"/document", "", "document")
	if document.StatusCode != http.StatusForbidden {
		t.Fatal("a dependency was opened as a document")
	}
}

func TestDependencyConfigurationRejectsWildcardsAndNormalizesOrigins(t *testing.T) {
	var relays Relays
	if err := relays.SetHTMLProxyDependencies(`{"https://app.test": ["https://*.example.org"]}`); err == nil {
		t.Fatal("wildcard dependency was accepted")
	}
	if err := relays.SetHTMLProxyDependencies(`{"https://APP.test:443": ["https://app.test", "https://API.test", "https://api.test:443"]}`); err != nil {
		t.Fatal(err)
	}
	if targets := relays.dependencies["https://app.test:443"]; len(targets) != 1 || frameOriginKey(targets[0]) != "https://api.test:443" {
		t.Fatalf("unexpected dependencies %v", targets)
	}
}
