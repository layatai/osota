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
	RequestID                       int
	Version                         uint32
	Generation                      uint32
	Address, Event, Key, Code, Text string
	Button                          input.MouseButton
	X, Y, DeltaX, DeltaY            float64
	Width, Height, KeyCode          int64
	Modifiers, Buttons, ClickCount  int64
}

type renderOutput struct {
	Type      string  `json:"type"`
	RequestID int     `json:"requestID,omitempty"`
	Version   uint32  `json:"version,omitempty"`
	Text      string  `json:"text,omitempty"`
	Data      []byte  `json:"data,omitempty"`
	Width     float64 `json:"width,omitempty"`
	Height    float64 `json:"height,omitempty"`
}

type wheelInput struct {
	input.DispatchMouseEventParams
	DeltaX float64 `json:"deltaX"`
	DeltaY float64 `json:"deltaY"`
}

type RenderStream interface {
	io.ReadWriter
	SetWriteDeadline(time.Time) error
}

func Render(ctx context.Context, stream RenderStream, openMedia OpenVideoStream, videoSupported bool) error {
	output := json.NewEncoder(stream)
	output.SetEscapeHTML(false)
	write := func(message renderOutput) error {
		if err := stream.SetWriteDeadline(time.Now().Add(8 * time.Second)); err != nil {
			return err
		}
		return output.Encode(message)
	}
	chrome, closeChrome, err := renderer(ctx)
	if err != nil {
		_ = write(renderOutput{Type: "error", Text: "Could not start sandboxed Chromium on Dellom."})
		return err
	}
	defer closeChrome()
	videoQueue := make(chan renderOutput, 1)
	controls := make(chan renderOutput, 4)
	writerDone := make(chan error, 1)
	go func() { writerDone <- writeRenderMessages(chrome, controls, videoQueue, write) }()
	send := func(message renderOutput) error {
		select {
		case <-chrome.Done():
			return chrome.Err()
		case err := <-writerDone:
			return err
		case controls <- message:
			return nil
		}
	}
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
	if err := send(renderOutput{Type: "ready"}); err != nil {
		return err
	}
	commands := readRenderInput(chrome, stream)
	var openVideo OpenVideoStream
	if videoSupported {
		openVideo = openMedia
	}
	screencasting := false
	domMode := false
	var dom *domStream
	var domDone <-chan error
	var domGeneration uint32
	var streamVersion uint32
	stopDOM := func() {
		if dom != nil {
			dom.stop()
			<-dom.finished
			dom, domDone = nil, nil
		}
	}
	defer stopDOM()
	startDOM := func() {
		stopDOM()
		domGeneration++
		dom = startDOMStream(chrome, openMedia, streamVersion, domGeneration)
		domDone = dom.result
	}
	var order frameOrder
	var width, height float64
	var sequence uint32
	var encoder *browserEncoder
	var videoDone <-chan error
	var latest renderOutput
	stopVideo := func() {
		if encoder != nil {
			encoder.stop()
			encoder, videoDone = nil, nil
		}
	}
	defer stopVideo()
	publish := func(frame renderOutput) {
		latest = frame
		if openVideo == nil {
			replaceLatest(videoQueue, frame)
			return
		}
		if frame.Width <= 0 || frame.Height <= 0 {
			return
		}
		if encoder == nil || frame.Width != encoder.width || frame.Height != encoder.height {
			stopVideo()
			sequence++
			encoder = startBrowserEncoder(chrome, openVideo, frame, sequence)
			videoDone = encoder.done
			return
		}
		replaceLatest(encoder.frames, frame)
	}
	useJPEG := func() error {
		openVideo = nil
		stopVideo()
		if err := send(renderOutput{Type: "video-unavailable", Version: streamVersion, Text: "Video is unavailable. Using image streaming."}); err != nil {
			return err
		}
		if screencasting && len(latest.Data) != 0 {
			replaceLatest(videoQueue, latest)
		}
		return nil
	}
	clickRequests := make(chan clickCaptureRequest, 1)
	clickResults := make(chan clickCaptureResult, 1)
	go captureClickFrames(chrome, clickRequests, clickResults)
	resetViewport := func() {
		order.reset()
		width, height = 0, 0
		select {
		case <-clickRequests:
		default:
		}
	}
	stopScreencast := func(ctx context.Context) error {
		stopVideo()
		latest = renderOutput{}
		if screencasting {
			if _, err := chromedp.Call(ctx, page.StopScreencast, cdp.Empty{}); err != nil {
				return err
			}
			screencasting = false
		}
		select {
		case <-videoQueue:
		default:
		}
		return nil
	}
	for {
		select {
		case <-chrome.Done():
			return chrome.Err()
		case err := <-writerDone:
			return err
		case err := <-domDone:
			stopDOM()
			if err != nil {
				if err := send(renderOutput{Type: "dom-error", Version: streamVersion, Text: "Could not stream this page’s DOM. Switch to Video to continue."}); err != nil {
					return err
				}
			}
		case <-videoDone:
			if err := useJPEG(); err != nil {
				return err
			}
		case frame := <-clickResults:
			if screencasting && order.accept(frame.epoch, frame.capturedAt) {
				publish(frame.frame)
			}
		case command, ok := <-commands:
			if !ok {
				return nil
			}
			if command.Type == "dom-resync" {
				if domMode && command.Version == streamVersion && command.Generation == domGeneration {
					startDOM()
				}
				continue
			}
			commandCtx, cancel := context.WithTimeout(chrome, 10*time.Second)
			if command.Type == "video-fallback" {
				cancel()
				if openVideo != nil && command.Version == streamVersion {
					if err := useJPEG(); err != nil {
						return err
					}
				}
				continue
			}
			switch command.Type {
			case "read", "stream", "dom", "navigate", "reload", "resize":
				resetViewport()
			}
			if command.Type == "read" || command.Type == "dom" {
				if err := stopScreencast(commandCtx); err != nil {
					cancel()
					return err
				}
			}
			if command.Type == "read" {
				domMode = false
				stopDOM()
				message := renderOutput{Type: "snapshot", RequestID: command.RequestID}
				text, err := readerSnapshot(commandCtx, command.Address)
				cancel()
				if err != nil {
					message.Type, message.Text = "snapshot-error", err.Error()
				} else {
					message.Text = text
				}
				if err := send(message); err != nil {
					return err
				}
				continue
			}
			if command.Type == "stream" {
				domMode = false
				stopDOM()
				stopVideo()
				latest = renderOutput{}
				streamVersion = command.Version
			}
			if command.Type == "dom" {
				domMode = true
				streamVersion = command.Version
			}
			if !domMode && (command.Type == "stream" || command.Type == "navigate") && !screencasting {
				quality := int64(72)
				capture := page.StartScreencastParams{
					Format: page.StartScreencastFormatJpeg, Quality: &quality, MaxWidth: 1600, MaxHeight: 1000,
				}
				if _, err := chromedp.Call(commandCtx, page.StartScreencast, capture); err != nil {
					cancel()
					if err := send(renderOutput{Type: "error", Text: "Could not start Chromium’s page stream."}); err != nil {
						return err
					}
					continue
				}
				screencasting = true
			}
			err := handleRenderInput(commandCtx, command)
			cancel()
			if command.Type == "dom" || (domMode && command.Type == "navigate" && dom == nil) {
				startDOM()
			}
			if err == nil && screencasting && command.Type == "mouse" && command.Event == "mouseReleased" &&
				command.Button == input.MouseButtonLeft && width > 0 && height > 0 {
				replaceLatest(clickRequests, clickCaptureRequest{epoch: order.epoch, width: width, height: height, version: streamVersion})
			}
			if err != nil {
				if err := send(renderOutput{Type: "error", Text: err.Error()}); err != nil {
					return err
				}
			}
		case raw, ok := <-frames:
			if !ok {
				return io.EOF
			}
			if !screencasting {
				continue
			}
			var frame page.EventScreencastFrame
			if err := json.Unmarshal(raw, &frame); err != nil {
				return err
			}
			if frame.Metadata != nil {
				width, height = frame.Metadata.DeviceWidth, frame.Metadata.DeviceHeight
				capturedAt := int64(frame.Metadata.Timestamp.Float64() * float64(time.Second))
				if capturedAt == 0 {
					capturedAt = time.Now().UnixNano()
				}
				if order.accept(order.epoch, capturedAt) {
					publish(renderOutput{
						Type: "frame", Data: frame.Data, Width: width, Height: height, Version: streamVersion,
					})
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
				resetViewport()
				if domMode {
					startDOM()
				}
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
	case "navigate", "stream", "dom":
		if command.Address == "" {
			return nil
		}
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
		mouse := input.DispatchMouseEventParams{
			Type: input.DispatchMouseEventType(command.Event), X: command.X, Y: command.Y, Button: command.Button,
			Buttons: command.Buttons, ClickCount: command.ClickCount, Modifiers: command.Modifiers,
		}
		if mouse.Type == input.DispatchMouseEventTypeMouseWheel {
			// Chromium requires both deltas, including the zero component of a single-axis wheel event.
			wheel := cdp.Command[wheelInput, cdp.Empty]{Method: input.CommandDispatchMouseEvent}
			_, err := chromedp.Call(ctx, wheel, wheelInput{mouse, command.DeltaX, command.DeltaY})
			return err
		}
		_, _ = chromedp.Call(ctx, input.DispatchMouseEvent, mouse)
	case "focus":
		_, _ = chromedp.Call(ctx, page.BringToFront, cdp.Empty{})
	}
	return nil
}
