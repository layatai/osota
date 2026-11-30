package browser

import (
	"context"
	"strings"
	"testing"
)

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
