package browser

import (
	"context"
	"time"

	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"
)

type clickCaptureRequest struct {
	epoch         uint64
	width, height float64
	version       uint32
}

type clickCaptureResult struct {
	epoch      uint64
	capturedAt int64
	frame      renderOutput
}

type frameOrder struct {
	epoch      uint64
	capturedAt int64
}

func (order *frameOrder) reset() {
	order.epoch++
	order.capturedAt = 0
}

func (order *frameOrder) accept(epoch uint64, capturedAt int64) bool {
	if epoch != order.epoch || capturedAt < order.capturedAt {
		return false
	}
	order.capturedAt = capturedAt
	return true
}

func captureClickFrames(chrome context.Context, requests <-chan clickCaptureRequest, results chan<- clickCaptureResult) {
	quality, fast := int64(frameJPEGQuality), true
	for {
		select {
		case <-chrome.Done():
			return
		case request := <-requests:
			call, cancel := context.WithTimeout(chrome, 750*time.Millisecond)
			// Use the capture start as a lower bound on this frame's age.
			capturedAt := time.Now().UnixNano()
			shot, err := chromedp.Call(call, page.CaptureScreenshot, page.CaptureScreenshotParams{
				Format: page.CaptureScreenshotFormatJpeg, Quality: &quality, OptimizeForSpeed: &fast,
			})
			cancel()
			if err != nil || len(shot.Data) == 0 {
				continue
			}
			result := clickCaptureResult{
				epoch: request.epoch, capturedAt: capturedAt,
				frame: renderOutput{Type: "frame", Data: shot.Data, Width: request.width, Height: request.height, Version: request.version},
			}
			select {
			case results <- result:
			case <-chrome.Done():
				return
			}
		}
	}
}
