package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"osota/internal/workspace"
)

func TestFilesSelectsAndConfinesHostFolder(t *testing.T) {
	home := t.TempDir()
	state := filepath.Join(home, ".osota")
	work := filepath.Join(state, "workspace")
	if err := os.MkdirAll(work, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(path, contents string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(home, "report.txt"), "Existing host file")
	write(filepath.Join(work, "report.txt"), "Workspace file")
	write(filepath.Join(state, "private.txt"), "Private service state")
	if err := os.Symlink(state, filepath.Join(home, "state-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(state, "private.txt"), filepath.Join(home, "file-link")); err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(state, "folders.json")
	folders, err := json.Marshal(map[string]string{"Home": home})
	if err != nil {
		t.Fatal(err)
	}
	write(config, string(folders))
	locations, err := workspace.OpenLocations(work, config, state)
	if err != nil {
		t.Fatal(err)
	}
	defer locations.Close()

	mux := http.NewServeMux()
	registerAPI(mux, locations, nil, "", "", true)
	call := func(method, endpoint, location, path, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		query := url.Values{"location": {location}, "path": {path}}
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, httptest.NewRequest(method, endpoint+"?"+query.Encode(), strings.NewReader(body)))
		if recorder.Code != want {
			t.Fatalf("%s %s at %s/%s returned %d, want %d", method, endpoint, location, path, recorder.Code, want)
		}
		return recorder
	}

	names := call("GET", "/api/locations", "", "", "", 200).Body.String()
	if strings.TrimSpace(names) != `["Workspace","Home"]` {
		t.Fatalf("unexpected locations: %s", names)
	}
	list := call("GET", "/api/files", "Home", ".", "", 200).Body.String()
	if !strings.Contains(list, "report.txt") || strings.Contains(list, `"name":".osota"`) {
		t.Fatalf("unexpected Home listing: %s", list)
	}
	if got := call("GET", "/api/download", "", "report.txt", "", 200).Body.String(); got != "Workspace file" {
		t.Fatalf("default location returned %q", got)
	}
	opened := call("GET", "/api/file", "Home", "report.txt", "", 200)
	var doc workspace.Text
	if err := json.Unmarshal(opened.Body.Bytes(), &doc); err != nil || doc.Content != "Existing host file" {
		t.Fatalf("open host file: %+v %v", doc, err)
	}
	doc.Content = "Edited from Files"
	update, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	call("PUT", "/api/file", "Home", "report.txt", string(update), 200)
	if got, err := os.ReadFile(filepath.Join(home, "report.txt")); err != nil || string(got) != doc.Content {
		t.Fatalf("host file after edit: %q %v", got, err)
	}

	call("POST", "/api/folder", "Home", "Archive", "", 204)
	call("PUT", "/api/upload", "Home", "Archive/upload.txt", "Uploaded", 204)
	call("DELETE", "/api/file", "Home", "Archive/upload.txt", "", 204)
	call("DELETE", "/api/file", "Home", "Archive", "", 204)
	call("GET", "/api/files", "Undeclared", ".", "", 404)
	call("GET", "/api/file", "Home", "../outside", "", 400)
	call("GET", "/api/download", "Home", ".osota/private.txt", "", 403)
	call("GET", "/api/file", "Home", "state-link/private.txt", "", 403)
	call("GET", "/api/download", "Home", "file-link", "", 415)
	call("PUT", "/api/upload", "Home", "state-link/denied.txt", "Unwanted", 403)
	call("DELETE", "/api/file", "Home", ".osota/private.txt", "", 403)
}
