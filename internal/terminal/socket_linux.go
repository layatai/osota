//go:build linux

package terminal

import (
	"context"
	"fmt"
	"net"

	"golang.org/x/sys/unix"
)

func dialWorkspace(ctx context.Context, name string) (net.Conn, error) {
	// The shell can write the relay mount. Pin the socket inode without following
	// symlinks before connecting from the host's namespace.
	fd, err := unix.Open(name, unix.O_PATH|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)
	var stat unix.Stat_t
	if err := unix.Fstat(fd, &stat); err != nil {
		return nil, err
	}
	if stat.Mode&unix.S_IFMT != unix.S_IFSOCK {
		return nil, fmt.Errorf("workspace relay is not a Unix socket")
	}
	var dialer net.Dialer
	return dialer.DialContext(ctx, "unix", fmt.Sprintf("/proc/self/fd/%d", fd))
}
