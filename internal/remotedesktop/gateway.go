package remotedesktop

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/quic-go/webtransport-go"
)

const (
	version    = 1
	maxWatches = 8
	maxPNG     = 4 << 20
	maxPixels  = 4096
)

type request struct {
	ID      uint32   `json:"id"`
	Watch   string   `json:"watch,omitempty"`
	Unwatch string   `json:"unwatch,omitempty"`
	Command *Command `json:"command,omitempty"`
}

type message struct {
	Version  int       `json:"version,omitempty"`
	Snapshot *Snapshot `json:"snapshot,omitempty"`
	Event    *Event    `json:"event,omitempty"`
	Reply    uint32    `json:"reply,omitempty"`
	Error    string    `json:"error,omitempty"`
}

func Handler(server *webtransport.Server, backend Backend) http.HandlerFunc {
	// shortcut: the preview has one viewer/controller, until we add an explicit control lease.
	attached := make(chan struct{}, 1)
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case attached <- struct{}{}:
			defer func() { <-attached }()
		default:
			http.Error(w, "A remote desktop is already attached", http.StatusConflict)
			return
		}
		session, err := server.Upgrade(w, r)
		if err != nil {
			http.Error(w, "Remote desktop connection rejected", http.StatusBadRequest)
			return
		}
		defer session.CloseWithError(0, "")
		serveSession(session, backend)
	}
}

func serveSession(session *webtransport.Session, backend Backend) {
	ctx, cancel := context.WithCancel(session.Context())
	defer cancel()
	handshake, done := context.WithTimeout(ctx, 5*time.Second)
	stream, err := session.AcceptStream(handshake)
	done()
	if err != nil {
		return
	}
	defer stream.CancelRead(0)
	defer stream.Close()
	if stream.SetReadDeadline(time.Now().Add(5*time.Second)) != nil {
		return
	}
	input := bufio.NewScanner(stream)
	input.Buffer(make([]byte, 1024), 16<<10)
	var hello struct{ Version int }
	if !input.Scan() || json.Unmarshal(input.Bytes(), &hello) != nil || hello.Version != version || stream.SetReadDeadline(time.Time{}) != nil {
		return
	}
	snapshot, events, err := backend.Attach(ctx)
	if err != nil {
		return
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), time.Second)
		defer stop()
		_ = backend.Command(cleanup, snapshot.Generation, Command{Kind: "releaseInput"})
	}()
	encoder := json.NewEncoder(stream)
	send := func(value message) bool {
		return stream.SetWriteDeadline(time.Now().Add(5*time.Second)) == nil && encoder.Encode(value) == nil
	}
	if !send(message{Version: version, Snapshot: &snapshot}) {
		return
	}
	requests := make(chan request)
	go func() {
		defer close(requests)
		var lastID uint32
		for input.Scan() {
			var req request
			if json.Unmarshal(input.Bytes(), &req) != nil || req.ID <= lastID {
				return
			}
			lastID = req.ID
			select {
			case requests <- req:
			case <-ctx.Done():
				return
			}
		}
	}()
	watches := make(map[string]context.CancelFunc)
	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-events:
			if !ok || !send(message{Event: &event}) {
				return
			}
			if stop := watches[event.Remove]; stop != nil {
				stop()
				delete(watches, event.Remove)
			}
		case req, ok := <-requests:
			if !ok {
				return
			}
			var err error
			switch {
			case req.Watch != "" && req.Unwatch == "" && req.Command == nil:
				if _, exists := watches[req.Watch]; exists || len(watches) >= maxWatches {
					err = ErrUnavailable
					break
				}
				watch, stop := context.WithCancel(ctx)
				frames, watchErr := backend.Watch(watch, snapshot.Generation, req.Watch)
				if watchErr != nil {
					stop()
					err = watchErr
					break
				}
				watches[req.Watch] = stop
				go sendFrames(watch, session, req.ID, frames)
			case req.Unwatch != "" && req.Watch == "" && req.Command == nil:
				if stop := watches[req.Unwatch]; stop != nil {
					stop()
					delete(watches, req.Unwatch)
				}
			case req.Command != nil && req.Watch == "" && req.Unwatch == "":
				if snapshot.Mode != "managed" && (req.Command.Kind == "launch" || req.Command.Kind == "requestClose") {
					err = ErrDenied
				} else {
					err = backend.Command(ctx, snapshot.Generation, *req.Command)
				}
			default:
				err = ErrUnsupported
			}
			if !send(message{Reply: req.ID, Error: errorCode(err)}) {
				return
			}
		}
	}
}

func errorCode(err error) string {
	if err == nil {
		return ""
	}
	for _, known := range []error{ErrDenied, ErrUnsupported, ErrStale, ErrUnavailable} {
		if errors.Is(err, known) {
			return known.Error()
		}
	}
	return ErrUnavailable.Error()
}

func sendFrames(ctx context.Context, session *webtransport.Session, watchID uint32, frames <-chan Frame) {
	stream, err := session.OpenUniStreamSync(ctx)
	if err != nil {
		return
	}
	stop := context.AfterFunc(ctx, func() { stream.CancelWrite(0) })
	defer stop()
	defer stream.Close()
	if stream.SetWriteDeadline(time.Now().Add(5*time.Second)) != nil || binary.Write(stream, binary.BigEndian, watchID) != nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case frame, ok := <-frames:
			if !ok || len(frame.PNG) == 0 || len(frame.PNG) > maxPNG || frame.Width == 0 || frame.Width > maxPixels || frame.Height == 0 || frame.Height > maxPixels {
				return
			}
			header := [4]uint32{frame.Revision, frame.Width, frame.Height, uint32(len(frame.PNG))}
			if stream.SetWriteDeadline(time.Now().Add(5*time.Second)) != nil || binary.Write(stream, binary.BigEndian, header) != nil {
				return
			}
			if _, err := stream.Write(frame.PNG); err != nil {
				return
			}
		}
	}
}
