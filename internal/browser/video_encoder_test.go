package browser

import (
	"bytes"
	"encoding/binary"
	"testing"
)

func TestVideoDimensions(t *testing.T) {
	for _, tc := range []struct{ width, height, wantWidth, wantHeight int }{
		{1440, 900, 1440, 900},
		{1600, 1000, 1600, 1000},
		{1599, 999, 1598, 998},
		{1920, 1080, 1600, 900},
	} {
		w, h := videoDimensions(float64(tc.width), float64(tc.height))
		if w != tc.wantWidth || h != tc.wantHeight {
			t.Errorf("videoDimensions(%d, %d) = %dx%d, want %dx%d", tc.width, tc.height, w, h, tc.wantWidth, tc.wantHeight)
		}
	}
}

func TestBrowserVideoPacketSetup(t *testing.T) {
	header := browserVideoHeader(renderOutput{Version: 3, Width: 1440, Height: 900}, 7)
	for i, want := range []uint32{3, 7, 1440, 900} {
		if got := binary.BigEndian.Uint32(header[i*4:]); got != want {
			t.Fatalf("header field %d = %d, want %d", i, got, want)
		}
	}
	var input bytes.Buffer
	if err := writeJPEGPart(&input, []byte{0xff, 0xd8}); err != nil {
		t.Fatal(err)
	}
	if got, want := input.String(), "--osota\r\nContent-Type: image/jpeg\r\nContent-Length: 2\r\n\r\n\xff\xd8\r\n"; got != want {
		t.Fatalf("encoder input %q, want %q", got, want)
	}
}
