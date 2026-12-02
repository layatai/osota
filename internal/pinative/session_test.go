package pinative

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeEngine struct {
	mu       sync.Mutex
	commands []Command
	closed   bool
}

func (e *fakeEngine) Send(_ context.Context, c Command) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.commands = append(e.commands, c)
	return nil
}
func (e *fakeEngine) Close() { e.mu.Lock(); defer e.mu.Unlock(); e.closed = true }
func testManager(t *testing.T) (*Manager, *fakeEngine) {
	t.Helper()
	e := &fakeEngine{}
	m := New(context.Background(), "/operator/libpi_native.so")
	m.start = func(_ context.Context, _ string, event func(Event)) (engine, error) {
		event(Event{"type": raw("state"), "models": json.RawMessage(`[{"id":"mock","efforts":["off","high"]}]`), "model": json.RawMessage(`{"id":"mock"}`)})
		return e, nil
	}
	t.Cleanup(m.Close)
	return m, e
}
func raw(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
func api(t *testing.T, m *Manager, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	mux := http.NewServeMux()
	m.Register(mux)
	w := httptest.NewRecorder()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	mux.ServeHTTP(w, r)
	return w
}
func create(t *testing.T, m *Manager) string {
	t.Helper()
	w := api(t, m, "POST", "/api/pi/sessions", "")
	if w.Code != 201 {
		t.Fatalf("create %d: %s", w.Code, w.Body)
	}
	var v struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil || len(v.ID) < 32 {
		t.Fatalf("invalid session: %s", w.Body)
	}
	return v.ID
}
func getSession(t *testing.T, m *Manager, id string) *session {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id]
}
func TestUnavailableAndUnknownSession(t *testing.T) {
	m := New(context.Background(), "")
	defer m.Close()
	if w := api(t, m, "POST", "/api/pi/sessions", ""); w.Code != 503 {
		t.Fatalf("status %d", w.Code)
	}
	if w := api(t, m, "GET", "/api/pi/sessions/not-a-session/events", ""); w.Code != 404 {
		t.Fatalf("status %d", w.Code)
	}
}
func TestCommandBoundary(t *testing.T) {
	m, e := testManager(t)
	id := create(t, m)
	path := "/api/pi/sessions/" + id + "/commands"
	for _, body := range []string{`{"op":"tools","tools":[]}`, `{"op":"tool_result","id":"x"}`, `{"op":"auth_refresh","refresh_token":"never-accept"}`, `{"op":"prompt","text":42}`, `{"op":"prompt","text":" "}`, `{"op":"prompt","text":"x","attachments":[]}`, `{"op":"stop","access_token":"x"}`, `{"op":"stop"} {}`, `{"op":"approve","request_id":-1,"id":"x","allow":true}`, `{"op":"approve","request_id":1,"id":"x","allow":"true"}`, `{"op":"connect","provider":"codex","access_token":"x"}`, `{"op":"connect","provider":"other","access_token":"x"}`} {
		if w := api(t, m, "POST", path, body); w.Code != 400 {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
	}
	if w := api(t, m, "POST", path, `{"op":"prompt","text":"hello 世界 🦀"}`); w.Code != 202 {
		t.Fatalf("prompt %d %s", w.Code, w.Body)
	}
	if w := api(t, m, "POST", path, `{"op":"prompt","text":"overlap"}`); w.Code != 409 {
		t.Fatalf("overlap %d", w.Code)
	}
	if w := api(t, m, "POST", path, `{"op":"stop"}`); w.Code != 202 {
		t.Fatalf("stop %d %s", w.Code, w.Body)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.commands) != 3 || e.commands[1].Text != "hello 世界 🦀" || e.commands[2].Op != "stop" {
		t.Fatalf("commands %+v", e.commands)
	}
}
func TestApprovalsAreBoundToRequestAndStop(t *testing.T) {
	m, e := testManager(t)
	id := create(t, m)
	s := getSession(t, m, id)
	path := "/api/pi/sessions/" + id + "/commands"
	_ = api(t, m, "POST", path, `{"op":"prompt","text":"/echo hello"}`)
	approval := Event{"type": raw("approval"), "request_id": raw(1), "id": raw("call"), "name": raw("echo"), "arguments": raw(map[string]string{"text": "hello"})}
	s.onEvent(approval)
	if w := api(t, m, "POST", path, `{"op":"approve","request_id":2,"id":"call","allow":true}`); w.Code != 409 {
		t.Fatalf("stale approval: %d", w.Code)
	}
	if w := api(t, m, "POST", path, `{"op":"approve","request_id":1,"id":"call","allow":true}`); w.Code != 202 {
		t.Fatalf("approve: %d %s", w.Code, w.Body)
	}
	call := Event{"type": raw("tool_call"), "request_id": raw(1), "id": raw("call"), "name": raw("echo"), "arguments": raw(map[string]string{"text": "hello"})}
	s.onEvent(call)
	deadline := time.Now().Add(time.Second)
	for {
		e.mu.Lock()
		n := len(e.commands)
		e.mu.Unlock()
		if n >= 4 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("echo did not finish")
		}
		time.Sleep(time.Millisecond)
	}
	e.mu.Lock()
	if e.commands[3].Op != "tool_result" || !strings.Contains(string(e.commands[3].Result), "hello") {
		t.Errorf("tool result %+v", e.commands[3])
	}
	e.mu.Unlock()
	_ = api(t, m, "POST", path, `{"op":"stop"}`)
	s.onEvent(approval)
	s.onEvent(call)
	if w := api(t, m, "POST", path, `{"op":"approve","request_id":1,"id":"call","allow":true}`); w.Code != 409 {
		t.Fatalf("approval after stop: %d", w.Code)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.commands) != 5 {
		t.Fatalf("late tool executed: %+v", e.commands)
	}
}
func TestProjectionNeverReturnsCredentialsOrNativeHistory(t *testing.T) {
	m, _ := testManager(t)
	id := create(t, m)
	s := getSession(t, m, id)
	s.onEvent(Event{"type": raw("credentials"), "credentials": raw("secret-refresh")})
	s.onEvent(Event{"type": raw("state"), "models": json.RawMessage(`[{"id":"mock","efforts":["off"],"access_token":"secret-nested-model"}]`), "model": json.RawMessage(`{"id":"mock","credentials":"secret-nested-current"}`), "history": raw("secret-history"), "access_token": raw("secret-access")})
	s.onEvent(Event{"type": raw("message_end"), "stop_reason": raw("stop"), "output": raw("encrypted-private-reasoning")})
	w := api(t, m, "GET", "/api/pi/sessions/"+id+"/events?after=0", "")
	if w.Code != 200 || strings.Contains(w.Body.String(), "secret") || strings.Contains(w.Body.String(), "encrypted") {
		t.Fatalf("unsafe projection %d %s", w.Code, w.Body)
	}
	var v struct {
		Cursor uint64 `json:"cursor"`
		Events []any  `json:"events"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &v)
	w = api(t, m, "GET", "/api/pi/sessions/"+id+"/events?after="+jsonNumber(v.Cursor), "")
	_ = json.Unmarshal(w.Body.Bytes(), &v)
	if len(v.Events) != 0 {
		t.Fatalf("cursor did not acknowledge events: %s", w.Body)
	}
	if w := api(t, m, "GET", "/api/pi/sessions/"+id+"/events?after=999999", ""); w.Code != 400 {
		t.Fatalf("future cursor: %d", w.Code)
	}
}
func TestLimitsAndDelete(t *testing.T) {
	m, e := testManager(t)
	id := create(t, m)
	for i := 1; i < maxSessions; i++ {
		create(t, m)
	}
	if w := api(t, m, "POST", "/api/pi/sessions", ""); w.Code != 429 {
		t.Fatalf("session limit: %d", w.Code)
	}
	if w := api(t, m, "POST", "/api/pi/sessions/"+id+"/commands", `{"op":"prompt","text":"`+strings.Repeat("x", maxCommandBytes)+`"}`); w.Code != 413 {
		t.Fatalf("body limit: %d", w.Code)
	}
	if w := api(t, m, "DELETE", "/api/pi/sessions/"+id, ""); w.Code != 204 {
		t.Fatalf("delete: %d", w.Code)
	}
	e.mu.Lock()
	closed := e.closed
	e.mu.Unlock()
	if !closed {
		t.Fatal("delete did not close native process")
	}
	if w := api(t, m, "GET", "/api/pi/sessions/"+id+"/events", ""); w.Code != 404 {
		t.Fatalf("deleted session: %d", w.Code)
	}
}
func TestBacklogFailsClosedAndIdleReaps(t *testing.T) {
	m, _ := testManager(t)
	id := create(t, m)
	s := getSession(t, m, id)
	s.onEvent(Event{"type": raw("text_delta"), "delta": raw(strings.Repeat("x", maxBacklogBytes+1))})
	s.mu.Lock()
	closed := s.closed
	s.mu.Unlock()
	if !closed {
		t.Fatal("unbounded event backlog")
	}
	s.mu.Lock()
	s.touched = time.Now().Add(-idleTimeout - time.Second)
	s.mu.Unlock()
	m.reap(time.Now())
	if w := api(t, m, "GET", "/api/pi/sessions/"+id+"/events", ""); w.Code != 404 {
		t.Fatalf("idle session retained: %d", w.Code)
	}
}
