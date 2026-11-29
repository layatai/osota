//go:build !linux

package terminal

import (
	"context"
	"fmt"
	"net"
	"os"
)

func dialWorkspace(ctx context.Context, name string) (net.Conn, error) {
	info, err := os.Lstat(name)
	if err != nil {
		return nil, err
	}
	if info.Mode()&os.ModeSocket == 0 {
		return nil, fmt.Errorf("workspace relay is not a Unix socket")
	}
	var dialer net.Dialer
	return dialer.DialContext(ctx, "unix", name)
}
