package workspace

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
)

var (
	ErrNameInUse       = errors.New("an item with that name already exists")
	ErrIntoSelf        = errors.New("a folder cannot be placed inside itself")
	ErrCrossFilesystem = errors.New("moves require the source and destination to be on the same filesystem")
	ErrUnsupportedItem = errors.New("this item type cannot be copied or moved")

	// Transfer acquires two locations' locks. Serialize that acquisition.
	transferMu sync.Mutex
)

// Transfer copies an item through a hidden staging directory or moves it atomically.
func (f *Files) Transfer(ctx context.Context, from string, target *Files, to string, move bool) error {
	if from == "." || to == "." {
		return ErrPath
	}
	if err := f.checkPath(from); err != nil {
		return err
	}
	if err := target.checkPath(to); err != nil {
		return err
	}

	transferMu.Lock()
	defer transferMu.Unlock()
	f.mu.Lock()
	defer f.mu.Unlock()
	if target != f {
		target.mu.Lock()
		defer target.mu.Unlock()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	source, err := f.openDirectory(path.Dir(from), true)
	if err != nil {
		return err
	}
	defer source.Close()
	dest, err := target.openDirectory(path.Dir(to), true)
	if err != nil {
		return err
	}
	defer dest.Close()

	sourceName, destName := path.Base(from), path.Base(to)
	info, err := source.Lstat(sourceName)
	if err != nil {
		return err
	}
	if !info.IsDir() && !info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0 {
		return ErrUnsupportedItem
	}
	if info.IsDir() {
		for _, private := range f.privatePaths {
			relative, err := filepath.Rel(filepath.Join(f.root.Name(), from), private)
			if err == nil && filepath.IsLocal(relative) {
				return fs.ErrPermission
			}
		}
		if err := checkDirectoryTarget(info, dest); err != nil {
			return err
		}
	}
	if _, err := dest.Lstat(destName); err == nil {
		return ErrNameInUse
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}

	if move {
		return publish(source, sourceName, dest, destName)
	}
	stagingName := ".osota-save-" + rand.Text()
	if err := dest.Mkdir(stagingName, 0700); err != nil {
		return err
	}
	defer removeStaging(dest, stagingName)
	staging, err := dest.OpenRoot(stagingName)
	if err != nil {
		return err
	}
	defer staging.Close()
	if err := cloneItem(ctx, source, sourceName, info, staging, "item"); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return publish(staging, "item", dest, destName)
}

func checkDirectoryTarget(source fs.FileInfo, dest *os.Root) error {
	resolved, err := filepath.EvalSymlinks(dest.Name())
	if err != nil {
		return err
	}
	pinned, err := dest.Stat(".")
	if err != nil {
		return err
	}
	for current := resolved; ; current = filepath.Dir(current) {
		info, err := os.Stat(current)
		if err != nil {
			return err
		}
		if current == resolved && !os.SameFile(info, pinned) {
			return ErrConflict
		}
		if os.SameFile(source, info) {
			return ErrIntoSelf
		}
		if current == filepath.Dir(current) {
			return nil
		}
	}
}

func publish(source *os.Root, from string, target *os.Root, to string) error {
	sourceDir, err := source.Open(".")
	if err != nil {
		return err
	}
	defer sourceDir.Close()
	targetDir, err := target.Open(".")
	if err != nil {
		return err
	}
	defer targetDir.Close()

	switch err := renameExclusive(sourceDir, from, targetDir, to); {
	case errors.Is(err, fs.ErrExist), errors.Is(err, syscall.ENOTEMPTY):
		return ErrNameInUse
	case errors.Is(err, syscall.EXDEV):
		// shortcut: atomic move requires one filesystem, add verified copy-delete if needed.
		return ErrCrossFilesystem
	default:
		return err
	}
}

func cloneItem(ctx context.Context, source *os.Root, from string, info fs.FileInfo, target *os.Root, to string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	switch {
	case info.IsDir():
		dir, err := openCheckedDirectory(source, from, info)
		if err != nil {
			return err
		}
		defer dir.Close()
		entries, err := fs.ReadDir(dir.FS(), ".")
		if err != nil {
			return err
		}
		if err := target.Mkdir(to, 0700); err != nil {
			return err
		}
		newDir, err := target.OpenRoot(to)
		if err != nil {
			return err
		}
		defer newDir.Close()
		for _, entry := range entries {
			name := entry.Name()
			if strings.HasPrefix(name, ".osota-save-") {
				continue
			}
			child, err := entry.Info()
			if err != nil {
				return err
			}
			if err := cloneItem(ctx, dir, name, child, newDir, name); err != nil {
				return err
			}
		}
		after, err := dir.Stat(".")
		if err != nil {
			return err
		}
		if !after.ModTime().Equal(info.ModTime()) {
			return ErrConflict
		}
	case info.Mode().IsRegular():
		input, actual, err := openFile(source, from, true)
		if err != nil {
			return err
		}
		defer input.Close()
		if !os.SameFile(info, actual) {
			return ErrConflict
		}
		output, err := target.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		_, err = io.Copy(output, input)
		if err == nil {
			err = output.Sync()
		}
		if closeErr := output.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			return err
		}
		after, err := input.Stat()
		if err != nil {
			return err
		}
		if after.Size() != actual.Size() || !after.ModTime().Equal(actual.ModTime()) {
			return ErrConflict
		}
	case info.Mode()&os.ModeSymlink != 0:
		link, err := source.Readlink(from)
		if err != nil {
			return err
		}
		return target.Symlink(link, to)
	default:
		return ErrUnsupportedItem
	}
	if err := target.Chtimes(to, info.ModTime(), info.ModTime()); err != nil {
		return err
	}
	return target.Chmod(to, info.Mode().Perm())
}

func removeStaging(target *os.Root, name string) {
	if target.RemoveAll(name) == nil {
		return
	}
	// A copied read-only directory can prevent cleanup if publication failed.
	staging, err := target.OpenRoot(name)
	if err != nil {
		return
	}
	_ = fs.WalkDir(staging.FS(), ".", func(current string, entry fs.DirEntry, err error) error {
		if err == nil && entry.IsDir() {
			return staging.Chmod(current, 0700)
		}
		return nil
	})
	_ = staging.Close()
	_ = target.RemoveAll(name)
}
