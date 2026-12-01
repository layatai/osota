package remotedesktop

import (
	"bytes"
	"context"
	"crypto/rand"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"sync"
)

// Demo is a loopback-only fixture. It never opens native windows or injects input into the host.
type Demo struct {
	mu         sync.Mutex
	generation string
	windows    []Window
	events     chan Event
	watches    map[string]demoWatch
	marks      map[string]int
	focused    string
}

type demoWatch struct {
	ctx    context.Context
	frames chan Frame
}

func NewDemo() *Demo {
	first := Window{ID: "one", Title: "Demo document", Content: Content{320, 180, 1}, State: "ready", Can: Capabilities{Input: true}}
	second := first
	second.ID = "two"
	dialog := Window{ID: "dialog", Title: "Read-only dialog", ParentID: first.ID, Content: Content{220, 120, 1}, State: "ready"}
	return &Demo{generation: rand.Text(), windows: []Window{first, second, dialog}, marks: make(map[string]int)}
}

func (d *Demo) Attach(context.Context) (Snapshot, <-chan Event, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.events = make(chan Event, 4) // the fixture emits at most two revocations and one removal
	d.watches = make(map[string]demoWatch)
	return Snapshot{ID: "demo", Generation: d.generation, Mode: "shared", Apps: []App{}, Windows: append([]Window{}, d.windows...)}, d.events, nil
}

func (d *Demo) Watch(ctx context.Context, generation, id string) (<-chan Frame, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if generation != d.generation {
		return nil, ErrStale
	}
	for _, win := range d.windows {
		if win.ID == id {
			watch := demoWatch{ctx: ctx, frames: make(chan Frame, 1)}
			d.watches[id] = watch
			d.render(win)
			return watch.frames, nil
		}
	}
	return nil, ErrUnavailable
}

func (d *Demo) Command(_ context.Context, generation string, cmd Command) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if generation != d.generation {
		return ErrStale
	}
	switch cmd.Kind {
	case "releaseInput":
		if cmd.Window == "" || cmd.Window == d.focused {
			d.focused = ""
		}
		return nil
	case "focus", "pointer", "key":
	default:
		return ErrUnsupported
	}
	for i, win := range d.windows {
		if win.ID != cmd.Window {
			continue
		}
		if !win.Can.Input || (cmd.Kind != "focus" && d.focused != win.ID) {
			return ErrDenied
		}
		switch cmd.Kind {
		case "focus":
			d.focused = win.ID
			return nil
		case "pointer":
			if cmd.Revision != win.Content.Revision {
				return ErrStale
			}
			if cmd.X < 0 || cmd.X >= float64(win.Content.Width) || cmd.Y < 0 || cmd.Y >= float64(win.Content.Height) || cmd.Button != 0 {
				return ErrUnsupported
			}
		case "key":
			if cmd.Code == "" || len(cmd.Code) > 32 {
				return ErrUnsupported
			}
		}
		if cmd.Phase == "up" {
			return nil
		}
		if cmd.Phase != "down" {
			return ErrUnsupported
		}
		if cmd.Code == "KeyL" && cmd.Kind == "key" {
			win.Can.Input = false
			d.windows[i] = win
			d.focused = ""
			d.events <- Event{Upsert: &win}
		} else if cmd.Code == "KeyD" && cmd.Kind == "key" && len(d.windows) == 3 {
			d.windows = d.windows[:2]
			delete(d.watches, "dialog")
			d.events <- Event{Remove: "dialog"}
		}
		d.marks[win.ID]++
		d.render(win)
		return nil
	}
	return ErrUnavailable
}

func (d *Demo) render(win Window) {
	watch, ok := d.watches[win.ID]
	if !ok || watch.ctx.Err() != nil {
		return
	}
	width, height := int(win.Content.Width), int(win.Content.Height)
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	fill := func(r image.Rectangle, c color.RGBA) { draw.Draw(img, r, image.NewUniform(c), image.Point{}, draw.Src) }
	accent := color.RGBA{52, 91, 126, 255}
	if win.ID == "two" {
		accent = color.RGBA{61, 111, 82, 255}
	} else if !win.Can.Input {
		accent = color.RGBA{112, 116, 118, 255}
	}
	fill(img.Bounds(), color.RGBA{244, 244, 236, 255})
	fill(image.Rect(0, 0, width, 24), accent)
	for i := 0; i < 3; i++ {
		y := 46 + i*17
		fill(image.Rect(22, y, width-22-i*22, y+7), color.RGBA{210, 216, 209, 255})
	}
	x := 22 + d.marks[win.ID]%10*14
	fill(image.Rect(x, height-24, x+12, height-12), accent)
	var pngData bytes.Buffer
	_ = png.Encode(&pngData, img) // bytes.Buffer cannot fail
	select {
	case <-watch.frames:
	default:
	}
	watch.frames <- Frame{win.Content.Revision, win.Content.Width, win.Content.Height, pngData.Bytes()}
}
