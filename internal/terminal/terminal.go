// Package terminal bridges a browser stream to a persistent workspace shell.
package terminal

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/creack/pty"
)

const maxInput = 64 * 1024

// Bridge sends client frames to the workspace and streams PTY output back.
func Bridge(ctx context.Context, socket string, stream io.ReadWriter) (attached bool, err error) {
	conn, err := dialWorkspace(ctx, socket)
	if err != nil {
		return false, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	go func() {
		_, _ = io.Copy(conn, stream)
		_ = conn.Close()
	}()
	_, err = io.Copy(stream, conn)
	return true, err
}

type Config struct {
	Socket     string
	Workspace  string
	LoginShell string
	Tmux       string
}

func Serve(ctx context.Context, config Config) error {
	if config.LoginShell != "" && !filepath.IsAbs(config.LoginShell) {
		return errors.New("the login shell must be an absolute path")
	}
	if config.Tmux == "" {
		config.Tmux = "tmux"
	}
	if err := os.MkdirAll(filepath.Dir(config.Socket), 0700); err != nil {
		return err
	}
	listener, err := net.Listen("unix", config.Socket)
	if err != nil {
		return err
	}
	defer listener.Close()
	if err := os.Chmod(config.Socket, 0600); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { _ = listener.Close() })
	defer stop()

	multiplexer := filepath.Join(filepath.Dir(config.Socket), "tmux.sock")
	var sessionLock sync.Mutex
	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}

		go func() {
			defer conn.Close()
			if err := attach(ctx, conn, multiplexer, config, &sessionLock); err != nil && ctx.Err() == nil {
				slog.Debug("terminal attachment ended", "error", err)
			}
		}()
	}
}

func attach(ctx context.Context, conn net.Conn, socket string, config Config, sessionLock *sync.Mutex) error {
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	kind, data, err := readFrame(conn)
	if err != nil {
		return err
	}
	if kind != 2 {
		return errors.New("initial terminal resize required")
	}
	session, size, err := decodeGreeting(data)
	if err != nil {
		return err
	}
	_ = conn.SetReadDeadline(time.Time{})

	// tmux retains the screen and scrollback while browser PTYs come and go.
	tmux := func(ctx context.Context, args ...string) *exec.Cmd {
		command := exec.CommandContext(ctx, config.Tmux, append([]string{"-S", socket, "-f", "/dev/null"}, args...)...)
		if config.LoginShell != "" {
			command.Env = append(os.Environ(), "SHELL="+config.LoginShell)
		}
		return command
	}
	sessionLock.Lock()
	err = prepareSession(ctx, tmux, config, session, size)
	sessionLock.Unlock()
	if err != nil {
		return err
	}

	// tmux paints the current screen on attach. Prefix its retained history into
	// the scrollback so a fresh emulator can also read output from before attach.
	history, err := tmux(ctx, "capture-pane", "-p", "-e", "-t", "="+session+":", "-S", "-3000", "-E", "-1").Output()
	if err == nil && len(history) > 0 {
		if _, err := conn.Write([]byte("\033[0m" + crlf(string(history)))); err != nil {
			return err
		}
	}

	command := tmux(ctx, "attach-session", "-t", "="+session)
	command.Env = append(command.Environ(), "TERM=xterm-256color")
	ptmx, err := pty.StartWithSize(command, size)
	if err != nil {
		return err
	}
	defer func() {
		_ = ptmx.Close()
		_ = command.Process.Kill()
		_ = command.Wait()
	}()
	stopPTY := context.AfterFunc(ctx, func() { _ = ptmx.Close() })
	defer stopPTY()
	go func() {
		defer ptmx.Close()
		for {
			kind, data, err := readFrame(conn)
			if err != nil {
				return
			}
			switch kind {
			case 1:
				if _, err := ptmx.Write(data); err != nil {
					return
				}
			case 2:
				if size, err := decodeSize(data); err == nil {
					_ = pty.Setsize(ptmx, size)
				}
			default:
				return
			}
		}
	}()
	_, err = io.Copy(conn, ptmx)
	return err
}

func prepareSession(ctx context.Context, tmux func(context.Context, ...string) *exec.Cmd, config Config, session string, size *pty.Winsize) error {
	if tmux(ctx, "has-session", "-t", "="+session).Run() == nil {
		return nil
	}
	shell := []string{"/bin/bash"}
	if config.LoginShell != "" {
		shell = []string{config.LoginShell, "-l"}
	}
	args := []string{"new-session", "-d", "-s", session, "-c", config.Workspace, "-x", fmt.Sprint(size.Cols), "-y", fmt.Sprint(size.Rows), "--"}
	args = append(args, shell...)
	args = append(args,
		";", "set-option", "-g", "status", "off",
		";", "set-option", "-as", "terminal-overrides", ",xterm-256color:smcup@:rmcup@:E3@")
	output, err := tmux(ctx, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("start workspace shell: %w: %s", err, output)
	}
	return nil
}

func crlf(s string) string {
	out := make([]byte, 0, len(s))
	for i := range len(s) {
		if s[i] == '\n' {
			out = append(out, '\r')
		}
		out = append(out, s[i])
	}
	return string(out)
}

func readFrame(r io.Reader) (byte, []byte, error) {
	var header [5]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return 0, nil, err
	}
	length := binary.BigEndian.Uint32(header[1:])
	if length > maxInput {
		return 0, nil, errors.New("terminal frame is too large")
	}
	data := make([]byte, length)
	_, err := io.ReadFull(r, data)
	return header[0], data, err
}

func decodeGreeting(data []byte) (string, *pty.Winsize, error) {
	session := "osota"
	if len(data) == 5 {
		if slot := data[4]; slot >= 2 && slot <= 8 {
			session = fmt.Sprintf("osota-%d", slot)
		} else {
			return "", nil, errors.New("invalid terminal tab")
		}
		data = data[:4]
	}
	size, err := decodeSize(data)
	return session, size, err
}

func decodeSize(data []byte) (*pty.Winsize, error) {
	if len(data) != 4 {
		return nil, errors.New("invalid terminal size")
	}
	cols, rows := binary.BigEndian.Uint16(data), binary.BigEndian.Uint16(data[2:])
	if cols < 2 || rows < 2 || cols > 600 || rows > 300 {
		return nil, errors.New("terminal size is out of range")
	}
	return &pty.Winsize{Cols: cols, Rows: rows}, nil
}
