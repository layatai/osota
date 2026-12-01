package remotedesktop

import (
	"bytes"
	"encoding/base64"
	"image/color"
	"image/png"
	"testing"

	"github.com/jezek/xgb"
)

func TestX11IconPixelOrderAndBounds(t *testing.T) {
	data := make([]byte, 16)
	for i, item := range []uint32{2, 1, 0x80c86432, 0xff010203} {
		xgb.Put32(data[i*4:], item)
	}
	if x11Icon(data[:15]) != "" {
		t.Fatal("truncated X11 icon accepted")
	}
	blob, err := base64.StdEncoding.DecodeString(x11Icon(data))
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(blob))
	if err != nil {
		t.Fatal(err)
	}
	if got := color.NRGBAModel.Convert(img.At(0, 0)); got != (color.NRGBA{R: 200, G: 100, B: 50, A: 128}) {
		t.Fatalf("straight-alpha ARGB pixel decoded as %v", got)
	}
	xgb.Put32(data, ^uint32(0))
	if x11Icon(data) != "" {
		t.Fatal("oversized X11 icon accepted")
	}
}
