package pinative

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFailedLoadDoesNotLeakPathOrSession(t *testing.T) {
	for _, path := range []string{"relative.so", filepath.Join(t.TempDir(), "private-library.so")} {
		m := New(context.Background(), path)
		w := api(t, m, "POST", "/api/pi/sessions", "")
		if w.Code != 503 || strings.Contains(w.Body.String(), path) {
			t.Fatalf("unsafe load failure: %d %s", w.Code, w.Body)
		}
		m.mu.Lock()
		count := len(m.sessions)
		m.mu.Unlock()
		m.Close()
		if count != 0 {
			t.Fatal("failed load retained a session slot")
		}
	}
}

type stalledWriter struct {
	*httptest.ResponseRecorder
	entered chan struct{}
	release chan struct{}
}

func (w *stalledWriter) Write(data []byte) (int, error) {
	close(w.entered)
	<-w.release
	return w.ResponseRecorder.Write(data)
}
func TestStalledPollDoesNotBlockStop(t *testing.T) {
	m, _ := testManager(t)
	id := create(t, m)
	mux := http.NewServeMux()
	m.Register(mux)
	writer := &stalledWriter{httptest.NewRecorder(), make(chan struct{}), make(chan struct{})}
	pollDone := make(chan struct{})
	defer func() { close(writer.release); <-pollDone }()
	go func() {
		defer close(pollDone)
		mux.ServeHTTP(writer, httptest.NewRequest("GET", "/api/pi/sessions/"+id+"/events", nil))
	}()
	<-writer.entered
	stopDone := make(chan int, 1)
	go func() { stopDone <- api(t, m, "POST", "/api/pi/sessions/"+id+"/commands", `{"op":"stop"}`).Code }()
	select {
	case code := <-stopDone:
		if code != 202 {
			t.Errorf("Stop %d", code)
		}
	case <-time.After(time.Second):
		t.Error("stalled poll writer blocked Stop")
	}
}

func TestStopBarrierPreventsNewPromptBeforeNativeCancellation(t *testing.T) {
	m, _ := testManager(t)
	id := create(t, m)
	s := getSession(t, m, id)
	path := "/api/pi/sessions/" + id + "/commands"
	postNative(t, m, id, `{"op":"prompt","text":"hello"}`)
	postNative(t, m, id, `{"op":"stop"}`)
	s.onEvent(Event{"type": raw("agent_end"), "reason": raw("aborted")})
	if w := api(t, m, "POST", path, `{"op":"prompt","text":"too early"}`); w.Code != 409 {
		t.Fatalf("prompt raced native Stop barrier: %d", w.Code)
	}
	s.onEvent(Event{"type": raw("auth_canceled")})
	postNative(t, m, id, `{"op":"prompt","text":"after cancellation"}`)
}

func TestCreateCancellationStopsStartup(t *testing.T) {
	m := New(context.Background(), "/operator/library.so")
	defer m.Close()
	started := make(chan struct{})
	m.start = func(ctx context.Context, _ string, _ func(Event)) (engine, error) {
		close(started)
		<-ctx.Done()
		return nil, errUnavailable
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("POST", "/api/pi/sessions", nil).WithContext(ctx)
	mux := http.NewServeMux()
	m.Register(mux)
	done := make(chan struct{})
	go func() { defer close(done); mux.ServeHTTP(httptest.NewRecorder(), r) }()
	<-started
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("disconnected create kept running")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.sessions) != 0 {
		t.Fatal("disconnected create retained session")
	}
}
