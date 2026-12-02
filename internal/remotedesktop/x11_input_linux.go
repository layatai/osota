package remotedesktop

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"strconv"
	"time"

	"github.com/jezek/xgb"
	x "github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
)

func (d *x11Desktop) Command(ctx context.Context, generation string, cmd Command) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if generation != d.generation {
		return ErrStale
	}
	if cmd.Kind == "releaseInput" {
		if cmd.Window == "" || cmd.Window == d.focused {
			d.release()
		}
		return nil
	}
	if ctx.Err() != nil || d.attached == nil || d.attached.Err() != nil {
		return ErrUnavailable
	}
	if cmd.Kind == "launch" {
		return d.launch(cmd.App)
	}
	win, ok := d.windows[cmd.Window]
	if !ok || string(d.property(win.xid, d.atoms["_OSOTA_REMOTE_ID"])) != cmd.Window {
		return ErrStale
	}
	for _, other := range d.windows {
		if other.Modal && other.ParentID == win.ID {
			return ErrDenied
		}
	}
	if cmd.Kind == "requestClose" {
		if !d.protocolClose(win.xid) {
			return ErrUnsupported
		}
		event := x.ClientMessageEvent{Format: 32, Window: win.xid, Type: d.atoms["WM_PROTOCOLS"],
			Data: x.ClientMessageDataUnionData32New([]uint32{uint32(d.atoms["WM_DELETE_WINDOW"]), 0, 0, 0, 0})}
		if x.SendEventChecked(d.conn, false, win.xid, x.EventMaskNoEvent, string(event.Bytes())).Check() != nil {
			return ErrUnavailable
		}
		return nil
	}
	if cmd.Kind == "resize" {
		if cmd.Width < 120 || cmd.Width > screenWidth || cmd.Height < 80 || cmd.Height > screenHeight {
			return ErrUnsupported
		}
		geometry, err := x.GetGeometry(d.conn, x.Drawable(win.xid)).Reply()
		if err != nil {
			return ErrUnavailable
		}
		values := x11ResizeValues(geometry, cmd.Width, cmd.Height)
		if values == nil || x.ConfigureWindowChecked(d.conn, win.xid, x.ConfigWindowX|x.ConfigWindowY|x.ConfigWindowWidth|x.ConfigWindowHeight, values).Check() != nil {
			return ErrUnavailable
		}
		return nil
	}
	if !win.Can.Input {
		return ErrDenied
	}
	if cmd.Kind == "focus" {
		if d.focused == win.ID && d.hasFocus(win.xid) {
			return nil
		}
		d.release()
		if x.ConfigureWindowChecked(d.conn, win.xid, x.ConfigWindowStackMode, []uint32{x.StackModeAbove}).Check() != nil ||
			x.SetInputFocusChecked(d.conn, x.InputFocusPointerRoot, win.xid, x.TimeCurrentTime).Check() != nil || !d.hasFocus(win.xid) {
			return ErrDenied
		}
		d.focused = win.ID
		return nil
	}
	if d.focused != win.ID || !d.hasFocus(win.xid) {
		return ErrDenied
	}
	switch cmd.Kind {
	case "key":
		code := d.keys[cmd.Code]
		if code == 0 {
			return ErrUnsupported
		}
		return d.hold(cmd.Phase, code, x.KeyPress, x.KeyRelease, d.heldKeys)
	case "pointer", "scroll":
		if err := d.positionPointer(win, cmd); err != nil {
			return err
		}
		if cmd.Kind == "scroll" {
			button := byte(5)
			if cmd.DeltaY < 0 {
				button = 4
			} else if cmd.DeltaY == 0 {
				return nil
			}
			if d.input(x.ButtonPress, button, 0, 0) != nil || d.input(x.ButtonRelease, button, 0, 0) != nil {
				return ErrUnavailable
			}
			return nil
		}
		if cmd.Phase == "move" {
			return nil
		}
		if cmd.Button < 0 || cmd.Button > 2 {
			return ErrUnsupported
		}
		return d.hold(cmd.Phase, byte(cmd.Button+1), x.ButtonPress, x.ButtonRelease, d.heldButtons)
	default:
		return ErrUnsupported
	}
}

func x11ResizeValues(geometry *x.GetGeometryReply, desiredWidth, desiredHeight uint32) []uint32 {
	border := 2 * int(geometry.BorderWidth)
	w, h := min(int(desiredWidth), screenWidth-border), min(int(desiredHeight), screenHeight-border)
	if w <= 0 || h <= 0 {
		return nil
	}
	// A window that grew toward an edge needs to stay reachable by XTEST.
	x0 := min(max(0, int(geometry.X)), screenWidth-w-border)
	y0 := min(max(0, int(geometry.Y)), screenHeight-h-border)
	return []uint32{uint32(x0), uint32(y0), uint32(w), uint32(h)}
}

func (d *x11Desktop) launch(id string) error {
	if d.running >= maxWatches || len(d.windows) >= maxWatches {
		return ErrUnavailable
	}
	for _, app := range d.apps {
		if app.ID != id {
			continue
		}
		child := exec.CommandContext(d.ctx, app.Exec[0], app.Exec[1:]...)
		child.Dir, child.Env = d.config.Workspace, d.env
		child.Stderr = os.Stderr
		child.WaitDelay = time.Second
		if err := child.Start(); err != nil {
			slog.Warn("Linux app launch failed", "app", id, "error", err)
			return ErrUnavailable
		}
		d.running++
		go func() { _ = child.Wait(); d.mu.Lock(); d.running--; d.mu.Unlock() }()
		return nil
	}
	return ErrDenied
}

