package browser

import (
	"context"
)

func replaceLatest[T any](queue chan T, value T) {
	select {
	case <-queue:
	default:
	}
	queue <- value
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
