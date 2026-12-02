// Package pinative adapts an operator-installed Pi Native ABI 1 library. The
// native runtime owns the agent. Osota owns lifecycle, HTTP policy and tools.
package pinative

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"
)

//go:embed bridge.py
var bridgeScript string

// Internal envelope/HTML-escape expansion is independent of the HTTP body cap.
const maxBridgeCommandBytes = 512 * 1024

var errUnavailable = errors.New("Native runtime unavailable; configure OSOTA_PI_NATIVE_LIBRARY and Python 3 on the server")

type Event map[string]json.RawMessage

type Command struct {
	Op          string          `json:"op"`
	Text        string          `json:"text,omitempty"`
	Model       string          `json:"model,omitempty"`
	Effort      string          `json:"effort,omitempty"`
	RequestID   uint64          `json:"request_id,omitempty"`
	ID          string          `json:"id,omitempty"`
	Allow       *bool           `json:"allow,omitempty"`
	Provider    string          `json:"provider,omitempty"`
	AccessToken string          `json:"access_token,omitempty"`
	AccountID   string          `json:"account_id,omitempty"`
	Result      json.RawMessage `json:"result,omitempty"`
	Tools       json.RawMessage `json:"tools,omitempty"`
}

type engine interface {
	Send(context.Context, Command) error
	Close()
}
type starter func(context.Context, string, func(Event)) (engine, error)

type bridge struct {
	ctx     context.Context
	cancel  context.CancelFunc
	cmd     *exec.Cmd
	input   io.WriteCloser
	writeMu sync.Mutex
	mu      sync.Mutex
	next    uint64
	pending map[uint64]chan bool
	ready   chan struct{}
	done    chan struct{}
	event   func(Event)
}

func startBridge(parent context.Context, library string, event func(Event)) (engine, error) {
	if !filepath.IsAbs(library) {
		return nil, errUnavailable
	}
	info, err := os.Stat(library)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errUnavailable
	}
	ctx, cancel := context.WithCancel(parent)
	b := &bridge{ctx: ctx, cancel: cancel, pending: map[uint64]chan bool{}, ready: make(chan struct{}), done: make(chan struct{}), event: event}
	// Python's standard-library ctypes keeps Osota's CGO_ENABLED=0 releases. -I
	// ignores user packages/PYTHONPATH; no shell, JS engine, HTTP helper or secrets
	// in argv/environment. The selected native library is trusted server code.
	b.cmd = exec.CommandContext(ctx, "python3", "-I", "-u", "-c", bridgeScript, library)
	b.cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "LANG=C.UTF-8"}
	b.cmd.Stderr = io.Discard
	b.cmd.WaitDelay = time.Second
	input, err := b.cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, errUnavailable
	}
	b.input = input
	output, err := b.cmd.StdoutPipe()
	if err != nil {
		cancel()
		_ = input.Close()
		return nil, errUnavailable
	}
	if err = b.cmd.Start(); err != nil {
		cancel()
		_ = input.Close()
		_ = output.Close()
		return nil, errUnavailable
	}
	go b.read(output)
	select {
	case <-b.ready:
		return b, nil
	case <-b.done:
		return nil, errUnavailable
	case <-time.After(5 * time.Second):
		b.Close()
		return nil, errUnavailable
	case <-parent.Done():
		b.Close()
		return nil, errUnavailable
	}
}

func (b *bridge) read(output io.ReadCloser) {
	defer close(b.done)
	defer b.cancel()
	scanner := bufio.NewScanner(output)
	scanner.Buffer(make([]byte, 64*1024), 32*1024*1024)
	ready := false
	for scanner.Scan() {
		var frame struct {
			Ready    int    `json:"ready"`
			Ack      uint64 `json:"ack"`
			Accepted bool   `json:"accepted"`
			Event    Event  `json:"event"`
			Fatal    string `json:"fatal"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &frame); err != nil || frame.Fatal != "" {
			break
		}
		if !ready {
			if frame.Ready != 1 {
				break
			}
			ready = true
			close(b.ready)
			continue
		}
		if frame.Ack != 0 {
			b.mu.Lock()
			ch := b.pending[frame.Ack]
			delete(b.pending, frame.Ack)
			b.mu.Unlock()
			if ch != nil {
				ch <- frame.Accepted
			}
		} else if frame.Event != nil {
			b.event(frame.Event)
		} else {
			break
		}
	}
	b.cancel() // Kill on EOF/protocol failure before Wait; always reap the child.
	_ = b.input.Close()
	_ = output.Close()
	_ = b.cmd.Wait()
	b.event(Event{"type": marshal("session_error"), "code": marshal("Native runtime closed; start a new session")})
}

func (b *bridge) Send(ctx context.Context, c Command) error {
	b.mu.Lock()
	b.next++
	id := b.next
	ch := make(chan bool, 1)
	b.pending[id] = ch
	b.mu.Unlock()
	defer func() { b.mu.Lock(); delete(b.pending, id); b.mu.Unlock() }()
	frame, err := json.Marshal(struct {
		ID      uint64  `json:"id"`
		Command Command `json:"command"`
	}{id, c})
	if err != nil || len(frame) > maxBridgeCommandBytes {
		return errors.New("Command too large")
	}
	// A wedged pipe must not pin Stop, shutdown or an HTTP request indefinitely.
	timer := time.AfterFunc(3*time.Second, b.cancel)
	defer timer.Stop()
	b.writeMu.Lock()
	_, err = b.input.Write(append(frame, '\n'))
	b.writeMu.Unlock()
	if err != nil {
		return errUnavailable
	}
	select {
	case accepted := <-ch:
		if !accepted {
			return errors.New("Native command queue full")
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-b.ctx.Done():
		return errUnavailable
	}
}
func (b *bridge) Close()            { b.cancel(); _ = b.input.Close(); <-b.done }
func marshal(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
func text(e Event, k string) string { var v string; _ = json.Unmarshal(e[k], &v); return v }
