package workspace

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

const MaxText = 2 * 1024 * 1024
const MaxUpload = 32 * 1024 * 1024

var (
	ErrPath     = errors.New("invalid workspace path")
	ErrConflict = errors.New("the file changed on disk")
	ErrText     = errors.New("the file is not editable UTF-8 text")
	ErrTooLarge = errors.New("file is too large")
)

type Files struct {
	root *os.Root
	mu   sync.Mutex
}

type Entry struct {
	Name     string    `json:"name"`
	Path     string    `json:"path"`
	Kind     string    `json:"kind"`
	Size     int64     `json:"size"`
	Modified time.Time `json:"modified"`
}

type Text struct {
	Content string `json:"content"`
	Version string `json:"version"`
}

func Open(dir string) (*Files, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	return &Files{root: root}, nil
}

func (f *Files) Close() error { return f.root.Close() }

func valid(name string) bool {
	return fs.ValidPath(name) && !strings.ContainsAny(name, "\x00\\")
}

func (f *Files) List(name string) ([]Entry, error) {
	if !valid(name) {
		return nil, ErrPath
	}
	dir, err := f.root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	list := make([]Entry, 0, len(entries))
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".osota-save-") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			return nil, err
		}
		kind := "other"
		switch {
		case info.IsDir():
			kind = "folder"
		case info.Mode().IsRegular():
			kind = "file"
		}
		list = append(list, Entry{Name: entry.Name(), Path: path.Join(name, entry.Name()), Kind: kind, Size: info.Size(), Modified: info.ModTime()})
	}
	sort.Slice(list, func(i, j int) bool {
		if (list[i].Kind == "folder") != (list[j].Kind == "folder") {
			return list[i].Kind == "folder"
		}
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})
	return list, nil
}

func openFile(root *os.Root, name string) (*os.File, fs.FileInfo, error) {
	file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	info, err := file.Stat()
	if err == nil && info.Mode().IsRegular() {
		return file, info, nil
	}
	file.Close()
	if err != nil {
		return nil, nil, err
	}
	return nil, nil, ErrText
}

func (f *Files) Download(name string) (*os.File, fs.FileInfo, error) {
	if name == "." || !valid(name) {
		return nil, nil, ErrPath
	}
	return openFile(f.root, name)
}

func readText(root *os.Root, name string) (Text, fs.FileMode, error) {
	file, info, err := openFile(root, name)
	if err != nil {
		return Text{}, 0, err
	}
	defer file.Close()
	if info.Size() > MaxText {
		return Text{}, 0, ErrTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(file, MaxText+1))
	if err != nil {
		return Text{}, 0, err
	}
	if len(data) > MaxText {
		return Text{}, 0, ErrTooLarge
	}
	if !utf8.Valid(data) || bytes.ContainsRune(data, 0) {
		return Text{}, 0, ErrText
	}
	return Text{Content: string(data), Version: version(data)}, info.Mode().Perm(), nil
}

func (f *Files) Read(name string) (Text, error) {
	if name == "." || !valid(name) {
		return Text{}, ErrPath
	}
	doc, _, err := readText(f.root, name)
	return doc, err
}

func (f *Files) Save(name string, doc Text) (Text, error) {
	if name == "." || !valid(name) {
		return Text{}, ErrPath
	}
	if len(doc.Content) > MaxText {
		return Text{}, ErrTooLarge
	}
	if !utf8.ValidString(doc.Content) || strings.ContainsRune(doc.Content, 0) {
		return Text{}, ErrText
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	dir, err := f.root.OpenRoot(path.Dir(name))
	if err != nil {
		return Text{}, err
	}
	defer dir.Close()
	base := path.Base(name)
	mode := fs.FileMode(0644)
	if doc.Version != "" {
		info, err := dir.Lstat(base)
		if err != nil || !info.Mode().IsRegular() {
			return Text{}, ErrConflict
		}
		mode = info.Mode().Perm()
	}
	temp, err := stage(dir, strings.NewReader(doc.Content), MaxText, mode)
	if err != nil {
		return Text{}, err
	}
	defer dir.Remove(temp)
	if doc.Version == "" {
		if err := dir.Link(temp, base); err != nil {
			if errors.Is(err, fs.ErrExist) {
				return Text{}, ErrConflict
			}
			return Text{}, err
		}
	} else {
		// shortcut: a shell process can write between the check and rename, use
		// coordinated writers or versioned storage if stronger guarantees are needed.
		current, _, err := readText(dir, base)
		if err != nil || current.Version != doc.Version {
			return Text{}, ErrConflict
		}
		if err := dir.Rename(temp, base); err != nil {
			return Text{}, err
		}
	}
	return Text{Content: doc.Content, Version: version([]byte(doc.Content))}, nil
}

func (f *Files) Upload(name string, content io.Reader) error {
	if name == "." || !valid(name) {
		return ErrPath
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	dir, err := f.root.OpenRoot(path.Dir(name))
	if err != nil {
		return err
	}
	defer dir.Close()
	temp, err := stage(dir, content, MaxUpload, 0644)
	if err != nil {
		return err
	}
	defer dir.Remove(temp)
	if err := dir.Link(temp, path.Base(name)); errors.Is(err, fs.ErrExist) {
		return ErrConflict
	} else {
		return err
	}
}

func (f *Files) Mkdir(name string) error {
	if name == "." || !valid(name) {
		return ErrPath
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	err := f.root.Mkdir(name, 0755)
	if errors.Is(err, fs.ErrExist) {
		return ErrConflict
	}
	return err
}

func (f *Files) Remove(name string) error {
	if name == "." || !valid(name) {
		return ErrPath
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.root.Remove(name)
}

func stage(dir *os.Root, input io.Reader, limit int64, mode fs.FileMode) (string, error) {
	name := ".osota-save-" + rand.Text()
	file, err := dir.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	count, err := io.Copy(file, io.LimitReader(input, limit+1))
	if err == nil && count > limit {
		err = ErrTooLarge
	}
	if err == nil {
		err = file.Chmod(mode)
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = dir.Remove(name)
		return "", err
	}
	return name, nil
}

func version(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
