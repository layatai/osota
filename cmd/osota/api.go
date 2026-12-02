package main

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"

	"osota/internal/agentusage"
	"osota/internal/networkconfig"
	"osota/internal/workspace"
)

func registerAPI(mux *http.ServeMux, locations workspace.Locations, notes *workspace.Notes, catalog, usageDir string, dev bool) {
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) { reply(w, nil, nil) })
	mux.HandleFunc("GET /api/agent-usage", func(w http.ResponseWriter, _ *http.Request) {
		if usageDir == "" {
			reply(w, nil, nil)
			return
		}
		usage, err := agentusage.Read(usageDir)
		reply(w, usage, err)
	})
	mux.HandleFunc("GET /api/linux-apps", linuxCatalog(catalog))
	mux.HandleFunc("GET /api/tailscale", func(w http.ResponseWriter, r *http.Request) {
		if dev {
			reply(w, nil, nil) // A loopback preview must not reveal the machine's real tailnet.
			return
		}
		status, err := networkconfig.ReadTailnet(r.Context())
		if err != nil {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "Could not read Tailscale status", http.StatusServiceUnavailable)
			return
		}
		reply(w, status, nil)
	})
	mux.HandleFunc("GET /api/network", func(w http.ResponseWriter, r *http.Request) {
		config, err := networkconfig.Read(r.Context())
		if err != nil {
			http.Error(w, "Could not read the server network configuration", http.StatusInternalServerError)
			return
		}
		reply(w, config, nil)
	})
	mux.HandleFunc("GET /api/locations", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, locations.Names(), nil)
	})
	fileRoute := func(pattern string, handle func(*workspace.Files, http.ResponseWriter, *http.Request)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			name := r.URL.Query().Get("location")
			if name == "" {
				name = workspace.Workspace
			}
			files, ok := locations[name]
			if !ok {
				http.Error(w, "Unknown file location", http.StatusNotFound)
				return
			}
			handle(files, w, r)
		})
	}
	fileRoute("GET /api/files", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("path")
		if name == "" {
			name = "."
		}
		list, err := files.List(name)
		reply(w, list, err)
	})
	fileRoute("GET /api/file", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		doc, err := files.Read(r.URL.Query().Get("path"))
		reply(w, doc, err)
	})
	fileRoute("PUT /api/file", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		var doc workspace.Text
		if decode(w, r, &doc) {
			saved, err := files.Save(r.URL.Query().Get("path"), doc)
			reply(w, saved, err)
		}
	})
	fileRoute("POST /api/folder", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		reply(w, nil, files.Mkdir(r.URL.Query().Get("path")))
	})
	fileRoute("DELETE /api/file", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		reply(w, nil, files.Remove(r.URL.Query().Get("path")))
	})
	fileRoute("PUT /api/upload", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		defer r.Body.Close()
		reply(w, nil, files.Upload(r.URL.Query().Get("path"), r.Body))
	})
	fileRoute("GET /api/download", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("path")
		file, info, err := files.Download(name)
		if err != nil {
			reply(w, nil, err)
			return
		}
		defer file.Close()
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": path.Base(name)}))
		w.Header().Set("Cache-Control", "no-store")
		http.ServeContent(w, r, path.Base(name), info.ModTime(), file)
	})
	fileRoute("POST /api/transfer", func(files *workspace.Files, w http.ResponseWriter, r *http.Request) {
		var transfer struct {
			Operation   string `json:"operation"`
			From        string `json:"from"`
			To          string `json:"to"`
			Destination string `json:"destination"`
		}
		if !decode(w, r, &transfer) {
			return
		}
		target, ok := locations[transfer.Destination]
		if !ok {
			http.Error(w, "Unknown file location", http.StatusNotFound)
			return
		}
		if transfer.Operation != "copy" && transfer.Operation != "move" {
			reply(w, nil, workspace.ErrPath)
			return
		}
		reply(w, nil, files.Transfer(r.Context(), transfer.From, target, transfer.To, transfer.Operation == "move"))
	})

	mux.HandleFunc("GET /api/notes", func(w http.ResponseWriter, _ *http.Request) {
		items, err := notes.List()
		reply(w, items, err)
	})
	mux.HandleFunc("PUT /api/notes", func(w http.ResponseWriter, r *http.Request) {
		var note workspace.Note
		if decode(w, r, &note) {
			saved, err := notes.Save(note)
			reply(w, saved, err)
		}
	})
	mux.HandleFunc("DELETE /api/notes", func(w http.ResponseWriter, r *http.Request) {
		reply(w, nil, notes.Remove(r.URL.Query().Get("id"), r.URL.Query().Get("version")))
	})
}

func decode(w http.ResponseWriter, r *http.Request, dest any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 6*workspace.MaxText+4096)
	defer r.Body.Close()
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dest); err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			reply(w, nil, workspace.ErrTooLarge)
		} else {
			http.Error(w, "Invalid request", http.StatusBadRequest)
		}
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return false
	}
	return true
}

func reply(w http.ResponseWriter, value any, err error) {
	w.Header().Set("Cache-Control", "no-store")
	if err == nil {
		if value == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(value)
		return
	}
	code, message := http.StatusInternalServerError, "Workspace operation failed"
	switch {
	case errors.Is(err, workspace.ErrPath), errors.Is(err, workspace.ErrIntoSelf), errors.Is(err, workspace.ErrCrossFilesystem):
		code, message = http.StatusBadRequest, err.Error()
	case errors.Is(err, workspace.ErrNameInUse):
		code, message = http.StatusConflict, err.Error()
	case errors.Is(err, workspace.ErrConflict), errors.Is(err, fs.ErrExist):
		code, message = http.StatusConflict, workspace.ErrConflict.Error()
	case errors.Is(err, workspace.ErrTooLarge):
		code, message = http.StatusRequestEntityTooLarge, err.Error()
	case errors.Is(err, workspace.ErrText), errors.Is(err, workspace.ErrUnsupportedItem):
		code, message = http.StatusUnsupportedMediaType, err.Error()
	case errors.Is(err, fs.ErrNotExist):
		code, message = http.StatusNotFound, "File or folder no longer exists"
	case errors.Is(err, fs.ErrPermission):
		code, message = http.StatusForbidden, "File access denied"
	default:
		slog.Warn("workspace operation failed", "error", err)
	}
	http.Error(w, message, code)
}
