// A deflate compressor (RFC 1951, one block of fixed Huffman codes, greedy
// LZ77) in a zlib stream (RFC 1950), for the PNGs content/base/gen/ ships
// (web-only tooling). CompressionStream's bytes differ between runtimes and
// zlib versions; these are integer arithmetic only, so the same everywhere.

const WINDOW = 32768;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
/** How many earlier places with the same hash are tried */
const MAX_CHAIN = 128;
const HASH_SIZE = 32768;

// the length and distance codes: each code's first value and extra bits
const LENGTH_BASE = [
  ...[3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31],
  ...[35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258],
];
const LENGTH_EXTRA = [
  ...[0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2],
  ...[3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0],
];
const DIST_BASE = [
  ...[1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193],
  ...[257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145],
  ...[8193, 12289, 16385, 24577],
];
const DIST_EXTRA = [
  ...[0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6],
  ...[7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13],
];

/** The index of the last base that is not above value */
function code(bases: readonly number[], value: number): number {
  let i = bases.length - 1;
  while (bases[i] > value) i--;
  return i;
}

/** Bytes written a few bits at a time, the first bit lowest */
class Bits {
  readonly out: Uint8Array<ArrayBuffer>;
  length = 0;
  hold = 0;
  held = 0;

  constructor(capacity: number) {
    this.out = new Uint8Array(capacity);
  }

  byte(value: number): void {
    this.out[this.length++] = value;
  }

  /** count (at most 16) low bits of value, its lowest first */
  put(value: number, count: number): void {
    this.hold |= value << this.held;
    this.held += count;
    while (this.held >= 8) {
      this.byte(this.hold & 255);
      this.hold >>>= 8;
      this.held -= 8;
    }
  }

  /** A Huffman code, which goes highest bit first */
  huffman(value: number, count: number): void {
    let reversed = 0;
    for (let i = 0; i < count; i++) {
      reversed = (reversed << 1) | ((value >> i) & 1);
    }
    this.put(reversed, count);
  }

  /** A literal, a length code or the end of block, with the fixed codes */
  symbol(s: number): void {
    if (s < 144) this.huffman(0x30 + s, 8);
    else if (s < 256) this.huffman(0x190 + s - 144, 9);
    else if (s < 280) this.huffman(s - 256, 7);
    else this.huffman(0xc0 + s - 280, 8);
  }
}

/** bytes as a zlib stream */
export function Deflate_Zlib(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const n = bytes.length;
  // a literal takes 9 bits at most
  const bits = new Bits(n + (n >> 3) + 16);
  bits.byte(0x78);
  bits.byte(0x01);
  bits.put(1, 1); // the last block
  bits.put(1, 2); // fixed codes

  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(WINDOW);
  const insert = (i: number): number => {
    if (i + MIN_MATCH > n) return -1;
    const h = ((bytes[i] << 10) ^ (bytes[i + 1] << 5) ^ bytes[i + 2]) &
      (HASH_SIZE - 1);
    const last = head[h];
    prev[i & (WINDOW - 1)] = last;
    head[h] = i;
    return last;
  };

  for (let i = 0; i < n;) {
    let at = insert(i);
    let length = 0;
    let distance = 0;
    const limit = Math.min(MAX_MATCH, n - i);
    for (
      let tries = 0;
      at >= 0 && i - at <= WINDOW && tries < MAX_CHAIN && length < limit;
      tries++
    ) {
      let m = 0;
      while (m < limit && bytes[at + m] === bytes[i + m]) m++;
      if (m > length) {
        length = m;
        distance = i - at;
      }
      const next = prev[at & (WINDOW - 1)];
      if (next >= at) break; // the slot was reused
      at = next;
    }

    if (length < MIN_MATCH) {
      bits.symbol(bytes[i]);
      i++;
      continue;
    }
    const l = code(LENGTH_BASE, length);
    bits.symbol(257 + l);
    bits.put(length - LENGTH_BASE[l], LENGTH_EXTRA[l]);
    const d = code(DIST_BASE, distance);
    bits.huffman(d, 5);
    bits.put(distance - DIST_BASE[d], DIST_EXTRA[d]);
    for (let k = 1; k < length; k++) insert(i + k);
    i += length;
  }
  bits.symbol(256);
  if (bits.held > 0) bits.put(0, 8 - bits.held);

  let a = 1;
  let b = 0;
  for (let i = 0; i < n; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  bits.byte(b >> 8);
  bits.byte(b & 255);
  bits.byte(a >> 8);
  bits.byte(a & 255);
  return bits.out.slice(0, bits.length);
}
