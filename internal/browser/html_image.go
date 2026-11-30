package browser

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/chromedp/cdproto/cdp"
	devio "github.com/chromedp/cdproto/io"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/chromedp"
)

const maxHTMLImageBytes = 1 << 20

type htmlImageRequest struct {
	frame       cdp.FrameID
	url         string
	credentials bool
	message     renderOutput
}

func (view *htmlView) imageRequest(ctx context.Context, requestID int, serial uint32, id int) htmlImageRequest {
	request := htmlImageRequest{message: renderOutput{Type: "html-image", RequestID: requestID, Version: serial, AssetID: id}}
	if view.world == "" || view.origin == nil || view.frame == "" || view.serial != serial || id <= 0 {
		return request
	}
	source, err := view.evaluate(ctx, "globalThis.osotaHTMLView.image("+strconv.Itoa(id)+")")
	var raw string
	if err != nil || json.Unmarshal(source, &raw) != nil || len(raw) > 4096 {
		return request
	}
	address, err := url.Parse(raw)
	if err != nil || address.Hostname() == "" || address.User != nil || (address.Scheme != "http" && address.Scheme != "https") {
		return request
	}
	request.frame, request.url = view.frame, address.String()
	// Cross-origin resources do not receive credentials from this retrieval.
	request.credentials = address.Scheme == view.origin.Scheme && strings.EqualFold(address.Host, view.origin.Host)
	return request
}

func readHTMLImage(ctx context.Context, request htmlImageRequest) renderOutput {
	message := request.message
	result, err := chromedp.Call(ctx, network.LoadNetworkResource, network.LoadNetworkResourceParams{
		FrameID: request.frame, URL: request.url,
		Options: &network.LoadNetworkResourceOptions{IncludeCredentials: request.credentials},
	})
	if err != nil || result.Resource == nil || result.Resource.Stream == "" {
		return message
	}
	handle := result.Resource.Stream
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 250*time.Millisecond)
		defer cancel()
		_, _ = chromedp.Call(closeCtx, devio.Close, devio.CloseParams{Handle: handle})
	}()
	if !result.Resource.Success {
		return message
	}
	var data []byte
	for {
		chunk, err := chromedp.Call(ctx, devio.Read, devio.ReadParams{Handle: handle, Size: 64 << 10})
		if err != nil || len(data)+len(chunk.Data) > maxHTMLImageBytes {
			return message
		}
		data = append(data, chunk.Data...)
		if chunk.EOF {
			break
		}
		if len(chunk.Data) == 0 {
			return message
		}
	}
	mime := htmlImageType(data)
	if mime != "" {
		message.MIME, message.Data = mime, data
	}
	return message
}

func htmlImageType(data []byte) string {
	switch mime := http.DetectContentType(data); mime {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
		return mime
	}
	if len(data) >= 12 && bytes.Equal(data[4:8], []byte("ftyp")) &&
		(bytes.Equal(data[8:12], []byte("avif")) || bytes.Equal(data[8:12], []byte("avis"))) {
		return "image/avif"
	}
	return ""
}

func loadHTMLImages(ctx context.Context, requests <-chan htmlImageRequest, results chan<- renderOutput) {
	for {
		select {
		case <-ctx.Done():
			return
		case request := <-requests:
			readCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
			message := readHTMLImage(readCtx, request)
			cancel()
			select {
			case results <- message:
			case <-ctx.Done():
				return
			}
		}
	}
}
