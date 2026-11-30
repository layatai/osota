package browser

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestCanonicalFrameRedirectNeedsNoActivation(t *testing.T) {
	upstream, _ := url.Parse("https://example.com")
	route := &relay{origin: "https://osota.test:50000", navigationKey: "test signing key"}
	other := &relay{origin: "https://osota.test:50001", navigationKey: "another signing key"}
	manager := Relays{routes: map[string]*relay{"example": route, "other": other}}
	for _, test := range []struct {
		location string
		method   string
		action   string
	}{
		{"https://www.example.com/?x=1#page", http.MethodGet, "automatic"},
		{"https://example.net", http.MethodGet, "click"},
		{"https://www.example.com:8443", http.MethodGet, "click"},
		{"https://www.example.com", http.MethodPost, "blocked"},
		{"https://user@www.example.com", http.MethodGet, "blocked"},
		{"file:///tmp/file", http.MethodGet, "blocked"},
	} {
		t.Run(test.method+" "+test.location, func(t *testing.T) {
			destination, err := url.Parse(test.location)
			if err != nil {
				t.Fatal(err)
			}
			response := &http.Response{
				Request:    httptest.NewRequest(test.method, upstream.String(), nil),
				StatusCode: http.StatusTemporaryRedirect,
				Body:       http.NoBody,
			}
			if !route.interceptFrameRedirect(response, "https://osota.test", upstream, destination) {
				t.Fatal("redirect was not intercepted")
			}
			defer response.Body.Close()
			raw, err := io.ReadAll(response.Body)
			if err != nil {
				t.Fatal(err)
			}
			body := string(raw)
			if test.action == "blocked" {
				if strings.Contains(body, "data-navigation") {
					t.Fatal("redirect should not issue a ticket")
				}
				return
			}
			ticket := frameHandoffTicket(t, body)
			if _, ok := manager.ResolveFrameNavigation(route.origin, ticket, false); ok != (test.action == "automatic") {
				t.Fatalf("redirect activation policy differs from %s", test.action)
			}
			if nav, ok := manager.ResolveFrameNavigation(route.origin, ticket, true); !ok || nav.Address != test.location {
				t.Fatalf("unexpected handoff for %s: %+v, accepted %t", test.location, nav, ok)
			}
			if _, ok := manager.ResolveFrameNavigation(other.origin, ticket, true); ok {
				t.Fatal("ticket accepted from a different relay")
			}
			if _, ok := manager.ResolveFrameNavigation(route.origin, ticket+"A", true); ok {
				t.Fatal("tampered ticket was accepted")
			}
		})
	}
	expired := route.signFrameTicket(frameTicket{FrameNavigation: FrameNavigation{Address: "https://www.example.com"}, Expires: time.Now().Unix() - 1})
	if _, ok := manager.ResolveFrameNavigation(route.origin, expired, true); ok {
		t.Fatal("expired ticket was accepted")
	}
}
