package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"osota/internal/pinative"
)

func TestPiUsesOwnerTransportAndOriginGuards(t *testing.T) {
	m := pinative.New(context.Background(), "")
	defer m.Close()
	mux := http.NewServeMux()
	m.Register(mux)
	const origin = "https://osota.example"
	guarded := protect("osota.example", origin, false, func(r *http.Request, _ string) bool { return r.RemoteAddr == "100.64.0.2:1234" }, `h3=":443"`, mux)
	for _, tc := range []struct {
		name, method, path, from, peer string
		quic                           bool
		status                         int
	}{
		{"owner status over QUIC", "GET", "/api/pi", "", "100.64.0.2:1234", true, 200},
		{"TCP rejected", "GET", "/api/pi", "", "100.64.0.2:1234", false, 421},
		{"other owner rejected", "GET", "/api/pi", "", "100.64.0.3:1234", true, 403},
		{"cross-origin create rejected", "POST", "/api/pi/sessions", "https://other.example", "100.64.0.2:1234", true, 403},
		{"origin required", "POST", "/api/pi/sessions", "", "100.64.0.2:1234", true, 403},
		{"same-origin sees disabled runtime", "POST", "/api/pi/sessions", origin, "100.64.0.2:1234", true, 503},
		{"cross-origin stop rejected", "POST", "/api/pi/sessions/unknown/commands", "https://other.example", "100.64.0.2:1234", true, 403},
		{"cross-origin delete rejected", "DELETE", "/api/pi/sessions/unknown", "https://other.example", "100.64.0.2:1234", true, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, origin+tc.path, nil)
			r.RemoteAddr = tc.peer
			r.Header.Set("Origin", tc.from)
			if tc.quic {
				r.ProtoMajor = 3
			}
			w := httptest.NewRecorder()
			guarded.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("%d want %d: %s", w.Code, tc.status, w.Body)
			}
		})
	}
}
