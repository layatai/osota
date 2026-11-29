package workspace

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

const maxNotes = 8 * 1024 * 1024

type Note struct {
	ID      string    `json:"id"`
	Title   string    `json:"title"`
	Body    string    `json:"body"`
	Updated time.Time `json:"updated"`
	Version string    `json:"version"`
}

type Notes struct {
	dir *os.Root
	mu  sync.Mutex
}

func OpenNotes(dir string) (*Notes, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	return &Notes{dir: root}, nil
}

func (n *Notes) Close() error { return n.dir.Close() }

func (n *Notes) list() ([]Note, error) {
	data, err := n.dir.ReadFile("notes.json")
	items := []Note{}
	if errors.Is(err, fs.ErrNotExist) {
		return items, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &items); err != nil {
		return nil, err
	}
	return items, nil
}

func (n *Notes) List() ([]Note, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.list()
}

func (n *Notes) Save(note Note) (Note, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	items, err := n.list()
	if err != nil {
		return Note{}, err
	}
	index := slices.IndexFunc(items, func(item Note) bool { return item.ID == note.ID })
	if note.ID == "" {
		note.ID = rand.Text()
	} else if index < 0 || items[index].Version != note.Version {
		return Note{}, ErrConflict
	}
	note.Title = strings.TrimSpace(note.Title)
	if note.Title == "" {
		note.Title = "Untitled note"
	}
	if len(note.Title) > 500 || len(note.Body) > MaxText {
		return Note{}, ErrTooLarge
	}
	note.Updated = time.Now().UTC()
	note.Version = rand.Text()
	if index >= 0 {
		items = slices.Delete(items, index, index+1)
	}
	items = append([]Note{note}, items...)
	return note, n.write(items)
}

func (n *Notes) Remove(id, version string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	items, err := n.list()
	if err != nil {
		return err
	}
	index := slices.IndexFunc(items, func(item Note) bool { return item.ID == id })
	if index < 0 || items[index].Version != version {
		return ErrConflict
	}
	return n.write(slices.Delete(items, index, index+1))
}

func (n *Notes) write(items []Note) error {
	data, err := json.Marshal(items)
	if err != nil {
		return err
	}
	temp, err := stage(n.dir, bytes.NewReader(data), maxNotes, 0600)
	if err != nil {
		return err
	}
	defer n.dir.Remove(temp)
	return n.dir.Rename(temp, "notes.json")
}
