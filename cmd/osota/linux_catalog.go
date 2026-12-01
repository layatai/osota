package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"strings"
	"unicode"
)

type catalogApp struct {
	Label  string `json:"label"`
	URL    string `json:"url,omitempty"`
	Native bool   `json:"native,omitempty"`
}

func linuxCatalog(path string) http.HandlerFunc {
	const maxBytes = 128 << 10
	return func(w http.ResponseWriter, _ *http.Request) {
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) {
			reply(w, nil, nil)
			return
		}
		if err != nil || !info.Mode().IsRegular() || info.Size() > maxBytes {
			reply(w, nil, errors.New("invalid Linux app catalog file"))
			return
		}
		file, err := os.Open(path)
		if err != nil {
			reply(w, nil, err)
			return
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, maxBytes+1))
		if err != nil || len(data) > maxBytes {
			reply(w, nil, errors.New("invalid Linux app catalog"))
			return
		}
		apps, err := parseLinuxCatalog(data)
		reply(w, apps, err)
	}
}

func parseLinuxCatalog(data []byte) ([]catalogApp, error) {
	var apps []catalogApp
	var labels []string
	if json.Unmarshal(data, &labels) == nil && labels != nil {
		// Keep existing name-only catalog files working after gateway upgrades.
		apps = make([]catalogApp, len(labels))
		for i, label := range labels {
			apps[i].Label = label
		}
	} else {
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&apps) != nil || decoder.Decode(new(any)) != io.EOF {
			return nil, errors.New("invalid Linux app catalog")
		}
	}
	if apps == nil || len(apps) > 512 {
		return nil, errors.New("invalid Linux app catalog")
	}
	for _, app := range apps {
		if strings.TrimSpace(app.Label) == "" || len(app.Label) > 256 || strings.ContainsFunc(app.Label, unicode.IsControl) {
			return nil, errors.New("invalid Linux app catalog label")
		}
		if app.URL != "" {
			u, err := url.Parse(app.URL)
			if app.Native || len(app.URL) > 2048 || strings.ContainsRune(app.URL, '\\') || strings.ContainsFunc(app.URL, unicode.IsSpace) ||
				err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
				return nil, errors.New("invalid Linux app catalog website")
			}
		}
	}
	return apps, nil
}
