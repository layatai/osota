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
				img := image.NewRGBA(image.Rect(0, 0, int(content.Width), int(content.Height)))
				for i := 0; i < len(raw); i += 4 {
					img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = raw[i+2], raw[i+1], raw[i], 255
				}
				var buffer bytes.Buffer
				if encoder.Encode(&buffer, img) == nil && buffer.Len() <= maxPNG {
					frame := Frame{Revision: content.Revision, Width: content.Width, Height: content.Height, PNG: buffer.Bytes()}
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
	pixmap, err := x.NewPixmapId(d.conn)
	if err != nil {
		return content, nil, true
	}
	if composite.NameWindowPixmapChecked(d.conn, win.xid, pixmap).Check() != nil {
		return content, nil, true
	}
	defer x.FreePixmap(d.conn, pixmap)
	reply, err := x.GetImage(d.conn, x.ImageFormatZPixmap, x.Drawable(pixmap), int16(actual.BorderWidth), int16(actual.BorderWidth), actual.Width, actual.Height, 0xffffff).Reply()
	if err != nil || len(reply.Data) != int(content.Width*content.Height*4) {
		return content, nil, true
	}
	return content, reply.Data, true
}
