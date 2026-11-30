package workspace

import (
	"os"

	"golang.org/x/sys/unix"
)

func renameExclusive(source *os.File, from string, target *os.File, to string) error {
	return unix.Renameat2(int(source.Fd()), from, int(target.Fd()), to, unix.RENAME_NOREPLACE)
}
