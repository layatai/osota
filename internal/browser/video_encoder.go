package browser

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"strconv"
	"time"
)

type VideoStream interface {
	io.Writer
	SetWriteDeadline(time.Time) error
}

// OpenVideoStream opens a reliable outbound media stream and returns its abort function.
type OpenVideoStream func(context.Context) (VideoStream, func(), error)

type browserEncoder struct {
	frames chan renderOutput
	done   chan error
	stop   context.CancelFunc
	width  float64
	height float64
}

func startBrowserEncoder(ctx context.Context, open OpenVideoStream, first renderOutput, sequence uint32) *browserEncoder {
	ctx, cancel := context.WithCancel(ctx)
	encoder := &browserEncoder{
		frames: make(chan renderOutput, 1), done: make(chan error, 1), stop: cancel,
		width: first.Width, height: first.Height,
	}
	go func() { encoder.done <- encodeBrowserVideo(ctx, open, first, sequence, encoder.frames) }()
	return encoder
}

func videoDimensions(width, height float64) (int, int) {
	scale := min(1, maxViewportWidth/width, maxViewportHeight/height)
	return max(2, int(math.Floor(width*scale/2))*2), max(2, int(math.Floor(height*scale/2))*2)
}

func encodeBrowserVideo(ctx context.Context, open OpenVideoStream, first renderOutput, sequence uint32, frames <-chan renderOutput) error {
	processCtx, stopProcess := context.WithCancel(ctx)
	defer stopProcess()
	width, height := videoDimensions(first.Width, first.Height)
	filter := fmt.Sprintf("scale=%d:%d", width, height)
	cmd := exec.CommandContext(processCtx, "ffmpeg",
		"-hide_banner", "-loglevel", "error", "-nostdin",
		"-analyzeduration", "0", "-probesize", "32", "-f", "mpjpeg", "-r", "30", "-i", "pipe:0",
		"-filter_threads", "1", "-vf", filter, "-pix_fmt", "yuv420p",
		"-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-threads", "2",
		"-lag-in-frames", "0", "-auto-alt-ref", "0", "-g", "30", "-crf", "22", "-b:v", "3M",
		"-flush_packets", "1", "-f", "ivf", "pipe:1",
	)
	input, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer output.Close()
	if err := cmd.Start(); err != nil {
		return err
	}
	defer func() {
		stopProcess()
		_ = cmd.Wait()
	}()

	go func() {
		defer input.Close()
		if err := writeJPEGPart(input, first.Data); err != nil {
			stopProcess()
			return
		}
		for {
			select {
			case <-processCtx.Done():
				return
			case frame := <-frames:
				if err := writeJPEGPart(input, frame.Data); err != nil {
					stopProcess()
					return
				}
			}
		}
	}()

	stream, abort, err := open(processCtx)
	if err != nil {
		return err
	}
	defer abort()
	cancelWrite := context.AfterFunc(processCtx, abort)
	defer cancelWrite()
	writer := videoDeadlineWriter{stream}
	header := browserVideoHeader(first, sequence)
	if _, err := writer.Write(header[:]); err != nil {
		return err
	}
	if _, err := io.CopyBuffer(writer, output, make([]byte, 16<<10)); err != nil {
		return err
	}
	return errors.New("VP8 encoder stopped")
}

func browserVideoHeader(frame renderOutput, sequence uint32) [16]byte {
	var header [16]byte
	binary.BigEndian.PutUint32(header[0:4], frame.Version)
	binary.BigEndian.PutUint32(header[4:8], sequence)
	binary.BigEndian.PutUint32(header[8:12], uint32(frame.Width))
	binary.BigEndian.PutUint32(header[12:16], uint32(frame.Height))
	return header
}

func writeJPEGPart(w io.Writer, data []byte) error {
	// The MIME length lets FFmpeg process a frame without waiting for the next image.
	header := "--osota\r\nContent-Type: image/jpeg\r\nContent-Length: " + strconv.Itoa(len(data)) + "\r\n\r\n"
	if _, err := io.WriteString(w, header); err != nil {
		return err
	}
	if _, err := w.Write(data); err != nil {
		return err
	}
	_, err := io.WriteString(w, "\r\n")
	return err
}

type videoDeadlineWriter struct{ VideoStream }

func (w videoDeadlineWriter) Write(data []byte) (int, error) {
	if err := w.SetWriteDeadline(time.Now().Add(1500 * time.Millisecond)); err != nil {
		return 0, err
	}
	return w.VideoStream.Write(data)
}
