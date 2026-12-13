/**
 * MD4, and QSS's 32-bit fold of it that names a `csprogs.dat`
 * (`serverkey "*csprogs"`). Synchronous, which `SubtleCrypto` is not: the
 * client program loads at signon. An identity check, not security.
 *
 * Origin: Quakespasm-Spiked Quake/mdfour.c
 *
 * @module
 */

const BLOCK = 64;

// Round 2 and 3 read the block's words in these orders
// deno-fmt-ignore
const ORDER2 = new Uint8Array([0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15]);
// deno-fmt-ignore
const ORDER3 = new Uint8Array([0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15]);
const SHIFT1 = new Uint8Array([3, 7, 11, 19]);
const SHIFT2 = new Uint8Array([3, 5, 9, 13]);
const SHIFT3 = new Uint8Array([3, 9, 11, 15]);

// scratch, so a hash allocates nothing (Golden Rule #4)
const state = new Uint32Array(4);
const words = new Uint32Array(16);
const tail = new Uint8Array(2 * BLOCK);
const digest = new Uint8Array(16);
const digestView = new DataView(digest.buffer);

function rotl(x: number, s: number): number {
  return ((x << s) | (x >>> (32 - s))) >>> 0;
}

/** Folds the 16 words in `words` into `state` */
function mdfour64(): void {
  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let t: number;

  for (let i = 0; i < 16; i++) {
    t = rotl((a + ((b & c) | (~b & d)) + words[i]) >>> 0, SHIFT1[i & 3]);
    a = d;
    d = c;
    c = b;
    b = t;
  }
  for (let i = 0; i < 16; i++) {
    t = rotl(
      (a + ((b & c) | (b & d) | (c & d)) + words[ORDER2[i]] + 0x5a827999) >>> 0,
      SHIFT2[i & 3],
    );
    a = d;
    d = c;
    c = b;
    b = t;
  }
  for (let i = 0; i < 16; i++) {
    t = rotl(
      (a + (b ^ c ^ d) + words[ORDER3[i]] + 0x6ed9eba1) >>> 0,
      SHIFT3[i & 3],
    );
    a = d;
    d = c;
    c = b;
    b = t;
  }

  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
}

function loadWords(buf: Uint8Array, at: number): void {
  for (let i = 0; i < 16; i++) {
    const j = at + i * 4;
    words[i] = (buf[j] | (buf[j + 1] << 8) | (buf[j + 2] << 16) |
      (buf[j + 3] << 24)) >>> 0;
  }
}

/**
 * The 16-byte MD4 digest of `buffer`. The array is reused by the next call.
 * Like QSS's, the length written in the padding is its low 32 bits only,
 * which is the standard's for anything under 512 MB.
 * @see Quakespasm-Spiked Quake/mdfour.c mdfour
 */
export function comBlockFullChecksum(buffer: Uint8Array): Uint8Array {
  state[0] = 0x67452301;
  state[1] = 0xefcdab89;
  state[2] = 0x98badcfe;
  state[3] = 0x10325476;

  const length = buffer.length;
  let at = 0;
  while (length - at >= BLOCK) {
    loadWords(buffer, at);
    mdfour64();
    at += BLOCK;
  }

  const n = length - at;
  tail.fill(0);
  tail.set(buffer.subarray(at), 0);
  tail[n] = 0x80;
  const end = n <= 55 ? BLOCK : 2 * BLOCK;
  const bits = (length * 8) >>> 0;
  tail[end - 8] = bits & 0xff;
  tail[end - 7] = (bits >>> 8) & 0xff;
  tail[end - 6] = (bits >>> 16) & 0xff;
  tail[end - 5] = (bits >>> 24) & 0xff;
  for (let off = 0; off < end; off += BLOCK) {
    loadWords(tail, off);
    mdfour64();
  }

  for (let i = 0; i < 4; i++) digestView.setUint32(i * 4, state[i], true);
  return digest;
}

/**
 * The four little-endian words of the MD4 digest XORed together, unsigned:
 * QSS's `*csprogs` serverinfo value (printed `%#x`)
 * @see Quakespasm-Spiked Quake/mdfour.c Com_BlockChecksum
 */
export function comBlockChecksum(buffer: Uint8Array): number {
  comBlockFullChecksum(buffer);
  return (digestView.getUint32(0, true) ^ digestView.getUint32(4, true) ^
    digestView.getUint32(8, true) ^ digestView.getUint32(12, true)) >>> 0;
}
