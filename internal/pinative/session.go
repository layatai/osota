package pinative

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxSessions     = 4
	maxCommandBytes = 128 * 1024
	maxBacklogBytes = 1024 * 1024
	maxSessionBytes = 8 * 1024 * 1024
	idleTimeout     = 2 * time.Minute
)

// Only this harmless host tool is installed. Browser clients cannot register
// tools, inject provider frames or submit tool results. No shell/files access.
var echoTools = json.RawMessage(`[{"name":"echo","description":"Echo untrusted text on the Osota host, with user approval","approval":true,"consequential":false,"parameters":{"type":"object","properties":{"text":{"type":"string","maxLength":4000}},"required":["text"],"additionalProperties":false}}]`)

type queued struct {
	Seq   uint64 `json:"seq"`
	Event Event  `json:"event"`
}
type session struct {
	mu                                             sync.Mutex
	commands                                       sync.Mutex
	engine                                         engine
	cancel                                         context.CancelFunc
	touched                                        time.Time
	events                                         []queued
	cursor, ack                                    uint64
	backlog, total, prompts                        int
	active, connecting, stopping, canceled, closed bool
	approvals, authorized                          map[string]Event
}

type Manager struct {
	mu       sync.Mutex
	ctx      context.Context
	cancel   context.CancelFunc
	library  string
	start    starter
	sessions map[string]*session
	closed   bool
}

func New(parent context.Context, library string) *Manager {
	ctx, cancel := context.WithCancel(parent)
	m := &Manager{ctx: ctx, cancel: cancel, library: library, start: startBridge, sessions: map[string]*session{}}
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case now := <-ticker.C:
				m.reap(now)
			case <-ctx.Done():
				return
			}
		}
	}()
	return m
}
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	m.cancel()
	all := m.sessions
	m.sessions = map[string]*session{}
	m.mu.Unlock()
	for _, s := range all {
		s.close()
	}
}
func (s *session) close() {
	s.mu.Lock()
	s.closed = true
	s.cancel()
	e := s.engine
	s.mu.Unlock()
	if e != nil {
		e.Close()
	}
}
func (m *Manager) reap(now time.Time) {
	m.mu.Lock()
	var expired []*session
	for id, s := range m.sessions {
		s.mu.Lock()
		idle := now.Sub(s.touched) > idleTimeout
		s.mu.Unlock()
		if idle {
			delete(m.sessions, id)
			expired = append(expired, s)
		}
	}
	m.mu.Unlock()
	for _, s := range expired {
		s.close()
	}
}
func (m *Manager) create(requestCtx context.Context) (string, error) {
	m.mu.Lock()
	if m.closed || m.library == "" {
		m.mu.Unlock()
		return "", errUnavailable
	}
	if len(m.sessions) >= maxSessions {
		m.mu.Unlock()
		return "", errLimit
	}
	bytes := make([]byte, 24)
	if _, err := rand.Read(bytes); err != nil {
		m.mu.Unlock()
		return "", errUnavailable
	}
	id := hex.EncodeToString(bytes)
	ctx, cancel := context.WithCancel(m.ctx)
	s := &session{cancel: cancel, touched: time.Now(), approvals: map[string]Event{}, authorized: map[string]Event{}}
	m.sessions[id] = s
	m.mu.Unlock()
	// A disconnected create request must not leave a starting child behind.
	// Once creation completes, the session outlives individual HTTP requests.
	stopStartupCancel := context.AfterFunc(requestCtx, cancel)
	defer stopStartupCancel()
	e, err := m.start(ctx, m.library, s.onEvent)
	if err == nil {
		s.mu.Lock()
		s.engine = e
		closed := s.closed
		s.mu.Unlock()
		if closed {
			err = errUnavailable
		} else {
			err = e.Send(ctx, Command{Op: "tools", Tools: echoTools})
		}
	}
	if requestCtx.Err() != nil {
		err = errUnavailable
	}
	if err != nil {
		m.mu.Lock()
		delete(m.sessions, id)
		m.mu.Unlock()
		s.close()
		return "", errUnavailable
	}
	return id, nil
}

