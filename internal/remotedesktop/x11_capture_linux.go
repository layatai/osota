package remotedesktop

import (
	"bytes"
	"context"
	"hash/crc32"
	"image"
	"image/png"
	"time"

	"github.com/jezek/xgb/composite"
	x "github.com/jezek/xgb/xproto"
)

func (d *x11Desktop) Watch(ctx context.Context, generation, id string) (<-chan Frame, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if generation != d.generation {
		return nil, ErrStale
	}
	if d.attached == nil || d.attached.Err() != nil || d.windows[id].State != "ready" {
		return nil, ErrUnavailable
	}
	out := make(chan Frame, 1)
	go d.frames(ctx, d.attached, id, out)
	return out, nil
}

func (d *x11Desktop) frames(ctx, attachment context.Context, id string, out chan Frame) {
	defer close(out)
	// shortcut: sample changing windows at 10 Hz until an XDamage-based capture path is needed.
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	var previousCRC, previousRevision uint32
	for {
		if ctx.Err() != nil || attachment.Err() != nil {
			return
		}
		content, raw, active := d.pixels(id, attachment)
		if !active {
			return
		}
		if len(raw) > 0 {
			hash := crc32.ChecksumIEEE(raw)
			if content.Revision != previousRevision || hash != previousCRC {
				if frame, ok := encodeX11Frame(&encoder, content, raw); ok {
					select {
					case <-out:
					default:
					}
					out <- frame
					previousCRC, previousRevision = hash, content.Revision
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-attachment.Done():
			return
		case <-tick.C:
		}
	}
}

func encodeX11Frame(encoder *png.Encoder, content Content, raw []byte) (Frame, bool) {
	var pngBytes bytes.Buffer
	for _, step := range []int{1, 2} {
		w, h := (int(content.Width)+step-1)/step, (int(content.Height)+step-1)/step
		img := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				from := 4 * (y*step*int(content.Width) + x*step)
				to := 4 * (y*w + x)
				img.Pix[to], img.Pix[to+1], img.Pix[to+2], img.Pix[to+3] = raw[from+2], raw[from+1], raw[from], 255
			}
		}
		pngBytes.Reset()
		if encoder.Encode(&pngBytes, img) == nil && pngBytes.Len() <= maxPNG {
			return Frame{Revision: content.Revision, Width: uint32(w), Height: uint32(h), PNG: pngBytes.Bytes()}, true
		}
	}
	return Frame{}, false
}

func (d *x11Desktop) pixels(id string, attachment context.Context) (Content, []byte, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	win, ok := d.windows[id]
	if !ok || d.attached != attachment || win.State != "ready" {
		return Content{}, nil, false
	}
	content := win.Content
	if string(d.property(win.xid, d.atoms["_OSOTA_REMOTE_ID"])) != id {
		return content, nil, true
	}
	actual, err := x.GetGeometry(d.conn, x.Drawable(win.xid)).Reply()
	if err != nil || uint32(actual.Width) != content.Width || uint32(actual.Height) != content.Height {
		return content, nil, true
	}
	area := image.Rect(0, 0, int(content.Width), int(content.Height))
	raw := d.windowPixels(win.xid, actual, area, 0xffffff)
	if len(raw) != 0 && d.focused == id {
		d.compositePopups(win.xid, actual, raw, area)
	}
	return content, raw, true
}

func (d *x11Desktop) windowPixels(id x.Window, geometry *x.GetGeometryReply, area image.Rectangle, mask uint32) []byte {
	pixmap, err := x.NewPixmapId(d.conn)
	if err != nil || composite.NameWindowPixmapChecked(d.conn, id, pixmap).Check() != nil {
		return nil
	}
	defer x.FreePixmap(d.conn, pixmap)
	offset := area.Min.Add(image.Pt(int(geometry.BorderWidth), int(geometry.BorderWidth)))
	if offset.X > 32767 || offset.Y > 32767 {
		return nil
	}
	reply, err := x.GetImage(d.conn, x.ImageFormatZPixmap, x.Drawable(pixmap), int16(offset.X), int16(offset.Y), uint16(area.Dx()), uint16(area.Dy()), mask).Reply()
	if err != nil || len(reply.Data) != area.Dx()*area.Dy()*4 {
		return nil
	}
	return reply.Data
}
