package remotedesktop

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/png"
	"io"
	"os"
	"path/filepath"
)

// Keep 32 catalog entries and eight window icons within the browser's 256 KiB snapshot limit.
const maxIconPNG = 4 << 10
const maxIconDim = 128
const iconSize = 48

func loadAppIcon(path string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", errors.New("use an absolute PNG path")
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() > 64<<10 {
		return "", errors.New("use a regular PNG file no larger than 64 KiB")
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil {
		return "", err
	}
	format, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || format.Width > maxIconDim || format.Height > maxIconDim {
		return "", errors.New("use a PNG no larger than 128×128 pixels")
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	if icon := encodeAppIcon(img); icon != "" {
		return icon, nil
	}
	return "", errors.New("could not encode the icon")
}

func encodeAppIcon(src image.Image) string {
	bounds := src.Bounds()
	if bounds.Empty() {
		return ""
	}
	for _, limit := range []int{iconSize, 32, 24} {
		scale := min(1, float64(limit)/float64(max(bounds.Dx(), bounds.Dy())))
		w, h := max(1, int(float64(bounds.Dx())*scale)), max(1, int(float64(bounds.Dy())*scale))
		img := image.NewNRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				img.Set(x, y, src.At(bounds.Min.X+x*bounds.Dx()/w, bounds.Min.Y+y*bounds.Dy()/h))
			}
		}
		var out bytes.Buffer
		if err := png.Encode(&out, img); err == nil && out.Len() <= maxIconPNG {
			return base64.StdEncoding.EncodeToString(out.Bytes())
		}
	}
	return ""
}
