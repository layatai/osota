package browser

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
)

//go:embed html_view.js
var htmlViewScript string

type htmlView struct {
	world  string
	loader cdp.LoaderID
	frame  cdp.FrameID
	origin *url.URL
	serial uint32
	last   json.RawMessage
}

type htmlAction struct {
	ID    int    `json:"id"`
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

func (view *htmlView) reset() {
	view.world = ""
	view.loader = ""
	view.frame = ""
	view.origin = nil
	view.last = nil
}

func (view *htmlView) close(ctx context.Context) {
	if view.world != "" {
		_, _ = view.evaluate(ctx, "globalThis.osotaHTMLView.close()")
	}
	view.reset()
}

func (view *htmlView) evaluate(ctx context.Context, expression string) (json.RawMessage, error) {
	byValue := true
	result, err := chromedp.Call(ctx, runtime.Evaluate, runtime.EvaluateParams{
		UniqueContextID: view.world, Expression: expression, ReturnByValue: &byValue,
	})
	if err != nil {
		return nil, err
	}
	if result.ExceptionDetails != nil || result.Result == nil {
		return nil, errors.New("could not process the HTML view")
	}
	return json.RawMessage(result.Result.Value), nil
}

func (view *htmlView) snapshot(ctx context.Context) (json.RawMessage, error) {
	if view.world == "" {
		tree, err := chromedp.Call(ctx, page.GetFrameTree, cdp.Empty{})
		if err != nil || tree.FrameTree == nil || tree.FrameTree.Frame == nil {
			return nil, errors.New("could not find the page")
		}
		frame := tree.FrameTree.Frame
		address, err := url.Parse(frame.URL)
		if err != nil || (address.Scheme != "http" && address.Scheme != "https") {
			return nil, errors.New("HTML view requires an HTTP or HTTPS page")
		}
		view.serial++
		name := "osota-html-view-" + strconv.FormatUint(uint64(view.serial), 10)
		if err := view.createWorld(ctx, frame.ID, name); err != nil {
			return nil, err
		}
		view.loader = frame.LoaderID
		view.frame, view.origin = frame.ID, address
		if _, err := view.evaluate(ctx, htmlViewScript); err != nil {
			view.reset()
			return nil, err
		}
	}
	snapshot, err := view.evaluate(ctx, "globalThis.osotaHTMLView.snapshot()")
	if err != nil {
		view.reset()
		return nil, err
	}
	if len(snapshot) > 2*maxReaderBytes {
		return nil, errors.New("this page is too large for HTML view")
	}
	if bytes.Equal(snapshot, []byte("null")) || bytes.Equal(snapshot, view.last) {
		return nil, nil
	}
	view.last = snapshot
	return snapshot, nil
}

func (view *htmlView) scroll(ctx context.Context, serial uint32, top float64) {
	if view.world == "" || serial != view.serial || top < 0 || top > 10000000 {
		return
	}
	_, _ = view.evaluate(ctx, "globalThis.osotaHTMLView.scroll("+strconv.FormatFloat(top, 'f', 0, 64)+")")
}
func (view *htmlView) createWorld(ctx context.Context, frame cdp.FrameID, name string) error {
	target := chromedp.FromContext(ctx).Target
	created, unsubscribe := target.Subscribe(runtime.ExecutionContextCreated.Method)
	defer unsubscribe()
	world, err := chromedp.Call(ctx, page.CreateIsolatedWorld, page.CreateIsolatedWorldParams{
		FrameID: frame, WorldName: name,
	})
	if err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case raw, ok := <-created:
			if !ok {
				return errors.New("Chromium closed the HTML view")
			}
			var event runtime.EventExecutionContextCreated
			if json.Unmarshal(raw, &event) == nil && event.Context != nil &&
				event.Context.ID == world.ExecutionContextID && event.Context.Name == name && event.Context.UniqueID != "" {
				view.world = event.Context.UniqueID
				return nil
			}
		}
	}
}

func (view *htmlView) action(ctx context.Context, serial uint32, action htmlAction) error {
	if view.world == "" || serial != view.serial || action.ID <= 0 || len(action.Value) > 8000 {
		return nil
	}
	switch action.Kind {
	case "click", "submit", "value":
	default:
		return nil
	}
	params, err := json.Marshal(action)
	if err != nil {
		return err
	}
	_, err = view.evaluate(ctx, "globalThis.osotaHTMLView.action("+string(params)+")")
	return err
}
