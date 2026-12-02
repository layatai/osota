package pinative

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestBridgeRejectsWrongABISafely(t *testing.T) {
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("Python 3 unavailable")
	}
	prefix := `import ctypes
class WrongABI:
    def __call__(self): return 2
class WrongLibrary:
    pi_abi_version = WrongABI()
ctypes.CDLL = lambda _: WrongLibrary()
`
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, "python3", "-I", "-c", prefix+bridgeScript, "/private/do-not-expose.so").CombinedOutput()
	if err == nil || strings.Contains(string(output), "private") || string(output) != "{\"fatal\":\"Native runtime unavailable\"}\n" {
		t.Fatalf("ABI failure: %v %q", err, output)
	}
}

func nativeManager(t *testing.T) *Manager {
	t.Helper()
	path := os.Getenv("OSOTA_PI_NATIVE_TEST_LIBRARY")
	if path == "" {
		t.Skip("set OSOTA_PI_NATIVE_TEST_LIBRARY to an ABI 1 library for real native execution")
	}
	m := New(context.Background(), path)
	t.Cleanup(m.Close)
	return m
}
func awaitNative(t *testing.T, m *Manager, id string, cursor *uint64, match func(Event) bool) []Event {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	var seen []Event
	for time.Now().Before(deadline) {
		w := api(t, m, "GET", "/api/pi/sessions/"+id+"/events?after="+jsonNumber(*cursor), "")
		if w.Code != 200 {
			t.Fatalf("poll %d: %s", w.Code, w.Body)
		}
		var v struct {
			Events []queued `json:"events"`
			Cursor uint64   `json:"cursor"`
			Closed bool     `json:"closed"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		*cursor = v.Cursor
		found := false
		for _, item := range v.Events {
			seen = append(seen, item.Event)
			if match(item.Event) {
				found = true
			}
		}
		if found {
			return seen
		}
		if v.Closed {
			t.Fatalf("native session closed: %s", w.Body)
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("native event deadline; saw %s", marshal(seen))
	return nil
}
func postNative(t *testing.T, m *Manager, id, body string) {
	t.Helper()
	w := api(t, m, "POST", "/api/pi/sessions/"+id+"/commands", body)
	if w.Code != 202 {
		t.Fatalf("command %d: %s", w.Code, w.Body)
	}
}
func TestNativeUnicodeModelsAndIsolation(t *testing.T) {
	m := nativeManager(t)
	id := create(t, m)
	var cursor uint64
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "state" })
	postNative(t, m, id, `{"op":"select","model":"mock-reasoner","effort":"high"}`)
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "state" && text(e, "effort") == "high" })
	postNative(t, m, id, `{"op":"prompt","text":"世界 🦀 café <script>"}`)
	events := awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "agent_end" })
	var answer string
	for _, e := range events {
		if text(e, "type") == "text_delta" {
			answer += text(e, "delta")
		}
	}
	if answer != "Native Pi 🦀: 世界 🦀 café <script>" {
		t.Fatalf("native answer %q", answer)
	}
	other := create(t, m)
	w := api(t, m, "GET", "/api/pi/sessions/"+other+"/events", "")
	if strings.Contains(w.Body.String(), "café") {
		t.Fatal("conversation crossed session boundary")
	}
}
func TestNativeAllowDenyAndStopRecovery(t *testing.T) {
	m := nativeManager(t)
	id := create(t, m)
	var cursor uint64
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "state" })
	for _, allow := range []bool{true, false} {
		postNative(t, m, id, `{"op":"prompt","text":"/echo approve 世界 🦀"}`)
		var approval Event
		awaitNative(t, m, id, &cursor, func(e Event) bool {
			if text(e, "type") == "approval" {
				approval = e
				return true
			}
			return false
		})
		var request uint64
		_ = json.Unmarshal(approval["request_id"], &request)
		postNative(t, m, id, string(marshal(map[string]any{"op": "approve", "request_id": request, "id": text(approval, "id"), "allow": allow})))
		events := awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "agent_end" })
		var output string
		for _, e := range events {
			if text(e, "type") == "text_delta" {
				output += text(e, "delta")
			}
		}
		if allow && !strings.Contains(output, `"status":"ok"`) {
			t.Fatalf("approved echo: %s", output)
		}
		if !allow && !strings.Contains(output, "User declined") {
			t.Fatalf("denied echo: %s", output)
		}
	}
	postNative(t, m, id, `{"op":"prompt","text":"/echo cancel this"}`)
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "approval" })
	postNative(t, m, id, `{"op":"stop"}`)
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "auth_canceled" })
	postNative(t, m, id, `{"op":"prompt","text":"after stop"}`)
	events := awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "agent_end" })
	var output string
	for _, e := range events {
		if text(e, "type") == "text_delta" {
			output += text(e, "delta")
		}
	}
	if output != "Native Pi 🦀: after stop" {
		t.Fatalf("stop recovery: %q", output)
	}
}
func TestNativeStreamingStopAndConcurrentClose(t *testing.T) {
	m := nativeManager(t)
	id := create(t, m)
	var cursor uint64
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "state" })
	// Browser JSON.stringify does not HTML-escape these characters. The Go
	// pipe encoder does; its bounded frame must allow that expansion.
	postNative(t, m, id, `{"op":"prompt","text":"`+strings.Repeat("<>&", 10000)+`"}`)
	awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "text_delta" })
	postNative(t, m, id, `{"op":"stop"}`)
	events := awaitNative(t, m, id, &cursor, func(e Event) bool { return text(e, "type") == "auth_canceled" })
	aborted := false
	for _, e := range events {
		if text(e, "type") == "agent_end" && text(e, "reason") == "aborted" {
			aborted = true
		}
	}
	if !aborted {
		t.Fatalf("no aborted native turn: %s", marshal(events))
	}
	s := getSession(t, m, id)
	done := make(chan struct{}, 2)
	go func() { s.close(); done <- struct{}{} }()
	go func() { s.close(); done <- struct{}{} }()
	for i := 0; i < 2; i++ {
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("native close did not reap child")
		}
	}
}
