package remotedesktop

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type X11Config struct {
	Socket, AppsFile, Workspace string
}

type linuxApp struct {
	App
	Exec []string `json:"exec"`
}

var appID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

func loadLinuxApps(path string) ([]linuxApp, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 64<<10+1))
	if err != nil {
		return nil, err
	}
	if len(data) > 64<<10 {
		return nil, errors.New("Linux Apps config is too large")
	}
	var apps []linuxApp
	if err := json.Unmarshal(data, &apps); err != nil {
		return nil, err
	}
	if len(apps) == 0 || len(apps) > 32 {
		return nil, errors.New("configure between 1 and 32 Linux apps")
	}
	seen := make(map[string]bool)
	for _, app := range apps {
		if !appID.MatchString(app.ID) || seen[app.ID] || strings.TrimSpace(app.Label) == "" || len(app.Label) > 100 ||
			len(app.Exec) == 0 || !filepath.IsAbs(app.Exec[0]) {
			return nil, fmt.Errorf("invalid or duplicate Linux app %q (absolute executable required)", app.ID)
		}
		for _, arg := range app.Exec {
			if strings.ContainsRune(arg, 0) {
				return nil, fmt.Errorf("invalid argument for Linux app %q", app.ID)
			}
		}
		seen[app.ID] = true
	}
	return apps, nil
}
