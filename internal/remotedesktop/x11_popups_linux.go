package remotedesktop

import (
	"image"
	"slices"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/res"
	x "github.com/jezek/xgb/xproto"
)

func (d *x11Desktop) ownerClient(owner x.Window) (res.Client, bool) {
	if !d.popupTracking {
		return res.Client{}, false
	}
	reply, err := res.QueryClients(d.conn).Reply()
	if err != nil {
		return res.Client{}, false
	}
	for _, client := range reply.Clients {
		if client.ResourceBase != 0 && uint32(owner)&^client.ResourceMask == client.ResourceBase {
			return client, true
		}
	}
	return res.Client{}, false
}

func (d *x11Desktop) isPopup(owner, id x.Window, client res.Client) bool {
	if id == owner || uint32(id)&^client.ResourceMask != client.ResourceBase {
		return false
	}
	attrs, err := x.GetWindowAttributes(d.conn, id).Reply()
	if err != nil || !attrs.OverrideRedirect || attrs.MapState != x.MapStateViewable || attrs.Class != x.WindowClassInputOutput {
		return false
	}
	// A toolkit often omits WM_TRANSIENT_FOR on menus, but respect it when present.
	parent := d.property(id, x.AtomWmTransientFor)
	return len(parent) < 4 || x.Window(xgb.Get32(parent)) == owner
}

func (d *x11Desktop) ownedPopup(owner, id x.Window) bool {
	if id == 0 {
		return false
	}
	client, ok := d.ownerClient(owner)
	return ok && d.isPopup(owner, id, client)
}

func (d *x11Desktop) compositePopups(owner x.Window, geometry *x.GetGeometryReply, raw []byte, bounds image.Rectangle) {
	if !d.popupTracking {
		return
	}
	tree, err := x.QueryTree(d.conn, d.root).Reply()
	if err != nil {
		return
	}
	index := slices.Index(tree.Children, owner)
	if index < 0 || index == len(tree.Children)-1 {
		return
	}
	client, ok := d.ownerClient(owner)
	if !ok {
		return
	}
	origin := contentOrigin(geometry)
	// shortcut: clip native menus to their owner until the web shell can position popup surfaces independently.
	for _, id := range tree.Children[index+1:] {
		if !d.isPopup(owner, id, client) {
			continue
		}
		popup, err := x.GetGeometry(d.conn, x.Drawable(id)).Reply()
		if err != nil || (popup.Depth != 24 && popup.Depth != 32) {
			continue
		}
		position := contentOrigin(popup).Sub(origin)
		area := image.Rectangle{Min: position, Max: position.Add(image.Pt(int(popup.Width), int(popup.Height)))}.Intersect(bounds)
		if area.Empty() {
			continue
		}
		pixels := d.windowPixels(id, popup, area.Sub(position), 0xffffffff)
		if len(pixels) != 0 {
			blendPopup(raw, bounds.Dx(), pixels, area, popup.Depth == 32)
		}
	}
}

func contentOrigin(geometry *x.GetGeometryReply) image.Point {
	return image.Pt(int(geometry.X)+int(geometry.BorderWidth), int(geometry.Y)+int(geometry.BorderWidth))
}

func blendPopup(base []byte, stride int, popup []byte, area image.Rectangle, translucent bool) {
	rowBytes := 4 * area.Dx()
	for row := 0; row < area.Dy(); row++ {
		from := popup[row*rowBytes : (row+1)*rowBytes]
		offset := 4 * ((area.Min.Y+row)*stride + area.Min.X)
		to := base[offset : offset+rowBytes]
		if !translucent {
			copy(to, from)
			continue
		}
		for i := 0; i < len(from); i += 4 {
			inv := 255 - int(from[i+3])
			// X11 ARGB uses premultiplied components; the streamed window stays opaque.
			for c := i; c < i+3; c++ {
				to[c] = byte(min(255, int(from[c])+(int(to[c])*inv+127)/255))
			}
		}
	}
}
