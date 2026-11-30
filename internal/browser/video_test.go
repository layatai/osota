package browser

import (
	"context"
	"errors"
	"testing"
)

func TestRenderWriterPrioritizesControlsAndKeepsLatestFrame(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	frames := make(chan renderOutput, 1)
	controls := make(chan renderOutput, 1)
	replaceVideoFrame(frames, renderOutput{Type: "frame", Data: []byte("stale")})
	replaceVideoFrame(frames, renderOutput{Type: "frame", Data: []byte("latest")})
	controls <- renderOutput{Type: "snapshot", Text: "<p>Read</p>"}
	var output []renderOutput
	err := writeRenderMessages(ctx, controls, frames, func(message renderOutput) error {
		output = append(output, message)
		if len(output) == 2 {
			cancel()
		}
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if len(output) != 2 || output[0].Type != "snapshot" || output[1].Type != "frame" || string(output[1].Data) != "latest" {
		t.Fatalf("wrong control and video order: %+v", output)
	}
}
