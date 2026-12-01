package main

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"strings"
	"unicode"
)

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
		var labels []string
		if err != nil || len(data) > maxBytes || json.Unmarshal(data, &labels) != nil || labels == nil || len(labels) > 512 {
			reply(w, nil, errors.New("invalid Linux app catalog"))
			return
		}
		for _, label := range labels {
			if strings.TrimSpace(label) == "" || len(label) > 256 || strings.ContainsFunc(label, unicode.IsControl) {
				reply(w, nil, errors.New("invalid Linux app catalog label"))
				return
			}
		}
		reply(w, labels, nil)
	}
}
