package terminal

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"testing"
)

func TestDialWorkspaceAcceptsSocketAndRejectsAlias(t *testing.T) {
	dir, err := os.MkdirTemp("", "osota-socket-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "relay.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	conn, err := dialWorkspace(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()

	alias := filepath.Join(dir, "alias.sock")
	if err := os.Symlink(path, alias); err != nil {
		t.Fatal(err)
	}
	if conn, err := dialWorkspace(context.Background(), alias); err == nil {
		conn.Close()
		t.Fatal("socket alias was followed")
	}
}
