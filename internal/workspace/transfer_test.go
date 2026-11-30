package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestTransferFoldersAndFiles(t *testing.T) {
	ctx := context.Background()
	sourceDir, targetDir := t.TempDir(), t.TempDir()
	mkdir := func(root, name string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(root, name), 0750); err != nil {
			t.Fatal(err)
		}
	}
	write := func(root, name, value string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte(value), 0640); err != nil {
			t.Fatal(err)
		}
	}
	read := func(root, name, want string) {
		t.Helper()
		if body, err := os.ReadFile(filepath.Join(root, name)); err != nil || string(body) != want {
			t.Fatalf("%s: got %q, err=%v", name, body, err)
		}
	}

	mkdir(sourceDir, "project/subfolder")
	mkdir(sourceDir, ".private/state")
	write(sourceDir, "project/report.txt", "Original report")
	write(sourceDir, ".private/state/key", "Private")
	write(targetDir, "occupied.txt", "Keep this")
	if err := os.Symlink("report.txt", filepath.Join(sourceDir, "project", "report-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("project", filepath.Join(sourceDir, "project-alias")); err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(sourceDir, ".private", "state", "locations.json")
	configData, err := json.Marshal(map[string]string{"Home": sourceDir})
	if err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(sourceDir, ".private/state"), "locations.json", string(configData))
	locations, err := OpenLocations(targetDir, config, filepath.Dir(config))
	if err != nil {
		t.Fatal(err)
	}
	defer locations.Close()
	home, workspace := locations["Home"], locations[Workspace]

	if err := home.Transfer(ctx, "project", workspace, "project-copy", false); err != nil {
		t.Fatal(err)
	}
	read(sourceDir, "project/report.txt", "Original report")
	read(targetDir, "project-copy/report.txt", "Original report")
	if info, err := os.Stat(filepath.Join(targetDir, "project-copy/subfolder")); err != nil || !info.IsDir() || info.Mode().Perm() != 0750 {
		t.Fatalf("copied empty folder: %v %v", info, err)
	}
	if link, err := os.Readlink(filepath.Join(targetDir, "project-copy", "report-link")); err != nil || link != "report.txt" {
		t.Fatalf("copied link: %q %v", link, err)
	}

	if err := home.Transfer(ctx, "project/report.txt", workspace, "occupied.txt", true); !errors.Is(err, ErrNameInUse) {
		t.Fatalf("collision: %v", err)
	}
	read(targetDir, "occupied.txt", "Keep this")
	read(sourceDir, "project/report.txt", "Original report")

	if err := home.Transfer(ctx, "project/report.txt", home, "project/renamed.txt", true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(sourceDir, "project", "report.txt")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("old file path: %v", err)
	}
	if err := home.Transfer(ctx, "project", workspace, "moved-project", true); err != nil {
		t.Fatal(err)
	}
	read(targetDir, "moved-project/renamed.txt", "Original report")
	if _, err := os.Stat(filepath.Join(sourceDir, "project")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("old folder path: %v", err)
	}

	for _, move := range []bool{false, true} {
		if err := workspace.Transfer(ctx, "moved-project", workspace, "moved-project/subfolder/child", move); !errors.Is(err, ErrIntoSelf) {
			t.Fatalf("descendant transfer: %v", err)
		}
		if err := home.Transfer(ctx, ".private", workspace, "private-copy", move); !errors.Is(err, fs.ErrPermission) {
			t.Fatalf("protected ancestor transfer: %v", err)
		}
	}
	if err := home.Transfer(ctx, ".private/state/key", workspace, "key", false); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("private file: %v", err)
	}
	if err := workspace.Transfer(ctx, "occupied.txt", home, "project-alias/new.txt", false); !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("symbolic link destination: %v", err)
	}
}

func TestFailedCopyLeavesNoPartialItem(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "source"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "source", "a.txt"), []byte("first item"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(filepath.Join(dir, "source", "z-pipe"), 0600); err != nil {
		t.Fatal(err)
	}
	files, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer files.Close()
	if err := files.Transfer(context.Background(), "source", files, "copy", false); !errors.Is(err, ErrUnsupportedItem) {
		t.Fatalf("special file copy: %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != "source" {
		t.Fatalf("partial copy or staging left behind: %v %v", entries, err)
	}
}
