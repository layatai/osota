type Dimensions = { width: number; height: number };
type VideoCallbacks = {
  accepts(version: number): boolean;
  draw(frame: VideoFrame, size: Dimensions): void;
  failed(version: number): void;
};
export type ReadMediaBytes = ReturnType<typeof videoBytes>;

export function videoBytes(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let chunk: Uint8Array | undefined;
  let offset = 0;
  return async (size: number) => {
    const bytes = new Uint8Array(size);
    let filled = 0;
    while (filled < size) {
      if (!chunk || offset === chunk.length) {
        const next = await reader.read();
        if (next.done) {
          if (filled) throw new Error("Incomplete video packet");
          return undefined;
        }
        chunk = next.value;
        offset = 0;
      }
      const count = Math.min(size - filled, chunk.length - offset);
      bytes.set(chunk.subarray(offset, offset + count), filled);
      filled += count;
      offset += count;
    }
    return bytes;
  };
}

export async function receiveBrowserMedia(transport: WebTransport, callbacks: VideoCallbacks,
  receiveDOM: (read: ReadMediaBytes, reader: ReadableStreamDefaultReader<Uint8Array>) => Promise<void>) {
  const incoming = transport.incomingUnidirectionalStreams.getReader();
  let latestSequence = 0;
  let attached: ReadableStreamDefaultReader<Uint8Array> | undefined;

  async function play(stream: ReadableStream<Uint8Array>) {
    const reader = stream.getReader();
    const read = videoBytes(reader);
    let decoder: VideoDecoder | undefined;
    try {
      const kind = await read(4);
      if (!kind) return;
      const version = new DataView(kind.buffer).getUint32(0);
      if (version === 0x4f444f4d) {
        await receiveDOM(read, reader);
        return;
      }
      const prefix = await read(12);
      if (!prefix) return;
      const metadata = new DataView(prefix.buffer);
      const sequence = metadata.getUint32(0);
      const size = { width: metadata.getUint32(4), height: metadata.getUint32(8) };
      if (!callbacks.accepts(version) || sequence <= latestSequence || !size.width || !size.height) return;
      latestSequence = sequence;
      if (attached) void attached.cancel().catch(() => {});
      attached = reader;
      const current = () => attached === reader && callbacks.accepts(version);

      const header = await read(32);
      if (!header || new TextDecoder().decode(header.subarray(0, 4)) !== "DKIF" ||
          new TextDecoder().decode(header.subarray(8, 12)) !== "VP80") {
        if (current()) callbacks.failed(version);
        return;
      }
      const codec = new DataView(header.buffer);
      const rate = codec.getUint32(16, true);
      const scale = codec.getUint32(20, true);
      if (!rate || !scale) {
        if (current()) callbacks.failed(version);
        return;
      }
      const config: VideoDecoderConfig = { codec: "vp8", optimizeForLatency: true };
      decoder = new VideoDecoder({
        output(frame) {
          try {
            if (current()) callbacks.draw(frame, size);
          } finally {
            frame.close();
          }
        },
        error() { if (current()) callbacks.failed(version); },
      });
      decoder.configure(config);
      let needsKey = true;
      while (current()) {
        const packet = await read(12);
        if (!packet || !current()) break;
        const fields = new DataView(packet.buffer);
        const length = fields.getUint32(0, true);
        if (!length || length > 4 * 1024 * 1024) {
          callbacks.failed(version);
          break;
        }
        const data = await read(length);
        if (!data || !current()) break;
        const key = (data[0]! & 1) === 0;
        if (decoder.decodeQueueSize > 8) {
          decoder.reset();
          decoder.configure(config);
          needsKey = true;
        }
        if (needsKey && !key) continue;
        needsKey = false;
        const timestamp = Number(fields.getBigUint64(4, true) * BigInt(scale) * 1000000n / BigInt(rate));
        decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }));
      }
    } catch {
      // Switching modes or resizing cancels the old stream. Its replacement starts with a keyframe.
    } finally {
      if (decoder && decoder.state !== "closed") decoder.close();
      if (attached === reader) attached = undefined;
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  try {
    for (;;) {
      const result = await incoming.read();
      if (result.done) return;
      void play(result.value);
    }
  } finally {
    if (attached) void attached.cancel().catch(() => {});
    incoming.releaseLock();
  }
}
