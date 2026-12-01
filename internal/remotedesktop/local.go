package remotedesktop

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// LocalBackend reaches a separately supervised desktop agent on a private Unix socket.
// The host and URL are constants; no browser-supplied address is dialed.
func LocalBackend(socket string) Backend {
	dialer := net.Dialer{Timeout: 3 * time.Second}
	return &localBackend{client: &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", socket)
		},
		ResponseHeaderTimeout: 5 * time.Second,
	}}}
}

type localBackend struct{ client *http.Client }

func (b *localBackend) request(ctx context.Context, method, path string, body io.Reader) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, method, "http://agent"+path, body)
	if err != nil {
		return nil, err
	}
	response, err := b.client.Do(req)
	if err != nil {
		return nil, ErrUnavailable
	}
	if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusNoContent {
		response.Body.Close()
		switch response.Header.Get("Osota-Error") {
		case "denied":
			return nil, ErrDenied
		case "unsupported":
			return nil, ErrUnsupported
		case "stale":
			return nil, ErrStale
		default:
			return nil, ErrUnavailable
		}
	}
	return response.Body, nil
}

func (b *localBackend) Attach(ctx context.Context) (Snapshot, <-chan Event, error) {
	var snapshot Snapshot
	body, err := b.request(ctx, http.MethodGet, "/session", nil)
	if err != nil {
		return snapshot, nil, err
	}
	decoder := json.NewDecoder(body)
	if err := decoder.Decode(&snapshot); err != nil {
		body.Close()
		return snapshot, nil, ErrUnavailable
	}
	out := relay(ctx, body, func() (Event, error) {
		var event Event
		err := decoder.Decode(&event)
		return event, err
	})
	return snapshot, out, nil
}

func (b *localBackend) Watch(ctx context.Context, generation, window string) (<-chan Frame, error) {
	query := url.Values{"generation": {generation}, "window": {window}}
	body, err := b.request(ctx, http.MethodGet, "/frames?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	return relay(ctx, body, func() (Frame, error) { return readFrame(body) }), nil
}

func relay[T any](ctx context.Context, body io.ReadCloser, read func() (T, error)) <-chan T {
	out := make(chan T)
	go func() {
		defer close(out)
		defer body.Close()
		for {
			v, err := read()
			if err != nil {
				return
			}
			select {
			case out <- v:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func (b *localBackend) Command(ctx context.Context, generation string, cmd Command) error {
	data, err := json.Marshal(cmd)
	if err != nil {
		return ErrUnsupported
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	body, err := b.request(ctx, http.MethodPost, "/command?generation="+url.QueryEscape(generation), strings.NewReader(string(data)))
	if err != nil {
		return err
	}
	return body.Close()
}

func ServeLocal(ctx context.Context, socket string, backend Backend) error {
	if !filepath.IsAbs(socket) {
		return errors.New("desktop socket must be an absolute path")
	}
	dir := filepath.Dir(socket)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if info.Mode().Perm()&0077 != 0 {
		return errors.New("desktop socket directory must be private (0700)")
	}
	listener, err := net.Listen("unix", socket)
	if err != nil {
		return err
	}
	defer listener.Close()
	if err := os.Chmod(socket, 0600); err != nil {
		return err
	}
	server := &http.Server{Handler: localRoutes(backend), ReadHeaderTimeout: 3 * time.Second,
		BaseContext: func(net.Listener) context.Context { return ctx }}
	stop := context.AfterFunc(ctx, func() { _ = server.Close() })
	defer stop()
	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func localRoutes(backend Backend) http.Handler {
	mux := http.NewServeMux()
	fail := func(w http.ResponseWriter, err error) {
		w.Header().Set("Osota-Error", errorCode(err))
		http.Error(w, "Desktop request rejected", http.StatusBadRequest)
	}
	// This is independent of the web gateway's lease: two gateway processes cannot control one agent.
	lease := make(chan struct{}, 1)
	mux.HandleFunc("GET /session", func(w http.ResponseWriter, r *http.Request) {
		select {
		case lease <- struct{}{}:
			defer func() { <-lease }()
		default:
			fail(w, ErrDenied)
			return
		}
		snapshot, events, err := backend.Attach(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		defer func() {
			cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			_ = backend.Command(cleanup, snapshot.Generation, Command{Kind: "releaseInput"})
		}()
		encoder := json.NewEncoder(w)
		controller := http.NewResponseController(w)
		send := func(v any) bool {
			return controller.SetWriteDeadline(time.Now().Add(5*time.Second)) == nil && encoder.Encode(v) == nil && controller.Flush() == nil
		}
		if !send(snapshot) {
			return
		}
		for {
			select {
			case <-r.Context().Done():
				return
			case event, ok := <-events:
				if !ok || !send(event) {
					return
				}
			}
		}
	})
	mux.HandleFunc("GET /frames", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		frames, err := backend.Watch(r.Context(), q.Get("generation"), q.Get("window"))
		if err != nil {
			fail(w, err)
			return
		}
		controller := http.NewResponseController(w)
		if controller.Flush() != nil {
			return
		}
		for {
			select {
			case <-r.Context().Done():
				return
			case frame, ok := <-frames:
				if !ok || controller.SetWriteDeadline(time.Now().Add(5*time.Second)) != nil || writeFrame(w, frame) != nil || controller.Flush() != nil {
					return
				}
			}
		}
	})
	mux.HandleFunc("POST /command", func(w http.ResponseWriter, r *http.Request) {
		var cmd Command
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
		if err := decoder.Decode(&cmd); err != nil || decoder.Decode(new(any)) != io.EOF {
			fail(w, ErrUnsupported)
			return
		}
		if err := backend.Command(r.Context(), r.URL.Query().Get("generation"), cmd); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	return mux
}
