package remotedesktop

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestConfiguredAppIcon(t *testing.T) {
	dir := t.TempDir()
	icon := filepath.Join(dir, "editor.png")
	appConfig := filepath.Join(dir, "apps.json")
	img := image.NewNRGBA(image.Rect(0, 0, 96, 48))
	img.SetNRGBA(48, 24, color.NRGBA{R: 200, G: 90, B: 40, A: 127})
	var pngFile bytes.Buffer
	if err := png.Encode(&pngFile, img); err != nil {
		t.Fatal(err)
	}
	// Do not forward arbitrary trailing file contents.
	if err := os.WriteFile(icon, append(pngFile.Bytes(), []byte("trailing data")...), 0600); err != nil {
		t.Fatal(err)
	}
	config, err := json.Marshal([]map[string]any{{"id": "editor", "label": "Editor", "exec": []string{"/bin/editor"}, "icon": icon}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(appConfig, config, 0600); err != nil {
		t.Fatal(err)
	}
	apps, err := loadLinuxApps(appConfig)
	if err != nil {
		t.Fatal(err)
	}
	blob, err := base64.StdEncoding.DecodeString(apps[0].IconPNG)
	if err != nil || len(blob) > maxIconPNG || bytes.Contains(blob, []byte("trailing data")) {
		t.Fatal("invalid icon encoding")
	}
	dim, err := png.DecodeConfig(bytes.NewReader(blob))
	if err != nil || dim.Width != 48 || dim.Height != 24 {
		t.Fatalf("icon size = %+v, %v", dim, err)
	}
	if err := os.WriteFile(icon, []byte("<svg/>"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadLinuxApps(appConfig); err == nil {
		t.Fatal("non-PNG icon accepted")
	}
}
