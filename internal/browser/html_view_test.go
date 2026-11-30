package browser

import (
	"context"
	"strings"
	"testing"
)

func TestHTMLViewOnlyReturnsRasterImageTypes(t *testing.T) {
	for _, test := range []struct{ body, mime string }{
		{"\xff\xd8\xff\xe0", "image/jpeg"},
		{"\x89PNG\r\n\x1a\n", "image/png"},
		{"<svg><script>alert(1)</script></svg>", ""},
		{"<!doctype html><h1>not an image</h1>", ""},
	} {
		if got := htmlImageType([]byte(test.body)); got != test.mime {
			t.Fatalf("image type = %q, want %q", got, test.mime)
		}
	}
}

func TestHTMLViewIgnoresInvalidActionsBeforeCallingChromium(t *testing.T) {
	view := htmlView{world: "isolated-context", serial: 3}
	for _, test := range []struct {
		serial uint32
		action htmlAction
	}{
		{2, htmlAction{ID: 1, Kind: "click"}},
		{3, htmlAction{ID: 0, Kind: "click"}},
		{3, htmlAction{ID: 1, Kind: "evaluate"}},
		{3, htmlAction{ID: 1, Kind: "value", Value: strings.Repeat("x", 8001)}},
	} {
		if err := view.action(context.Background(), test.serial, test.action); err != nil {
			t.Fatalf("invalid mirror action reached the Chromium call: %v", err)
		}
	}
}
