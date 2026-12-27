import { Deflate_Zlib } from "../formats/deflate.ts";
import { assert } from "../../tests/support/assert.ts";

async function inflate(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes]).stream().pipeThrough(
    new DecompressionStream("deflate"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

Deno.test("Deflate_Zlib's streams inflate to what went in", async () => {
  // noise, with a part that repeats far back, a long run and every byte
  const noise = new Uint8Array(100000);
  let state = 1;
  for (let i = 0; i < noise.length; i++) {
    state = (state * 48271) % 2147483647;
    noise[i] = state >> 8;
  }
  noise.copyWithin(30000, 0, 5000); // within the window
  noise.copyWithin(90000, 0, 5000); // beyond it
  noise.fill(7, 50000, 60000);
  for (let i = 0; i < 256; i++) noise[i] = i;
  for (
    const input of [
      new Uint8Array(0),
      new Uint8Array([1]),
      new Uint8Array([1, 1]),
      new Uint8Array(1000),
      noise,
    ]
  ) {
    const output = await inflate(Deflate_Zlib(input));
    assert(output.join() === input.join(), `${input.length} bytes differ`);
  }
});

Deno.test("Deflate_Zlib compresses a run", () => {
  const length = Deflate_Zlib(new Uint8Array(100000)).length;
  assert(length < 1000, `${length} bytes`);
});
