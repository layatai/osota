package remotedesktop

import (
	"bytes"
	"image"
	"testing"

	x "github.com/jezek/xgb/xproto"
)

func TestPopupOwnershipFollowsNestedMenus(t *testing.T) {
	const owner x.Window = 1
	parents := map[x.Window]x.Window{
		2: owner, 3: 2, 4: 3, 5: 4, // Four levels of the owner's menu.
		6: 0, 7: 6, // Same-client fallback when the first popup has no hint.
		8: 9, 9: 8, // Invalid cycle.
		10: 11, 12: 10, // A different top-level or invalid popup.
	}
	lookup := func(id x.Window) (x.Window, bool) {
		parent, ok := parents[id]
		return parent, ok
	}
	for _, test := range []struct {
		id   x.Window
		want bool
	}{{0, false}, {owner, false}, {2, true}, {5, true}, {7, true}, {8, false}, {12, false}} {
		if got := popupBelongsTo(owner, test.id, lookup); got != test.want {
			t.Errorf("popup %d: got %v, want %v", test.id, got, test.want)
		}
	}
}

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
