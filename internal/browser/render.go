package browser

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/emulation"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"
)

type renderInput struct {
	Type                            string
	Address, Event, Key, Code, Text string
	Button                          input.MouseButton
	X, Y, DeltaX, DeltaY            float64
	Width, Height, KeyCode          int64
	Modifiers, Buttons, ClickCount  int64
}

type renderOutput struct {
	Type   string  `json:"type"`
	Text   string  `json:"text,omitempty"`
	Data   []byte  `json:"data,omitempty"`
	Width  float64 `json:"width,omitempty"`
	Height float64 `json:"height,omitempty"`
}

type RenderStream interface {
	io.ReadWriter
	SetWriteDeadline(time.Time) error
}

func Render(ctx context.Context, stream RenderStream) error {
	output := json.NewEncoder(stream)
	send := func(message renderOutput) error {
		if err := stream.SetWriteDeadline(time.Now().Add(8 * time.Second)); err != nil {
			return err
		}
		return output.Encode(message)
	}
	chrome, closeChrome, err := renderer(ctx)
	if err != nil {
		_ = send(renderOutput{Type: "error", Text: "Could not start sandboxed Chromium on Dellom."})
		return err
	}
	defer closeChrome()
	target := chromedp.FromContext(chrome).Target
	frames, cancelFrames := target.Subscribe(page.ScreencastFrame.Method)
	defer cancelFrames()
	navigations, cancelNavigations := target.Subscribe(page.FrameNavigated.Method)
	defer cancelNavigations()
	dialogs, cancelDialogs := target.Subscribe(page.JavascriptDialogOpening.Method)
	defer cancelDialogs()
	go func() {
		for range dialogs {
			_, _ = chromedp.Call(chrome, page.HandleJavaScriptDialog, page.HandleJavaScriptDialogParams{Accept: false})
		}
	}()
	quality := int64(72)
	if _, err := chromedp.Call(chrome, page.StartScreencast, page.StartScreencastParams{
		Format: page.StartScreencastFormatJpeg, Quality: &quality, MaxWidth: 1600, MaxHeight: 1000,
	}); err != nil {
		_ = send(renderOutput{Type: "error", Text: "Could not start Chromium’s page stream."})
		return err
	}
	if err := send(renderOutput{Type: "ready"}); err != nil {
		return err
	}
	commands := readRenderInput(chrome, stream)
	for {
		select {
		case <-chrome.Done():
			return chrome.Err()
		case command, ok := <-commands:
			if !ok {
				return nil
			}
			commandCtx, cancel := context.WithTimeout(chrome, 10*time.Second)
			err := handleRenderInput(commandCtx, command)
			cancel()
			if err != nil && command.Type == "navigate" {
				if err := send(renderOutput{Type: "error", Text: err.Error()}); err != nil {
					return err
				}
			}
		case raw, ok := <-frames:
			if !ok {
				return io.EOF
			}
			var frame page.EventScreencastFrame
			if err := json.Unmarshal(raw, &frame); err != nil {
				return err
			}
			if frame.Metadata != nil {
				if err := send(renderOutput{Type: "frame", Data: frame.Data, Width: frame.Metadata.DeviceWidth, Height: frame.Metadata.DeviceHeight}); err != nil {
					return err
				}
			}
			ack, cancel := context.WithTimeout(chrome, 4*time.Second)
			_, err := chromedp.Call(ack, page.ScreencastFrameAck, page.ScreencastFrameAckParams{SessionID: frame.SessionID})
			cancel()
			if err != nil {
				return err
			}
		case raw, ok := <-navigations:
			if !ok {
				return io.EOF
			}
			var nav page.EventFrameNavigated
			if json.Unmarshal(raw, &nav) == nil && nav.Frame != nil && nav.Frame.ParentID == "" && nav.Frame.UnreachableURL == "" {
				if url, err := address(nav.Frame.URL + nav.Frame.URLFragment); err == nil {
					if err := send(renderOutput{Type: "location", Text: url}); err != nil {
						return err
					}
				}
			}
		}
	}
}

