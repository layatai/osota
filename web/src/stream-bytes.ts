export type ReadStreamBytes = ReturnType<typeof streamBytes>;

export function streamBytes(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let chunk: Uint8Array | undefined;
  let offset = 0;
  return async (size: number) => {
    const bytes = new Uint8Array(size);
    let filled = 0;
    while (filled < size) {
      if (!chunk || offset === chunk.length) {
        const next = await reader.read();
        if (next.done) {
          if (filled) throw new Error("Incomplete stream packet");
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
