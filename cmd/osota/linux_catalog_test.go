package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinuxCatalog(t *testing.T) {
	for _, test := range []struct {
		name, input, expected string
		status                int
	}{
		{"not configured", "", "", http.StatusNoContent},
		{"legacy app names", `["Foot","Omawrite"]`, `[{"label":"Foot"},{"label":"Omawrite"}]`, http.StatusOK},
		{"empty catalog", `[]`, `[]`, http.StatusOK},
		{"website and native", `[{"label":"YouTube","url":"https://youtube.com/"},{"label":"Foot","native":true}]`, `[{"label":"YouTube","url":"https://youtube.com/"},{"label":"Foot","native":true}]`, http.StatusOK},
		{"not a list", `null`, "", http.StatusInternalServerError},
		{"launch metadata", `[{"label":"Foot","exec":"/usr/bin/foot"}]`, "", http.StatusInternalServerError},
		{"executable URL", `[{"label":"Foo","url":"javascript:alert(1)"}]`, "", http.StatusInternalServerError},
		{"website with credentials", `[{"label":"Foo","url":"https://user@example.com/"}]`, "", http.StatusInternalServerError},
		{"hostless HTTPS", `[{"label":"Foo","url":"https:example.com"}]`, "", http.StatusInternalServerError},
		{"website and native on one entry", `[{"label":"Foo","url":"https://example.com/","native":true}]`, "", http.StatusInternalServerError},
		{"invalid label", `["bad\nlabel"]`, "", http.StatusInternalServerError},
		{"too large", strings.Repeat(" ", 128<<10) + `[]`, "", http.StatusInternalServerError},
	} {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "linux-catalog.json")
			if test.input != "" {
				if err := os.WriteFile(path, []byte(test.input), 0600); err != nil {
					t.Fatal(err)
				}
			}
			response := httptest.NewRecorder()
			linuxCatalog(path)(response, httptest.NewRequest("GET", "/api/linux-apps", nil))
			if response.Code != test.status || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("response: %d %v", response.Code, response.Header())
			}
			if test.status == http.StatusOK && strings.TrimSpace(response.Body.String()) != test.expected {
				t.Fatalf("catalog changed: %s", response.Body)
			}
		})
	}
}