func renderer(ctx context.Context) (context.Context, func(), error) {
	profile, err := os.MkdirTemp("", "osota-browser-")
	if err != nil {
		return nil, nil, err
	}
	if err := os.WriteFile(filepath.Join(profile, "Local State"), []byte(`{"dns_over_https":{"mode":"off"}}`), 0600); err != nil {
		_ = os.RemoveAll(profile)
		return nil, nil, err
	}
	allocator, stopAllocator := chromedp.NewExecAllocator(ctx,
		chromedp.Headless, chromedp.NoFirstRun, chromedp.NoDefaultBrowserCheck, chromedp.UserDataDir(profile),
		chromedp.Flag("no-sandbox", false), chromedp.Flag("disable-background-networking", true),
		chromedp.Flag("no-proxy-server", true), chromedp.Flag("disable-features", "AsyncDns,DnsOverHttps"),
	)
	chrome, stopChrome := chromedp.NewContext(allocator)
	closeChrome := func() {
		stopChrome()
		stopAllocator()
		_ = os.RemoveAll(profile)
	}
	timer := time.AfterFunc(15*time.Second, stopChrome)
	defer timer.Stop()
	if _, err := chromedp.Call(chrome, page.BringToFront, cdp.Empty{}); err != nil {
		closeChrome()
		return nil, nil, err
	}
	if _, err := chromedp.CallBrowser(chrome, browser.SetDownloadBehavior, browser.SetDownloadBehaviorParams{Behavior: browser.SetDownloadBehaviorBehaviorDeny}); err != nil {
		closeChrome()
		return nil, nil, err
	}
	return chrome, closeChrome, nil
}

func readRenderInput(ctx context.Context, stream io.Reader) <-chan renderInput {
	commands := make(chan renderInput)
	go func() {
		defer close(commands)
		reader := bufio.NewScanner(stream)
		reader.Buffer(make([]byte, 4096), 16*1024)
		for reader.Scan() {
			var command renderInput
			if json.Unmarshal(reader.Bytes(), &command) != nil {
				continue
			}
			select {
			case commands <- command:
			case <-ctx.Done():
				return
			}
		}
	}()
	return commands
}

func handleRenderInput(ctx context.Context, command renderInput) error {
	switch command.Type {
	case "navigate":
		url, err := address(command.Address)
		if err != nil {
			return err
		}
		result, err := chromedp.Call(ctx, page.Navigate, page.NavigateParams{URL: url})
		if err != nil {
			return errors.New("Chromium could not navigate to that address.")
		}
		if result.ErrorText != "" {
			return fmt.Errorf("Chromium could not load the page (%s).", result.ErrorText)
		}
	case "reload":
		_, _ = chromedp.Call(ctx, page.Reload, page.ReloadParams{})
	case "resize":
		width, height := max(320, min(command.Width, 1600)), max(200, min(command.Height, 1000))
		_, _ = chromedp.Call(ctx, emulation.SetDeviceMetricsOverride, emulation.SetDeviceMetricsOverrideParams{
			Width: width, Height: height, DeviceScaleFactor: 1,
		})
	case "key":
		_, _ = chromedp.Call(ctx, input.DispatchKeyEvent, input.DispatchKeyEventParams{
			Type: input.DispatchKeyEventType(command.Event), Key: command.Key, Code: command.Code, Text: command.Text,
			WindowsVirtualKeyCode: command.KeyCode, Modifiers: command.Modifiers,
		})
	case "mouse":
		_, _ = chromedp.Call(ctx, input.DispatchMouseEvent, input.DispatchMouseEventParams{
			Type: input.DispatchMouseEventType(command.Event), X: command.X, Y: command.Y, Button: command.Button,
			Buttons: command.Buttons, ClickCount: command.ClickCount, Modifiers: command.Modifiers, DeltaX: command.DeltaX, DeltaY: command.DeltaY,
		})
	case "focus":
		_, _ = chromedp.Call(ctx, page.BringToFront, cdp.Empty{})
	}
	return nil
}
