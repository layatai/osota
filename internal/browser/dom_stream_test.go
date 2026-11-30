package browser

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"testing"
)

func TestWheelInputKeepsZeroDelta(t *testing.T) {
	data, err := json.Marshal(wheelInput{DeltaY: 120})
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		t.Fatal(err)
	}
	if string(fields["deltaX"]) != "0" || string(fields["deltaY"]) != "120" {
		t.Fatalf("wheel input omitted a delta: %s", data)
	}
}

func TestDOMImageData(t *testing.T) {
	for _, test := range []struct{ body, mime, want string }{
		{`<svg/>`, "image/svg+xml", "data:image/svg+xml;base64,PHN2Zy8+"},
		{`<html/>`, "text/html", ""},
		{"GIF89a", "application/octet-stream", "data:image/gif;base64,R0lGODlh"},
	} {
		if got := domImageData([]byte(test.body), test.mime); got != test.want {
			t.Errorf("domImageData for %s = %q, want %q", test.mime, got, test.want)
		}
	}
}

func TestDOMPacketsCompressIndependently(t *testing.T) {
	var wire, compressed bytes.Buffer
	zip, err := gzip.NewWriterLevel(&compressed, gzip.BestSpeed)
	if err != nil {
		t.Fatal(err)
	}
	payloads := [][]byte{bytes.Repeat([]byte("initial document"), 100), []byte(`{"text":"change"}`), bytes.Repeat([]byte("new search result"), 30)}
	for i, payload := range payloads {
		if err := writeDOMPacket(&wire, zip, &compressed, uint32(i+1), payload); err != nil {
			t.Fatal(err)
		}
	}
	for i, want := range payloads {
		header := wire.Next(12)
		length, sequence, decoded := binary.BigEndian.Uint32(header), binary.BigEndian.Uint32(header[4:]), binary.BigEndian.Uint32(header[8:])
		if sequence != uint32(i+1) || (decoded == 0) != (len(want) < 256) {
			t.Fatalf("packet %d has invalid header %v", i, header)
		}
		data := wire.Next(int(length))
		if decoded != 0 {
			if length >= decoded || decoded != uint32(len(want)) {
				t.Fatalf("packet %d has invalid compression sizes %d, %d", i, length, decoded)
			}
			reader, err := gzip.NewReader(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			data, err = io.ReadAll(reader)
			reader.Close()
			if err != nil {
				t.Fatal(err)
			}
		}
		if !bytes.Equal(data, want) {
			t.Fatalf("packet %d changed after decoding", i)
		}
	}
}
