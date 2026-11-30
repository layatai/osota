package terminal

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/creack/pty"
)

func TestPrepareHostLoginShell(t *testing.T) {
	dir, err := os.MkdirTemp("", "osota-login-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	shell := filepath.Join(dir, "fixture-shell")
	body := "#!/bin/sh\nprintf '%s\\n%s\\n' \"$1\" \"$(pwd -P)\" > login-proof\nexec /bin/bash --noprofile --norc\n"
	if err := os.WriteFile(shell, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "tmux.sock")
	tmux := func(ctx context.Context, args ...string) *exec.Cmd {
		return exec.CommandContext(ctx, "tmux", append([]string{"-S", socket, "-f", "/dev/null"}, args...)...)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	defer func() { _ = tmux(ctx, "kill-server").Run() }()
	if err := prepareSession(ctx, tmux, Config{Workspace: dir, LoginShell: shell}, &pty.Winsize{Rows: 24, Cols: 80}); err != nil {
		t.Fatal(err)
	}
	expected, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	for {
		raw, err := os.ReadFile(filepath.Join(dir, "login-proof"))
		if err == nil && strings.TrimSpace(string(raw)) == "-l\n"+expected {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatalf("host login did not start in its home with -l: %q, %v", raw, err)
		case <-time.After(25 * time.Millisecond):
		}
	}
}
