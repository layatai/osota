package browser

import (
	"context"
)

func replaceVideoFrame(queue chan renderOutput, frame renderOutput) {
	select {
	case <-queue:
	default:
	}
	queue <- frame
}

func writeRenderMessages(ctx context.Context, controls, frames <-chan renderOutput, write func(renderOutput) error) error {
	for {
		var message renderOutput
		// Drain control messages ahead of the latest pending JPEG.
		select {
		case <-ctx.Done():
			return ctx.Err()
		case message = <-controls:
		default:
			select {
			case <-ctx.Done():
				return ctx.Err()
			case message = <-controls:
			case message = <-frames:
			}
		}
		if err := write(message); err != nil {
			return err
		}
	}
}
