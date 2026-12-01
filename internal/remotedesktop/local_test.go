package remotedesktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLocalBackend(t *testing.T) {
	// macOS Unix socket names are limited to 103 bytes.
	short, err := os.MkdirTemp("/tmp", "osota-agent-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(short)
	socket := filepath.Join(short, "agent.sock")
	ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
	service := make(chan error, 1)
	go func() { service <- ServeLocal(ctx, socket, NewDemo()) }()
	defer func() {
		stop()
		if err := <-service; err != nil {
			t.Error(err)
		}
	}()
	backend := LocalBackend(socket)
	var snapshot Snapshot
	var events <-chan Event
	for {
		snapshot, events, err = backend.Attach(ctx)
		if err == nil {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(err)
		case <-time.After(10 * time.Millisecond):
		}
	}
	if snapshot.Mode != "shared" || len(snapshot.Windows) != 3 {
		t.Fatalf("snapshot: %+v", snapshot)
	}
	if _, _, err := backend.Attach(ctx); !errors.Is(err, ErrDenied) {
		t.Fatalf("duplicate lease was not denied: %v", err)
	}
	if _, err := backend.Watch(ctx, "old", "one"); !errors.Is(err, ErrStale) {
		t.Fatalf("stale watch: %v", err)
	}
	frames, err := backend.Watch(ctx, snapshot.Generation, "one")
	if err != nil {
		t.Fatal(err)
	}
	select {
	case frame := <-frames:
		if frame.Width != 320 || frame.Height != 180 || len(frame.PNG) == 0 {
			t.Fatalf("invalid binary frame: %+v", frame)
		}
	case <-ctx.Done():
		t.Fatal("no initial frame")
	}
	if err := backend.Command(ctx, snapshot.Generation, Command{Kind: "focus", Window: "one"}); err != nil {
		t.Fatal(err)
	}
	if err := backend.Command(ctx, snapshot.Generation, Command{Kind: "key", Window: "one", Phase: "down", Code: "KeyD"}); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-events:
		if event.Remove != "dialog" {
			t.Fatalf("unexpected event: %+v", event)
		}
	case <-ctx.Done():
		t.Fatal("no native change event")
	}
}

func TestLinuxAppsAllowlist(t *testing.T) {
	file := filepath.Join(t.TempDir(), "apps.json")
	for _, tc := range []struct {
		name, json string
		valid      bool
	}{
		{"absolute executable with argv", `[{"id":"editor","label":"Editor","exec":["/usr/bin/editor","--new"]}]`, true},
		{"relative path", `[{"id":"editor","label":"Editor","exec":["editor"]}]`, false},
		{"duplicate IDs", `[{"id":"editor","label":"Editor","exec":["/usr/bin/editor"]},{"id":"editor","label":"Other","exec":["/bin/other"]}]`, false},
		{"missing executable", `[{"id":"editor","label":"Editor"}]`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(file, []byte(tc.json), 0600); err != nil {
				t.Fatal(err)
			}
			apps, err := loadLinuxApps(file)
			if (err == nil) != tc.valid || (tc.valid && len(apps) != 1) {
				t.Fatalf("apps=%v err=%v", apps, err)
			}
		})
	}
}
