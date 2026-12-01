package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinuxCatalogNamesOnly(t *testing.T) {
	for _, test := range []struct {
		name, input string
		status      int
	}{
		{"not configured", "", http.StatusNoContent},
		{"app names", `["Foot","Omawrite"]`, http.StatusOK},
		{"empty catalog", `[]`, http.StatusOK},
		{"not a list", `null`, http.StatusInternalServerError},
		{"launch metadata", `[{"label":"Foot","exec":"/usr/bin/foot"}]`, http.StatusInternalServerError},
		{"invalid label", `["bad\nlabel"]`, http.StatusInternalServerError},
		{"too large", strings.Repeat(" ", 128<<10) + `[]`, http.StatusInternalServerError},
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
			if test.status == http.StatusOK && strings.TrimSpace(response.Body.String()) != test.input {
				t.Fatalf("catalog changed: %s", response.Body)
			}
		})
	}
}