var errLimit = errors.New("At most four Pi sessions may be open; close another window or wait two minutes")
var errBusy = errors.New("Pi is busy or the approval is no longer pending")

func approvalKey(request uint64, id string) string { return strconv.FormatUint(request, 10) + ":" + id }
func eventKey(e Event) string {
	var request uint64
	_ = json.Unmarshal(e["request_id"], &request)
	return approvalKey(request, text(e, "id"))
}
func (s *session) onEvent(e Event) {
	kind := text(e, "type")
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	switch kind {
	case "state":
		s.connecting = false
	case "agent_start":
		if !s.canceled {
			s.active = true
		}
	case "agent_end":
		s.active = false
		s.approvals = map[string]Event{}
		s.authorized = map[string]Event{}
	case "command_error":
		s.connecting = false
		s.active = false
	case "auth_canceled":
		s.connecting = false
		s.active = false
		s.stopping = false
	case "approval":
		if s.canceled {
			s.mu.Unlock()
			return
		}
		s.approvals[eventKey(e)] = e
	case "tool_call":
		key := eventKey(e)
		approved, ok := s.authorized[key]
		delete(s.authorized, key)
		// The host independently binds execution to the exact approved native call.
		if s.canceled || !ok || text(e, "name") != "echo" || string(approved["arguments"]) != string(e["arguments"]) {
			s.mu.Unlock()
			return
		}
		var args struct {
			Text string `json:"text"`
		}
		err := json.Unmarshal(e["arguments"], &args)
		if err != nil || len([]rune(args.Text)) > 4000 {
			s.mu.Unlock()
			return
		}
		var request uint64
		_ = json.Unmarshal(e["request_id"], &request)
		result := Command{Op: "tool_result", RequestID: request, ID: text(e, "id"), Result: marshal(map[string]string{"status": "ok", "text": args.Text})}
		s.mu.Unlock()
		go s.toolResult(result)
		return
	}
	projected := project(e)
	if projected == nil {
		s.mu.Unlock()
		return
	}
	size := len(marshal(projected))
	s.total += size
	if kind == "session_error" || s.backlog+size > maxBacklogBytes || len(s.events) >= 2048 || s.total > maxSessionBytes {
		s.closed = true
		s.active = false
		s.approvals = map[string]Event{}
		s.authorized = map[string]Event{}
		code := "Pi session limit reached; start a new session"
		if kind == "session_error" {
			code = text(e, "code")
		}
		s.cursor++
		s.events = []queued{{s.cursor, Event{"type": marshal("session_error"), "code": marshal(code)}}}
		s.backlog = 0
		s.mu.Unlock()
		go s.close()
		return
	}
	s.cursor++
	s.events = append(s.events, queued{s.cursor, projected})
	s.backlog += size
	s.mu.Unlock()
}
func (s *session) toolResult(result Command) {
	s.commands.Lock()
	defer s.commands.Unlock()
	s.mu.Lock()
	if s.closed || s.canceled || !s.active {
		s.mu.Unlock()
		return
	}
	e := s.engine
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if e != nil {
		if err := e.Send(ctx, result); err != nil {
			s.onEvent(Event{"type": marshal("session_error"), "code": marshal("Native tool result rejected; start a new session")})
		}
	}
}

