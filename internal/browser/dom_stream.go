package browser

import (
	"bytes"
	"compress/gzip"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
)

//go:embed dom_capture.js
var domCapture string

const (
	maxDOMPacket     = 8 << 20
	maxDOMAssets     = 4 << 20
	maxDOMResource   = 768 << 10
	maxDOMImageBatch = 192 << 10
)

type domResources struct {
	sent  map[string]bool
	bytes int
}

type domStream struct {
	stop     context.CancelFunc
	finished chan struct{}
	result   chan error
}

func startDOMStream(chrome context.Context, open OpenVideoStream, version, generation uint32) *domStream {
	ctx, cancel := context.WithCancel(chrome)
	stream := &domStream{stop: cancel, finished: make(chan struct{}), result: make(chan error, 1)}
	go func() {
		defer close(stream.finished)
		stream.result <- streamDOM(ctx, chrome, open, version, generation)
	}()
	return stream
}

func streamDOM(ctx, chrome context.Context, open OpenVideoStream, version, generation uint32) error {
	if open == nil {
		return errors.New("DOM streaming is unavailable")
	}
	setup, cancel := context.WithTimeout(ctx, 4*time.Second)
	tree, err := chromedp.Call(setup, page.GetFrameTree, cdp.Empty{})
	if err != nil || tree.FrameTree == nil || tree.FrameTree.Frame == nil {
		cancel()
		return errors.New("could not find the Chromium document")
	}
	frame := tree.FrameTree.Frame.ID
	world, err := chromedp.Call(setup, page.CreateIsolatedWorld, page.CreateIsolatedWorldParams{FrameID: frame, WorldName: "osota-dom"})
	if err != nil {
		cancel()
		return err
	}
	opt := func(params *runtime.EvaluateParams) { params.ContextID = world.ExecutionContextID }
	_, err = chromedp.Run(setup, chromedp.Evaluate[chromedp.Void](domCapture, opt))
	cancel()
	if err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(chrome, 250*time.Millisecond)
		defer cancel()
		_, _ = chromedp.Run(cleanup, chromedp.Evaluate[chromedp.Void]("globalThis.osotaDOM?.stop()", opt))
	}()
	stream, abort, err := open(ctx)
	if err != nil {
		return nil
	}
	defer abort()
	defer context.AfterFunc(ctx, abort)()
	writer := domDeadlineWriter{stream}
	var header [12]byte
	copy(header[:4], "ODOM")
	binary.BigEndian.PutUint32(header[4:8], version)
	binary.BigEndian.PutUint32(header[8:12], generation)
	if _, err := writer.Write(header[:]); err != nil {
		return nil
	}

	var sequence uint32
	var compressed bytes.Buffer
	zip, _ := gzip.NewWriterLevel(&compressed, gzip.BestSpeed)
	ticker := time.NewTicker(33 * time.Millisecond)
	defer ticker.Stop()
	resources := domResources{sent: make(map[string]bool)}
	images := make(map[string]string)
	send := func(update json.RawMessage, assets map[string]string) error {
		payload, err := json.Marshal(struct {
			Update json.RawMessage   `json:"update,omitempty"`
			Assets map[string]string `json:"assets,omitempty"`
		}{update, assets})
		if err != nil || len(payload) > maxDOMPacket {
			return errors.New("DOM snapshot exceeds the display limit")
		}
		sequence++
		return writeDOMPacket(writer, zip, &compressed, sequence, payload)
	}
	for {
		capture, cancel := context.WithTimeout(ctx, 2*time.Second)
		update, err := chromedp.Run(capture, chromedp.Evaluate[[]byte]("globalThis.osotaDOM.read()", opt))
		if err == nil && len(update) != 0 && !bytes.Equal(update, []byte("null")) {
			var batch struct {
				Resources map[string]string `json:"resources"`
			}
			if len(update) > maxDOMPacket || json.Unmarshal(update, &batch) != nil {
				cancel()
				return errors.New("DOM snapshot exceeds the display limit")
			}
			for url, kind := range batch.Resources {
				if kind == "img" {
					if len(images) < 2048 && !resources.sent[url] {
						images[url] = kind
					}
					delete(batch.Resources, url)
				}
			}
			styles := resources.load(capture, frame, batch.Resources, network.ResourceTypeStylesheet, maxDOMPacket-len(update)-4096)
			if err := send(update, styles); err != nil {
				cancel()
				return nil
			}
		}
		cancel()
		if err != nil {
			return err
		}
		if len(images) != 0 {
			// Keep image copies out of the critical path for DOM, focus and scroll updates.
			assetCtx, cancelAssets := context.WithTimeout(ctx, 50*time.Millisecond)
			assets := resources.load(assetCtx, frame, images, network.ResourceTypeImage, maxDOMImageBatch)
			cancelAssets()
			if len(assets) != 0 {
				if err := send(nil, assets); err != nil {
					return nil
				}
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
	}
}

func (cache *domResources) load(ctx context.Context, frame cdp.FrameID, requested map[string]string, kind network.ResourceType, budget int) map[string]string {
	if budget <= 0 || cache.bytes >= maxDOMAssets || len(cache.sent) >= 2048 {
		clear(requested)
		return nil
	}
	for url := range requested {
		if cache.sent[url] {
			delete(requested, url)
		}
	}
	if len(requested) == 0 {
		return nil
	}
	// Only copy resources already loaded by this Chromium frame.
	tree, err := chromedp.Call(ctx, page.GetResourceTree, cdp.Empty{})
	if err != nil || tree.FrameTree == nil || tree.FrameTree.Frame == nil || tree.FrameTree.Frame.ID != frame {
		return nil
	}
	assets := make(map[string]string)
	attempts := 0
	for _, listed := range tree.FrameTree.Resources {
		url := listed.URL
		if requested[url] == "" || listed.Type != kind || listed.Failed || listed.Canceled || listed.ContentSize > maxDOMResource {
			continue
		}
		if kind == network.ResourceTypeImage && (attempts == 4 || budget <= 0 || ctx.Err() != nil) {
			return assets
		}
		delete(requested, url)
		attempts++
		resource, err := chromedp.Call(ctx, page.GetResourceContent, page.GetResourceContentParams{FrameID: frame, URL: url})
		if err != nil || len(resource.Content) == 0 || len(resource.Content) > maxDOMResource {
			continue
		}
		value := string(resource.Content)
		if kind == network.ResourceTypeImage {
			value = domImageData(resource.Content, listed.MimeType)
		}
		size := len(value) + len(url)
		if value == "" || size > maxDOMAssets-cache.bytes || len(cache.sent) >= 2048 {
			continue
		}
		if size > budget && (kind != network.ResourceTypeImage || len(assets) > 0) {
			if kind == network.ResourceTypeImage {
				requested[url] = "img"
				return assets
			}
			continue
		}
		assets[url] = value
		cache.sent[url] = true
		cache.bytes += size
		budget -= size
	}
	// A later load event queues resources that were not available yet.
	clear(requested)
	return assets
}

func domImageData(content []byte, mimeType string) string {
	kind := http.DetectContentType(content)
	if !strings.HasPrefix(kind, "image/") {
		// SVG is served only as an img source, never inserted into the display DOM.
		switch mimeType {
		case "image/svg+xml", "image/avif":
			kind = mimeType
		default:
			return ""
		}
	}
	return "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(content)
}

func writeDOMPacket(w io.Writer, zip *gzip.Writer, compressed *bytes.Buffer, sequence uint32, payload []byte) error {
	// Every packet can be decompressed independently after a display reset.
	var header [12]byte
	binary.BigEndian.PutUint32(header[4:8], sequence)
	if len(payload) >= 256 {
		compressed.Reset()
		zip.Reset(compressed)
		if _, err := zip.Write(payload); err != nil {
			return err
		}
		if err := zip.Close(); err != nil {
			return err
		}
		if compressed.Len() < len(payload) {
			binary.BigEndian.PutUint32(header[8:12], uint32(len(payload)))
			payload = compressed.Bytes()
		}
	}
	binary.BigEndian.PutUint32(header[:4], uint32(len(payload)))
	if _, err := w.Write(header[:]); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

type domDeadlineWriter struct{ VideoStream }

func (w domDeadlineWriter) Write(data []byte) (int, error) {
	written := 0
	for len(data) != 0 {
		if err := w.SetWriteDeadline(time.Now().Add(8 * time.Second)); err != nil {
			return written, err
		}
		// Let large snapshots make progress on slow links without one deadline for the entire packet.
		chunk := data[:min(len(data), 32<<10)]
		n, err := w.VideoStream.Write(chunk)
		written += n
		if err != nil {
			return written, err
		}
		if n != len(chunk) {
			return written, io.ErrShortWrite
		}
		data = data[n:]
	}
	return written, nil
}
