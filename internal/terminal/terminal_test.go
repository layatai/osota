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

func TestTerminalTabGreeting(t *testing.T) {
	for _, test := range []struct {
		data []byte
		want string
	}{
		{[]byte{0, 80, 0, 24}, "osota"},
		{[]byte{0, 80, 0, 24, 2}, "osota-2"},
		{[]byte{0, 80, 0, 24, 8}, "osota-8"},
		{[]byte{0, 80, 0, 24, 1}, ""},
		{[]byte{0, 80, 0, 24, 9}, ""},
		{[]byte{0, 80, 0, 1, 2}, ""},
	} {
		got, size, err := decodeGreeting(test.data)
		if test.want == "" {
			if err == nil {
				t.Errorf("accepted invalid greeting %v", test.data)
			}
		} else if err != nil || got != test.want || size.Cols != 80 || size.Rows != 24 {
			t.Errorf("decodeGreeting(%v) = %s, %v, %v; want %s at 80×24", test.data, got, size, err, test.want)
		}
	}
}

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
	if err := prepareSession(ctx, tmux, Config{Workspace: dir, LoginShell: shell}, "osota", &pty.Winsize{Rows: 24, Cols: 80}); err != nil {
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
