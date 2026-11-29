package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceFileVersions(t *testing.T) {
	dir := t.TempDir()
	files, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = files.Close() })

	if err := files.Mkdir("Projects"); err != nil {
		t.Fatal(err)
	}
	const path = "Projects/shared.txt"
	original, err := files.Save(path, Text{Content: "editor seed"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, path), []byte("shell edit"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := files.Save(path, Text{Content: "unsaved editor draft", Version: original.Version}); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale write returned %v", err)
	}
	if _, err := files.Save(path, Text{Content: "duplicate"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate returned %v", err)
	}
	if err := files.Upload(path, strings.NewReader("duplicate upload")); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate upload returned %v", err)
	}
	onDisk, err := files.Read(path)
	if err != nil || onDisk.Content != "shell edit" {
		t.Fatalf("read after conflict: %+v %v", onDisk, err)
	}
	if _, err := files.Save(path, Text{Content: "confirmed editor edit", Version: onDisk.Version}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, path))
	if err != nil || string(data) != "confirmed editor edit" {
		t.Fatalf("shell sees %q %v", data, err)
	}
}

func TestWorkspaceRootsAndNotes(t *testing.T) {
	dir := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "private"), []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	files, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	if _, err := files.Read("link/private"); err == nil {
		t.Fatal("read outside workspace succeeded")
	}
	if _, err := files.Save("../outside", Text{Content: "incorrect"}); !errors.Is(err, ErrPath) {
		t.Fatalf("outside save returned %v", err)
	}
	notes, err := OpenNotes(outside)
	if err != nil {
		t.Fatal(err)
	}
	note, err := notes.Save(Note{Title: "Day one", Body: "Workspace notes"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := notes.Save(Note{ID: note.ID, Title: "Stale edit"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale note returned %v", err)
	}
	notes.Close()
	notes, err = OpenNotes(outside)
	if err != nil {
		t.Fatal(err)
	}
	defer notes.Close()
	items, err := notes.List()
	if err != nil || len(items) != 1 || items[0] != note {
		t.Fatalf("notes after reopen: %+v %v", items, err)
	}
}
