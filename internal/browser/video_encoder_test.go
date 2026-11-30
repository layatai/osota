package browser

import (
	"bytes"
	"encoding/binary"
	"testing"
)

func TestBrowserVideoPacketSetup(t *testing.T) {
	header := browserVideoHeader(renderOutput{Version: 3, Width: 1440, Height: 900}, 7)
	for i, want := range []uint32{3, 7, 1440, 900} {
		if got := binary.BigEndian.Uint32(header[i*4:]); got != want {
			t.Fatalf("header field %d = %d, want %d", i, got, want)
		}
	}
	width, height := videoDimensions(1440, 900)
	if width != 1024 || height != 640 {
		t.Fatalf("encoded dimensions = %dx%d", width, height)
	}
	var input bytes.Buffer
	if err := writeJPEGPart(&input, []byte{0xff, 0xd8}); err != nil {
		t.Fatal(err)
	}
	if got, want := input.String(), "--osota\r\nContent-Type: image/jpeg\r\nContent-Length: 2\r\n\r\n\xff\xd8\r\n"; got != want {
		t.Fatalf("encoder input %q, want %q", got, want)
	}
}