func (d *x11Desktop) hasFocus(target x.Window) bool {
	focus, err := x.GetInputFocus(d.conn).Reply()
	if err != nil {
		return false
	}
	id := focus.Focus
	for range 12 {
		if id == target {
			return true
		}
		if id == d.root || id <= x.InputFocusPointerRoot {
			break
		}
		tree, err := x.QueryTree(d.conn, id).Reply()
		if err != nil {
			break
		}
		if tree.Parent == d.root {
			return d.ownedPopup(target, id)
		}
		id = tree.Parent
	}
	return false
}

func (d *x11Desktop) positionPointer(win nativeWindow, cmd Command) error {
	if cmd.Revision != win.Content.Revision {
		return ErrStale
	}
	actual, err := x.GetGeometry(d.conn, x.Drawable(win.xid)).Reply()
	if err != nil || uint32(actual.Width) != win.Content.Width || uint32(actual.Height) != win.Content.Height {
		return ErrStale
	}
	if cmd.X < 0 || cmd.Y < 0 || cmd.X >= float64(actual.Width) || cmd.Y >= float64(actual.Height) {
		return ErrUnsupported
	}
	point, err := x.TranslateCoordinates(d.conn, win.xid, d.root, int16(cmd.X), int16(cmd.Y)).Reply()
	if err != nil || !point.SameScreen || point.DstX < 0 || point.DstY < 0 || point.DstX >= screenWidth || point.DstY >= screenHeight || (point.Child != win.xid && !d.ownedPopup(win.xid, point.Child)) {
		return ErrDenied
	}
	if d.input(x.MotionNotify, 0, point.DstX, point.DstY) != nil {
		return ErrUnavailable
	}
	return nil
}

func (d *x11Desktop) input(kind, code byte, xPos, yPos int16) error {
	return xtest.FakeInputChecked(d.conn, kind, code, 0, d.root, xPos, yPos, 0).Check()
}

func (d *x11Desktop) hold(phase string, code, press, release byte, held map[byte]bool) error {
	var event byte
	switch phase {
	case "down":
		event = press
	case "up":
		if !held[code] {
			return nil
		}
		event = release
	default:
		return ErrUnsupported
	}
	if d.input(event, code, 0, 0) != nil {
		return ErrUnavailable
	}
	if phase == "down" {
		held[code] = true
	} else {
		delete(held, code)
	}
	return nil
}

func (d *x11Desktop) release() {
	for code := range d.heldButtons {
		_ = d.input(x.ButtonRelease, code, 0, 0)
	}
	for code := range d.heldKeys {
		_ = d.input(x.KeyRelease, code, 0, 0)
	}
	clear(d.heldButtons)
	clear(d.heldKeys)
	d.focused = ""
}

func x11Keys(conn *xgb.Conn, setup *x.SetupInfo) map[string]byte {
	codes := map[string]uint32{
		"Backspace": 0xff08, "Tab": 0xff09, "Enter": 0xff0d, "Escape": 0xff1b,
		"Home": 0xff50, "ArrowLeft": 0xff51, "ArrowUp": 0xff52, "ArrowRight": 0xff53, "ArrowDown": 0xff54,
		"PageUp": 0xff55, "PageDown": 0xff56, "End": 0xff57, "Insert": 0xff63, "Delete": 0xffff,
		"ShiftLeft": 0xffe1, "ShiftRight": 0xffe2, "ControlLeft": 0xffe3, "ControlRight": 0xffe4,
		"AltLeft": 0xffe9, "AltRight": 0xffea, "MetaLeft": 0xffeb, "MetaRight": 0xffec,
		"Space": ' ', "Backquote": '`', "Minus": '-', "Equal": '=', "BracketLeft": '[', "BracketRight": ']',
		"Backslash": '\\', "Semicolon": ';', "Quote": '\'', "Comma": ',', "Period": '.', "Slash": '/',
	}
	for i := byte(0); i < 26; i++ {
		codes["Key"+string('A'+i)] = uint32('a' + i)
	}
	for i := byte(0); i < 10; i++ {
		codes["Digit"+strconv.Itoa(int(i))] = uint32('0' + i)
	}
	for i := 1; i <= 12; i++ {
		codes["F"+strconv.Itoa(i)] = uint32(0xffbd + i)
	}
	result := map[string]byte{}
	rows, err := x.GetKeyboardMapping(conn, setup.MinKeycode, byte(setup.MaxKeycode-setup.MinKeycode+1)).Reply()
	if err != nil {
		return result
	}
	stride := int(rows.KeysymsPerKeycode)
	if stride == 0 {
		return result
	}
	for index := 0; index < len(rows.Keysyms); index += stride {
		for code, keysym := range codes {
			if uint32(rows.Keysyms[index]) == keysym && result[code] == 0 {
				result[code] = byte(setup.MinKeycode) + byte(index/stride)
			}
		}
	}
	return result
}
