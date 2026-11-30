package browser

import (
	"net/http"
	"net/url"
	"reflect"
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
