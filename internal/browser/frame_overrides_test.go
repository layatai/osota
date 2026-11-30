package browser

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
)

func TestFrameOverridesUseExactOrigins(t *testing.T) {
	var relays Relays
	if err := relays.SetHTMLFrameOverrides("https://vnexpress.net, http://localhost:3000"); err != nil {
		t.Fatal(err)
	}
	for input, want := range map[string]bool{
		"https://vnexpress.net:443":       true,
		"https://VNEXPRESS.NET":           true,
		"https://sub.vnexpress.net":       false,
		"https://vnexpress.net.evil.test": false,
		"https://vnexpress.net:8443":      false,
		"http://vnexpress.net":            false,
		"http://localhost:3000":           true,
	} {
		origin, err := url.Parse(input)
		if err != nil {
			t.Fatal(err)
		}
		if got := relays.frameOverrides[frameOriginKey(origin)]; got != want {
			t.Errorf("override %s = %t, want %t", input, got, want)
		}
	}
	for _, invalid := range []string{"*", "https://*.vnexpress.net", "https://vnexpress.net/foo", "https://user@vnexpress.net", "https://vnexpress.net:70000"} {
		if err := relays.SetHTMLFrameOverrides(invalid); err == nil {
			t.Errorf("accepted invalid frame override %q", invalid)
		}
	}
}

func TestFrameOverrideForLinksInsideHTMLIframe(t *testing.T) {
	parent, _ := url.Parse("https://127.0.0.1:8444")
	upstream, _ := url.Parse("https://vnexpress.net")
	const relay = "https://127.0.0.1:50432"
	const original = "script-src 'self'; frame-ancestors https://vnexpress.net"
	for _, test := range []struct {
		name, destination string
		override          bool
		want              string
	}{
		{"approved iframe link", "iframe", true, "script-src 'self'; frame-ancestors " + parent.String()},
		{"unapproved iframe link", "iframe", false, original},
		{"approved top-level link", "document", true, original},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, relay+"/kinh-doanh", nil)
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			req.Header.Set("Sec-Fetch-Dest", test.destination)
			response := &http.Response{
				Request: req, StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("<p>Article</p>")),
				Header: http.Header{"Content-Type": {"text/html"}},
			}
			response.Header.Set("Content-Security-Policy", original)
			response.Header.Set("X-Frame-Options", "SAMEORIGIN")
			if err := interceptHTMLResponse(response, relay, parent, upstream, test.override, nil); err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			if got := response.Header.Get("Content-Security-Policy"); got != test.want {
				t.Fatalf("content security policy = %q, want %q", got, test.want)
			}
			if response.Header.Get("X-Frame-Options") != "SAMEORIGIN" {
				t.Fatal("legacy X-Frame-Options changed")
			}
		})
	}
}

func TestPatchFrameAncestorsPreservesOtherDirectives(t *testing.T) {
	parent := "https://127.0.0.1:8444"
	headers := http.Header{}
	headers.Add("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; script-src https:, img-src data:; FRAME-ANCESTORS https://example.com")
	headers.Add("Content-Security-Policy", "object-src 'none'; frame-src https:")
	headers.Set("X-Frame-Options", "SAMEORIGIN")
	patchFrameAncestors(headers, parent)
	want := []string{
		"default-src 'self'; frame-ancestors " + parent + "; script-src https:, img-src data:; frame-ancestors " + parent,
		"object-src 'none'; frame-src https:",
	}
	if got := headers.Values("Content-Security-Policy"); !reflect.DeepEqual(got, want) {
		t.Fatalf("patched CSP = %v, want %v", got, want)
	}
	if headers.Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatal("legacy X-Frame-Options changed")
	}
}
