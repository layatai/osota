import { expect, test } from "bun:test";
import { readDOMPacket } from "./browser-dom";
import { streamBytes } from "../stream-bytes";

function packet(payload: Uint8Array, sequence: number, decodedSize = 0) {
  const header = new Uint8Array(12);
  const fields = new DataView(header.buffer);
  fields.setUint32(0, payload.length);
  fields.setUint32(4, sequence);
  fields.setUint32(8, decodedSize);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(header.slice(0, 3));
      controller.enqueue(header.slice(3));
      controller.enqueue(payload.slice(0, 7));
      controller.enqueue(payload.slice(7));
      controller.close();
    },
  });
  return streamBytes(stream.getReader());
}

test("reads compressed DOM packets across stream chunks and detects missing deltas", async () => {
  const snapshot = {
    update: { root: 1, nodes: [{ id: 1, tag: "html" }], view: [800, 600, 0, 0], focus: [1, null, null] },
  } satisfies Awaited<ReturnType<typeof readDOMPacket>>;
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  const compressed = Bun.gzipSync(bytes);
  expect(await readDOMPacket(packet(compressed, 1, bytes.length), 1)).toEqual(snapshot);
  await expect(readDOMPacket(packet(bytes, 3), 2)).rejects.toThrow("Invalid DOM packet");
  await expect(readDOMPacket(packet(compressed, 1, bytes.length - 1), 1)).rejects.toThrow("expands past");
});

test("reads an image-only packet after the layout snapshot", async () => {
  const images = { assets: { "https://example.test/logo.svg": "data:image/svg+xml;base64,PHN2Zy8+" } };
  const bytes = new TextEncoder().encode(JSON.stringify(images));
  expect(await readDOMPacket(packet(bytes, 2), 2)).toEqual(images);
});
