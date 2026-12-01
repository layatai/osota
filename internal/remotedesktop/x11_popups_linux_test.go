package remotedesktop

import (
	"bytes"
	"image"
	"testing"
)

func TestBlendPopupClipsToDestinationArea(t *testing.T) {
	base := bytes.Repeat([]byte{20, 40, 60, 0}, 6)
	popup := []byte{9, 8, 7, 0, 6, 5, 4, 0}
	blendPopup(base, 3, popup, image.Rect(1, 1, 3, 2), false)
	want := append(bytes.Repeat([]byte{20, 40, 60, 0}, 4), popup...)
	if !bytes.Equal(base, want) {
		t.Fatalf("opaque popup: got %v, want %v", base, want)
	}
}

func TestBlendPopupUsesPremultipliedAlpha(t *testing.T) {
	base := []byte{20, 40, 60, 0, 20, 40, 60, 0, 20, 40, 60, 0}
	popup := []byte{0, 0, 0, 0, 50, 60, 70, 128, 5, 10, 15, 255}
	blendPopup(base, 3, popup, image.Rect(0, 0, 3, 1), true)
	want := []byte{20, 40, 60, 0, 60, 80, 100, 0, 5, 10, 15, 0}
	if !bytes.Equal(base, want) {
		t.Fatalf("translucent popup: got %v, want %v", base, want)
	}
}