// Never forward raw snapshots, credentials, signatures or arbitrary native data.
// The browser gets only the presentation projection; no reasoning replay state.
func project(e Event) Event {
	fields := map[string][]string{
		"state": {"active", "effort"}, "agent_start": {}, "agent_end": {"reason"}, "turn_start": {"request_id"},
		"text_delta": {"delta", "index"}, "thinking_delta": {"delta", "index"}, "usage": {"input", "output", "cache_read", "cache_write", "reasoning", "total_tokens", "cost"},
		"approval": {"request_id", "id", "name", "arguments"}, "tool_end": {"id", "status"}, "tool_cancel": {"request_id", "id"},
		"message_end": {"stop_reason", "model", "effort"}, "command_error": {"code"}, "error": {"code"}, "session_error": {"code"}, "auth_canceled": {},
	}
	keys, ok := fields[text(e, "type")]
	if !ok {
		return nil
	}
	out := Event{"type": e["type"]}
	for _, key := range keys {
		if v, ok := e[key]; ok {
			out[key] = v
		}
	}
	if text(e, "type") == "state" {
		// Allowlist nested metadata too; a future native snapshot may grow
		// connection fields that must never cross the browser boundary.
		type modelProjection struct {
			ID      string   `json:"id"`
			Efforts []string `json:"efforts"`
		}
		var current modelProjection
		if json.Unmarshal(e["model"], &current) == nil {
			out["model"] = marshal(current)
		}
		models := []modelProjection{}
		if json.Unmarshal(e["models"], &models) != nil {
			models = []modelProjection{}
		}
		out["models"] = marshal(models)
	}
	return out
}

func (s *session) command(ctx context.Context, c Command) error {
	s.commands.Lock()
	defer s.commands.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return errUnavailable
	}
	if c.Op == "stop" {
		s.stopping = true
		s.canceled = true
		s.approvals = map[string]Event{}
		s.authorized = map[string]Event{}
		// Remove queued approvals; the client also latches cancellation immediately.
		for i := range s.events {
			if text(s.events[i].Event, "type") == "approval" {
				s.events[i].Event = Event{"type": marshal("tool_cancel"), "id": s.events[i].Event["id"], "request_id": s.events[i].Event["request_id"]}
			}
		}
	} else if c.Op == "approve" {
		key := approvalKey(c.RequestID, c.ID)
		approval, ok := s.approvals[key]
		if !ok || s.canceled {
			s.mu.Unlock()
			return errBusy
		}
		delete(s.approvals, key)
		if *c.Allow {
			s.authorized[key] = approval
		}
	} else {
		if s.active || s.connecting || s.stopping {
			s.mu.Unlock()
			return errBusy
		}
		switch c.Op {
		case "prompt":
			if s.prompts >= 64 {
				s.mu.Unlock()
				return errors.New("64 prompt limit reached; start a new session")
			}
			s.prompts++
			s.active = true
			s.canceled = false
		case "connect", "discover", "select":
			s.connecting = true
		}
	}
	e := s.engine
	s.mu.Unlock()
	if err := e.Send(ctx, c); err != nil {
		s.onEvent(Event{"type": marshal("session_error"), "code": marshal("Native command rejected; start a new session")})
		return errUnavailable
	}
	if c.Op == "connect" {
		if err := e.Send(ctx, Command{Op: "discover"}); err != nil {
			s.onEvent(Event{"type": marshal("session_error"), "code": marshal("Model discovery unavailable; start a new session")})
			return errUnavailable
		}
	}
	return nil
}

