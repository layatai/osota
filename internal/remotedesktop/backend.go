// Package remotedesktop defines the boundary between Osota and native desktop agents.
package remotedesktop

import (
	"context"
	"errors"
)

type Backend interface {
	// Attach starts an ordered change feed from the returned snapshot, until ctx is cancelled.
	Attach(context.Context) (Snapshot, <-chan Event, error)
	// Watch sends the initial frame and subsequent changes without blocking native input.
	Watch(ctx context.Context, generation, window string) (<-chan Frame, error)
	// Command rechecks the generation, target and capabilities before acting.
	Command(ctx context.Context, generation string, cmd Command) error
}

var (
	ErrDenied      = errors.New("denied")
	ErrUnsupported = errors.New("unsupported")
	ErrStale       = errors.New("stale")
	ErrUnavailable = errors.New("unavailable")
)

type App struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	IconPNG string `json:"iconPng,omitempty"` // base64, at most 4 KiB of PNG data
}

type Snapshot struct {
	ID          string   `json:"id"`
	Generation  string   `json:"generation"`
	Mode        string   `json:"mode"`
	Apps        []App    `json:"apps"`
	Windows     []Window `json:"windows"`
	ResizeLimit *Size    `json:"resizeLimit,omitempty"`
}

type Size struct {
	Width  uint32 `json:"width"`
	Height uint32 `json:"height"`
}

type Window struct {
	ID       string       `json:"id"`
	Title    string       `json:"title"`
	IconPNG  string       `json:"iconPng,omitempty"`
	ParentID string       `json:"parentId,omitempty"`
	Modal    bool         `json:"modal,omitempty"`
	Content  Content      `json:"content"`
	State    string       `json:"state"`
	Can      Capabilities `json:"can"`
}

type Content struct {
	Width    uint32 `json:"width"`
	Height   uint32 `json:"height"`
	Revision uint32 `json:"revision"`
}

type Capabilities struct {
	Input        bool `json:"input"`
	Resize       bool `json:"resize"`
	RequestClose bool `json:"requestClose"`
}

// An event either upserts a window or removes one by its ID. IDs are never reused in a generation.
type Event struct {
	Upsert *Window `json:"upsert,omitempty"`
	Remove string  `json:"remove,omitempty"`
}

type Command struct {
	Kind     string  `json:"kind"`
	Window   string  `json:"window,omitempty"`
	App      string  `json:"app,omitempty"`
	Width    uint32  `json:"width,omitempty"`
	Height   uint32  `json:"height,omitempty"`
	Revision uint32  `json:"revision,omitempty"`
	X        float64 `json:"x,omitempty"`
	Y        float64 `json:"y,omitempty"`
	DeltaX   float64 `json:"deltaX,omitempty"`
	DeltaY   float64 `json:"deltaY,omitempty"`
	Button   int     `json:"button,omitempty"`
	Code     string  `json:"code,omitempty"`
	Phase    string  `json:"phase,omitempty"`
}

type Frame struct {
	Revision uint32
	Width    uint32
	Height   uint32
	PNG      []byte
}
