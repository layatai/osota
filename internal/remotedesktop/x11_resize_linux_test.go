package remotedesktop

import (
	"bytes"
	"image/png"
	"math/rand"
	"slices"
	"testing"

	x "github.com/jezek/xgb/xproto"
)

func TestX11ResizeKeepsPixelsReachable(t *testing.T) {
	geometry := &x.GetGeometryReply{X: 57, Y: 50, BorderWidth: 1}
	if got := x11ResizeValues(geometry, 800, 600); !slices.Equal(got, []uint32{57, 50, 800, 600}) {
		t.Fatalf("small resize changed the window origin: %v", got)
	}
	if got := x11ResizeValues(geometry, screenWidth, screenHeight); !slices.Equal(got, []uint32{0, 0, screenWidth - 2, screenHeight - 2}) {
		t.Fatalf("desktop-size resize went beyond the X11 screen: %v", got)
	}
}

func TestX11LargerPNGStaysWithinWireLimit(t *testing.T) {
	content := Content{Width: screenWidth, Height: screenHeight, Revision: 7}
	raw := make([]byte, int(content.Width*content.Height)*4)
	encoder := &png.Encoder{CompressionLevel: png.BestSpeed}
	flat, ok := encodeX11Frame(encoder, content, raw)
	if !ok || flat.Width != content.Width || flat.Height != content.Height {
		t.Fatalf("simple frame lost resolution: %t %dx%d", ok, flat.Width, flat.Height)
	}
	_, _ = rand.New(rand.NewSource(1)).Read(raw)
	noisy, ok := encodeX11Frame(encoder, content, raw)
	if !ok || noisy.Width != screenWidth/2 || noisy.Height != screenHeight/2 || noisy.Revision != content.Revision || len(noisy.PNG) > maxPNG {
		t.Fatalf("fallback: %t %dx%d rev=%d bytes=%d", ok, noisy.Width, noisy.Height, noisy.Revision, len(noisy.PNG))
	}
	config, err := png.DecodeConfig(bytes.NewReader(noisy.PNG))
	if err != nil || config.Width != int(noisy.Width) || config.Height != int(noisy.Height) {
		t.Fatalf("encoded dimensions do not match frame header: %+v, %v", config, err)
	}
}
