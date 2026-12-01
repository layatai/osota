package remotedesktop

import (
	"bytes"
	"context"
	"errors"
	"image/png"
	"testing"
)

func TestDemoWindowPermissionsAndReattach(t *testing.T) {
	demo := NewDemo()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	snapshot, events, err := demo.Attach(ctx)
	if err != nil || len(snapshot.Windows) != 3 || snapshot.Mode != "shared" {
		t.Fatalf("snapshot=%+v err=%v", snapshot, err)
	}
	one, two, dialog := snapshot.Windows[0], snapshot.Windows[1], snapshot.Windows[2]
	if one.Title != two.Title || one.ID == two.ID || dialog.ParentID != one.ID {
		t.Fatalf("fixture should have two independent documents and an owned dialog: %+v", snapshot.Windows)
	}
	watch, err := demo.Watch(ctx, snapshot.Generation, one.ID)
	if err != nil {
		t.Fatal(err)
	}
	initial := <-watch
	image, err := png.Decode(bytes.NewReader(initial.PNG))
	if err != nil || image.Bounds().Dx() != int(one.Content.Width) || initial.Revision != one.Content.Revision {
		t.Fatalf("invalid initial frame: %v", err)
	}
	command := func(value Command, want error) {
		t.Helper()
		if err := demo.Command(ctx, snapshot.Generation, value); !errors.Is(err, want) {
			t.Fatalf("%+v: got %v, want %v", value, err, want)
		}
	}
	command(Command{Kind: "focus", Window: dialog.ID}, ErrDenied)
	command(Command{Kind: "focus", Window: one.ID}, nil)
	command(Command{Kind: "key", Window: two.ID, Code: "KeyA", Phase: "down"}, ErrDenied)
	command(Command{Kind: "pointer", Window: one.ID, Revision: 2, Phase: "down"}, ErrStale)
	command(Command{Kind: "key", Window: one.ID, Code: "KeyD", Phase: "down"}, nil)
	if removed := <-events; removed.Remove != dialog.ID {
		t.Fatalf("expected dialog removal, got %+v", removed)
	}
	if _, err := demo.Watch(ctx, snapshot.Generation, dialog.ID); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("removed window can still be watched: %v", err)
	}
	command(Command{Kind: "key", Window: one.ID, Code: "KeyL", Phase: "down"}, nil)
	if changed := <-events; changed.Upsert == nil || changed.Upsert.ID != one.ID || changed.Upsert.Can.Input {
		t.Fatalf("expected input revocation, got %+v", changed)
	}
	command(Command{Kind: "key", Window: one.ID, Code: "KeyA", Phase: "down"}, ErrDenied)
	if next := <-watch; bytes.Equal(next.PNG, initial.PNG) {
		t.Fatal("expected updated pixels after interaction")
	}
	cancel()
	reconnected, _, _ := demo.Attach(t.Context())
	if reconnected.Generation != snapshot.Generation || len(reconnected.Windows) != 2 || reconnected.Windows[0].Can.Input {
		t.Fatalf("same generation lost state: %+v", reconnected)
	}
	if err := NewDemo().Command(ctx, snapshot.Generation, Command{Kind: "releaseInput"}); !errors.Is(err, ErrStale) {
		t.Fatalf("a replaced backend accepted an old generation: %v", err)
	}
}
