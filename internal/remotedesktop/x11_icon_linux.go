package remotedesktop

import (
	"image"
	"image/color"
	"path/filepath"
	"strings"

	"github.com/jezek/xgb"
	x "github.com/jezek/xgb/xproto"
)

func (d *x11Desktop) windowIcon(win x.Window, class []byte) string {
	p, err := x.GetProperty(d.conn, false, win, d.atoms["_NET_WM_ICON"], x.AtomCardinal, 0, 32768).Reply()
	if err == nil && p.Format == 32 {
		if icon := x11Icon(p.Value); icon != "" {
			return icon
		}
	}
	for _, app := range d.apps {
		if app.IconPNG == "" {
			continue
		}
		for _, name := range strings.Split(string(class), "\x00") {
			if strings.EqualFold(name, filepath.Base(app.Exec[0])) {
				return app.IconPNG
			}
		}
	}
	return ""
}

// _NET_WM_ICON is a series of width, height, and straight-alpha ARGB32 pixels.
func x11Icon(data []byte) string {
	var best []byte
	var width, height int
	bestScore := 2 * maxIconDim
	for len(data) >= 8 {
		w, h := uint64(xgb.Get32(data)), uint64(xgb.Get32(data[4:]))
		data = data[8:]
		if w == 0 || h == 0 || w*h > uint64(len(data)/4) {
			break
		}
		size := int(w*h) * 4
		if w <= maxIconDim && h <= maxIconDim {
			score := max(int(w)-iconSize, iconSize-int(w)) + max(int(h)-iconSize, iconSize-int(h))
			if score < bestScore {
				width, height, best, bestScore = int(w), int(h), data[:size], score
			}
		}
		data = data[size:]
	}
	if best == nil {
		return ""
	}
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for i := range width * height {
		argb := xgb.Get32(best[i*4:])
		img.SetNRGBA(i%width, i/width, color.NRGBA{R: byte(argb >> 16), G: byte(argb >> 8), B: byte(argb), A: byte(argb >> 24)})
	}
	return encodeAppIcon(img)
}