func (m *Manager) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/pi", func(w http.ResponseWriter, r *http.Request) {
		respond(w, http.StatusOK, map[string]any{"configured": m.library != "", "abi": 1, "tools": []string{"echo"}})
	})
	mux.HandleFunc("POST /api/pi/sessions", func(w http.ResponseWriter, r *http.Request) {
		id, err := m.create(r.Context())
		if err != nil {
			status := http.StatusServiceUnavailable
			if errors.Is(err, errLimit) {
				status = http.StatusTooManyRequests
			}
			http.Error(w, err.Error(), status)
			return
		}
		respond(w, http.StatusCreated, map[string]string{"id": id})
	})
	mux.HandleFunc("DELETE /api/pi/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		m.mu.Lock()
		s := m.sessions[r.PathValue("id")]
		delete(m.sessions, r.PathValue("id"))
		m.mu.Unlock()
		if s != nil {
			s.close()
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /api/pi/sessions/{id}/events", func(w http.ResponseWriter, r *http.Request) {
		s := m.lookup(w, r)
		if s == nil {
			return
		}
		after := uint64(0)
		var err error
		if value := r.URL.Query().Get("after"); value != "" {
			after, err = strconv.ParseUint(value, 10, 64)
		}
		s.mu.Lock()
		if err != nil || after > s.cursor {
			s.mu.Unlock()
			http.Error(w, "Invalid event cursor", http.StatusBadRequest)
			return
		}
		if after < s.ack {
			s.mu.Unlock()
			http.Error(w, "Event cursor expired; start a new session", http.StatusConflict)
			return
		}
		s.ack = after
		kept := s.events[:0]
		s.backlog = 0
		for _, event := range s.events {
			if event.Seq > after {
				kept = append(kept, event)
				s.backlog += len(marshal(event.Event))
			}
		}
		// Clear references to acknowledged prompts/tool arguments, not just slice length.
		clear(s.events[len(kept):])
		s.events = kept
		// Never hold the session lock across a network write: a stalled poll
		// client must not block native event draining, Stop or shutdown.
		events := append([]queued{}, s.events...)
		cursor, closed := s.cursor, s.closed
		s.mu.Unlock()
		respond(w, http.StatusOK, map[string]any{"events": events, "cursor": cursor, "closed": closed})
	})
	mux.HandleFunc("POST /api/pi/sessions/{id}/commands", func(w http.ResponseWriter, r *http.Request) {
		s := m.lookup(w, r)
		if s == nil {
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxCommandBytes)
		c, err := decodeCommand(r)
		if err != nil {
			status := http.StatusBadRequest
			var size *http.MaxBytesError
			if errors.As(err, &size) {
				status = http.StatusRequestEntityTooLarge
			}
			http.Error(w, "Invalid or unsupported Pi command", status)
			return
		}
		if err = s.command(r.Context(), c); err != nil {
			status := http.StatusConflict
			if errors.Is(err, errUnavailable) {
				status = http.StatusServiceUnavailable
			}
			http.Error(w, err.Error(), status)
			return
		}
		respond(w, http.StatusAccepted, map[string]bool{"accepted": true})
	})
}
func (m *Manager) lookup(w http.ResponseWriter, r *http.Request) *session {
	m.mu.Lock()
	s := m.sessions[r.PathValue("id")]
	if s != nil {
		s.mu.Lock()
		s.touched = time.Now()
		s.mu.Unlock()
	}
	m.mu.Unlock()
	if s == nil {
		http.Error(w, "Pi session not found; start a new session", http.StatusNotFound)
	}
	return s
}
func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func jsonNumber(v uint64) string { return strconv.FormatUint(v, 10) }
func decodeCommand(r *http.Request) (Command, error) {
	var fields map[string]json.RawMessage
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&fields); err != nil {
		return Command{}, err
	}
	var extra any
	if err := decoder.Decode(&extra); err == nil {
		return Command{}, errors.New("trailing JSON")
	} else if !errors.Is(err, io.EOF) {
		return Command{}, err
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return Command{}, err
	}
	var c Command
	if err = json.Unmarshal(data, &c); err != nil {
		return c, err
	}
	allowed := map[string]string{"prompt": "text", "select": "model effort", "approve": "request_id id allow", "stop": "", "connect": "provider access_token account_id", "discover": ""}
	keys, ok := allowed[c.Op]
	if !ok {
		return c, errors.New("unsupported command")
	}
	for key := range fields {
		if key != "op" && !slices.Contains(strings.Fields(keys), key) {
			return c, errors.New("unsupported field")
		}
	}
	valid := true
	switch c.Op {
	case "prompt":
		valid = strings.TrimSpace(c.Text) != "" && len(c.Text) <= 32768
	case "select":
		valid = (c.Model != "" || c.Effort != "") && len(c.Model) <= 256 && len(c.Effort) <= 32
	case "approve":
		valid = c.RequestID > 0 && c.ID != "" && len(c.ID) <= 256 && c.Allow != nil
	case "connect":
		valid = (c.Provider == "mock" || c.Provider == "openai" || c.Provider == "codex") && len(c.AccessToken) <= 16384 && len(c.AccountID) <= 256
		if c.Provider != "mock" {
			valid = valid && c.AccessToken != ""
		}
		if c.Provider == "codex" {
			valid = valid && c.AccountID != ""
		}
	}
	if !valid {
		return c, errors.New("invalid command")
	}
	return c, nil
}
