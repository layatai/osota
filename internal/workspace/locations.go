package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"
)

const Workspace = "Workspace"

// Locations holds the workspace and the additional folders selected by the host owner.
type Locations map[string]*Files

func OpenLocations(workspaceDir, config string, privatePaths ...string) (_ Locations, err error) {
	home, err := Open(workspaceDir)
	if err != nil {
		return nil, err
	}
	locations := Locations{Workspace: home}
	defer func() {
		if err != nil {
			locations.Close()
		}
	}()
	data, err := os.ReadFile(config)
	if errors.Is(err, fs.ErrNotExist) {
		return locations, nil
	}
	if err != nil {
		return nil, err
	}
	var folders map[string]string
	if err := json.Unmarshal(data, &folders); err != nil {
		return nil, err
	}

	blocked := make([]string, 0, len(privatePaths)*2)
	for _, name := range privatePaths {
		absolute, err := filepath.Abs(name)
		if err != nil {
			return nil, err
		}
		blocked = append(blocked, absolute)
		if real, err := filepath.EvalSymlinks(absolute); err == nil && real != absolute {
			blocked = append(blocked, real)
		}
	}
	for label, name := range folders {
		if label == "" || label == Workspace || label != strings.TrimSpace(label) ||
			len(label) > 80 || strings.ContainsFunc(label, unicode.IsControl) {
			return nil, fmt.Errorf("invalid folder label %q", label)
		}
		if !filepath.IsAbs(name) {
			return nil, fmt.Errorf("folder %q requires an absolute path", label)
		}
		canonical, err := filepath.EvalSymlinks(name)
		if err != nil {
			return nil, fmt.Errorf("folder %q: %w", label, err)
		}
		files, err := Open(canonical)
		if err != nil {
			return nil, fmt.Errorf("folder %q: %w", label, err)
		}
		locations[label] = files
		files.privatePaths = blocked
		files.hostFolder = true
		if err := files.checkPath("."); err != nil {
			return nil, fmt.Errorf("folder %q: %w", label, err)
		}
	}
	return locations, nil
}

func (locations Locations) Close() {
	for _, files := range locations {
		_ = files.Close()
	}
}

func (locations Locations) Names() []string {
	names := make([]string, 0, len(locations))
	for name := range locations {
		if name != Workspace {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	return append([]string{Workspace}, names...)
}

func (f *Files) checkPath(name string) error {
	if !valid(name) {
		return ErrPath
	}
	if f.hostFolder {
		absolute := filepath.Join(f.root.Name(), name)
		for _, private := range f.privatePaths {
			relative, err := filepath.Rel(private, absolute)
			if err == nil && filepath.IsLocal(relative) {
				return fs.ErrPermission
			}
		}
	}
	return nil
}

// directory pins the actual parent for host operations. Checking the opened inode
// prevents a symbolic link substituted during the walk from redirecting access.
func (f *Files) directory(name string) (*os.Root, error) {
	if err := f.checkPath(name); err != nil {
		return nil, err
	}
	if !f.hostFolder || name == "." {
		return f.root.OpenRoot(name)
	}

	dir, err := f.root.OpenRoot(".")
	if err != nil {
		return nil, err
	}
	for _, component := range strings.Split(name, "/") {
		info, err := dir.Lstat(component)
		if err != nil {
			_ = dir.Close()
			return nil, err
		}
		if !info.IsDir() {
			_ = dir.Close()
			return nil, fs.ErrPermission
		}
		next, err := dir.OpenRoot(component)
		_ = dir.Close()
		if err != nil {
			return nil, err
		}
		opened, err := next.Stat(".")
		if err != nil || !os.SameFile(info, opened) {
			_ = next.Close()
			return nil, fs.ErrPermission
		}
		dir = next
	}
	return dir, nil
}
