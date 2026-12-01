package main

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/quic-go/webtransport-go"

	"osota/internal/browser"
)

func registerBrowser(mux *http.ServeMux, relays *browser.Relays, wt *webtransport.Server) {
	mux.HandleFunc("POST /api/browser/open", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Address   string `json:"address"`
			Intercept bool   `json:"intercept"`
		}
		if !decode(w, r, &input) {
			return
		}
		open := relays.Open
		if input.Intercept {
			open = relays.OpenHTML
		}
		route, err := open(input.Address)
		if err == nil {
			reply(w, route, nil)
			return
		}
		if errors.Is(err, browser.ErrRelayUnavailable) {
			http.Error(w, browser.ErrRelayUnavailable.Error(), http.StatusServiceUnavailable)
			return
		}
		http.Error(w, err.Error(), http.StatusBadRequest)
	})
	mux.HandleFunc("POST /api/browser/handoff", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Source    string `json:"source"`
			Ticket    string `json:"ticket"`
			Activated bool   `json:"activated"`
		}
		if !decode(w, r, &input) {
			return
		}
		navigation, ok := relays.ResolveFrameNavigation(input.Source, input.Ticket, input.Activated)
		if !ok {
			http.Error(w, "Invalid or expired Browser handoff", http.StatusBadRequest)
			return
		}
		reply(w, navigation, nil)
	})
	mux.HandleFunc("CONNECT /browser-render", serveBrowserRenderer(wt))
}

func serveBrowserRenderer(server *webtransport.Server) http.HandlerFunc {
	// Bound Chromium memory on the host while allowing two server-rendered tabs.
	running := make(chan struct{}, 2)
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case running <- struct{}{}:
			defer func() { <-running }()
		default:
			http.Error(w, "Two Browser renderer sessions are already open", http.StatusTooManyRequests)
			return
		}
		session, err := server.Upgrade(w, r)
		if err != nil {
			http.Error(w, "Browser connection rejected", http.StatusBadRequest)
			return
		}
		defer session.CloseWithError(0, "")
		ctx, cancel := context.WithTimeout(session.Context(), 10*time.Second)
		stream, err := session.AcceptStream(ctx)
		cancel()
		if err != nil {
			return
		}
		defer stream.Close()
		open := func(ctx context.Context) (browser.VideoStream, func(), error) {
			media, err := session.OpenUniStreamSync(ctx)
			if err != nil {
				return nil, nil, err
			}
			return media, func() { media.CancelWrite(0) }, nil
		}
		_ = browser.Render(session.Context(), stream, open, r.URL.Query().Get("video") == "vp8")
	}
}
