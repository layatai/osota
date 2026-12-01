import { expect, test } from "bun:test";
import { streamBytes } from "../stream-bytes";

test("reads video headers and payloads across arbitrary QUIC chunk boundaries", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.enqueue(new Uint8Array([3]));
      controller.enqueue(new Uint8Array([4, 5, 6, 7]));
      controller.close();
    },
  });
  const read = streamBytes(stream.getReader());
  expect(await read(4)).toEqual(new Uint8Array([1, 2, 3, 4]));
  expect(await read(3)).toEqual(new Uint8Array([5, 6, 7]));
  expect(await read(1)).toBeUndefined();
});
