package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"image/png"
	"io"
	"net/http"
	"testing"
	"time"

	"github.com/quic-go/webtransport-go"

	"osota/internal/remotedesktop"
)

func TestRemoteDesktopDemoRequiresLoopbackPreview(t *testing.T) {
	if err := serve(t.Context(), []string{"-remote-windows-demo"}); err == nil || err.Error() != "remote windows demo requires -dev" {
		t.Fatalf("demo was not rejected before startup: %v", err)
	}
}

func TestWaylandSocketValidation(t *testing.T) {
	t.Setenv("OSOTA_REMOTE_DESKTOP_SOCKET", "")
	t.Setenv("OSOTA_WAYLAND_DESKTOP_SOCKET", "")
	for _, test := range []struct {
		args []string
		want string
	}{
		{[]string{"-wayland-desktop-socket", "agent.sock"}, "remote desktop needs an absolute agent socket and cannot run with the demo"},
		{[]string{"-dev", "-remote-windows-demo", "-wayland-desktop-socket", "/private/agent.sock"}, "remote desktop needs an absolute agent socket and cannot run with the demo"},
		{[]string{"-remote-desktop-socket", "/private/agent.sock", "-wayland-desktop-socket", "/private/./agent.sock"}, "remote desktop agents need distinct sockets"},
	} {
		if err := serve(t.Context(), test.args); err == nil || err.Error() != test.want {
			t.Errorf("serve(%v) = %v, want %q", test.args, err, test.want)
		}
	}
}

// Run against the main mux so Origin, owner, and QUIC guards also apply.
func checkRemoteDesktop(t *testing.T, transport *webtransport.Transport, origin string) {
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	response, unexpected, err := transport.Dial(ctx, origin+"/remote-desktop", http.Header{"Origin": {"https://other.example"}})
	if unexpected != nil || err == nil || response == nil || response.StatusCode != http.StatusForbidden {
		t.Fatalf("untrusted origin not rejected: response=%v err=%v", response, err)
	}
	_, session, err := transport.Dial(ctx, origin+"/remote-desktop", http.Header{"Origin": {origin}})
	if err != nil {
		t.Fatal(err)
	}
	defer session.CloseWithError(0, "")
	stream, err := session.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if err := stream.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	write := json.NewEncoder(stream)
	read := json.NewDecoder(stream)
	var hello struct {
		Version  int
		Snapshot remotedesktop.Snapshot
	}
	if err := write.Encode(map[string]int{"version": 1}); err != nil {
		t.Fatal(err)
	}
	if err := read.Decode(&hello); err != nil || hello.Version != 1 || len(hello.Snapshot.Windows) != 3 {
		t.Fatalf("hello=%+v err=%v", hello, err)
	}
	result := func(command map[string]any, id uint32, want string) {
		t.Helper()
		command["id"] = id
		if err := write.Encode(command); err != nil {
			t.Fatal(err)
		}
		var reply struct {
			Reply uint32
			Error string
		}
		if err := read.Decode(&reply); err != nil || reply.Reply != id || reply.Error != want {
			t.Fatalf("command=%v result=%+v err=%v", command, reply, err)
		}
	}
	result(map[string]any{"command": remotedesktop.Command{Kind: "requestClose", Window: "one"}}, 1, "denied")
	result(map[string]any{"watch": "one"}, 2, "")
	result(map[string]any{"command": remotedesktop.Command{Kind: "focus", Window: "dialog"}}, 3, "denied")
	media, err := session.AcceptUniStream(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer media.CancelRead(0)
	if err := media.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var header [5]uint32 // watch request, content revision, pixel width/height, payload length
	if err := binary.Read(media, binary.BigEndian, &header); err != nil || header[0] != 2 || header[1] != 1 || header[4] == 0 || header[4] > 4<<20 {
		t.Fatalf("media header=%v err=%v", header, err)
	}
	img, err := png.Decode(io.LimitReader(media, int64(header[4])))
	if err != nil || img.Bounds().Dx() != int(header[2]) || img.Bounds().Dy() != int(header[3]) {
		t.Fatalf("invalid media payload: %v", err)
	}
	result(map[string]any{"unwatch": "one"}, 4, "")
}
