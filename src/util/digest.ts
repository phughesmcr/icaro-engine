// Origin: FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/hash.c; Quakespasm-Spiked Quake/pr_ext.c

/**
 * Synchronous message digests over bytes for `digest_hex`: MD5, SHA-1,
 * SHA-224, SHA-256, SHA-384 and SHA-512 (MD4 is `mdfour.ts`). The Web Crypto
 * API is asynchronous, and a QuakeC builtin returns at once. The inputs are
 * QuakeC strings, which are short, so these favour size over speed.
 * @module
 */

import { crcBlock } from "./crc.ts";
import { comBlockFullChecksum } from "./mdfour.ts";

/** The digests `digestHex` answers, by the name `digest_hex` is given */
export const DIGEST_NAMES = [
  "MD4",
  "MD5",
  "SHA1",
  "SHA224",
  "SHA256",
  "SHA384",
  "SHA512",
  "CRC16",
] as const;

function rotl(x: number, n: number): number {
  return (x << n) | (x >>> (32 - n));
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

// the message padded to a multiple of block bytes, its bit length in the last
// 8 (big or little endian)
function pad(data: Uint8Array, block: number, littleEndian: boolean) {
  const lenBytes = block === 128 ? 16 : 8;
  const total = Math.ceil((data.length + 1 + lenBytes) / block) * block;
  const out = new Uint8Array(total);
  out.set(data);
  out[data.length] = 0x80;
  const view = new DataView(out.buffer);
  const bits = BigInt(data.length) * 8n;
  if (littleEndian) {
    view.setUint32(total - 8, Number(bits & 0xffffffffn), true);
    view.setUint32(total - 4, Number(bits >> 32n), true);
  } else {
    view.setUint32(total - 8, Number(bits >> 32n), false);
    view.setUint32(total - 4, Number(bits & 0xffffffffn), false);
  }
  return { out, view };
}

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
}
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

/** @see FTEQW engine/common/pr_bgcmd.c PF_digest_internal */
function md5(data: Uint8Array): Uint8Array {
  const { out, view } = pad(data, 64, true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < out.length; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = view.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      f = (f + a + MD5_K[i] + m[g]) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotl(f, MD5_S[(i >> 4) * 4 + (i & 3)])) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  const result = new Uint8Array(16);
  const rv = new DataView(result.buffer);
  rv.setUint32(0, a0 >>> 0, true);
  rv.setUint32(4, b0 >>> 0, true);
  rv.setUint32(8, c0 >>> 0, true);
  rv.setUint32(12, d0 >>> 0, true);
  return result;
}

function sha1(data: Uint8Array): Uint8Array {
  const { out, view } = pad(data, 64, false);
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  for (let off = 0; off < out.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const t = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = t;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
  }
  return words(h, 5);
}

function words(h: number[], count: number): Uint8Array {
  const result = new Uint8Array(count * 4);
  const view = new DataView(result.buffer);
  for (let i = 0; i < count; i++) view.setUint32(i * 4, h[i] >>> 0, false);
  return result;
}

const SHA256_K = new Uint32Array(64);
{
  // the first 32 bits of the cube roots of the first 64 primes
  let n = 2;
  for (let found = 0; found < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) {
      SHA256_K[found++] = Math.floor((Math.cbrt(n) % 1) * 4294967296) >>> 0;
    }
  }
}

function sha256(data: Uint8Array, is224: boolean): Uint8Array {
  const { out, view } = pad(data, 64, false);
  const h = is224 ?
    [
      0xc1059ed8,
      0x367cd507,
      0x3070dd17,
      0xf70e5939,
      0xffc00b31,
      0x68581511,
      0x64f98fa7,
      0xbefa4fa4,
    ] :
    [
      0x6a09e667,
      0xbb67ae85,
      0x3c6ef372,
      0xa54ff53a,
      0x510e527f,
      0x9b05688c,
      0x1f83d9ab,
      0x5be0cd19,
    ];
  const w = new Uint32Array(64);
  for (let off = 0; off < out.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
    h[5] = (h[5] + f) | 0;
    h[6] = (h[6] + g) | 0;
    h[7] = (h[7] + hh) | 0;
  }
  return words(h, is224 ? 7 : 8);
}

const M64 = 0xffffffffffffffffn;
let sha512K: bigint[] | null = null;

// the first 64 bits of the cube roots of the first 80 primes, by integer
// cube root of prime * 2^192
function cbrtBig(n: bigint): bigint {
  let lo = 0n;
  let hi = 1n << 70n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) >> 1n;
    if (mid * mid * mid <= n) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

function sqrtBig(n: bigint): bigint {
  let lo = 0n;
  let hi = 1n << 100n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) >> 1n;
    if (mid * mid <= n) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}

function primes(count: number): bigint[] {
  const list: bigint[] = [];
  for (let n = 2; list.length < count; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) list.push(BigInt(n));
  }
  return list;
}

function sha512(data: Uint8Array, is384: boolean): Uint8Array {
  if (sha512K === null) {
    // the constants are the fractional bits, computed once
    sha512K = primes(80).map((p) => cbrtBig(p << 192n) & M64);
  }
  const k = sha512K;
  const { out, view } = pad(data, 128, false);
  const h: bigint[] = is384 ?
    primes(16).slice(8).map((p) => sqrtBig(p << 128n) & M64) :
    primes(8).map((p) => sqrtBig(p << 128n) & M64);
  const rotrB = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & M64;
  const w = new Array<bigint>(80);
  for (let off = 0; off < out.length; off += 128) {
    for (let i = 0; i < 16; i++) w[i] = view.getBigUint64(off + i * 8, false);
    for (let i = 16; i < 80; i++) {
      const s0 = rotrB(w[i - 15], 1n) ^ rotrB(w[i - 15], 8n) ^
        (w[i - 15] >> 7n);
      const s1 = rotrB(w[i - 2], 19n) ^ rotrB(w[i - 2], 61n) ^
        (w[i - 2] >> 6n);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & M64;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 80; i++) {
      const s1 = rotrB(e, 14n) ^ rotrB(e, 18n) ^ rotrB(e, 41n);
      const ch = (e & f) ^ (~e & M64 & g);
      const t1 = (hh + s1 + ch + k[i] + w[i]) & M64;
      const s0 = rotrB(a, 28n) ^ rotrB(a, 34n) ^ rotrB(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) & M64;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) & M64;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) & M64;
    }
    const s = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i] + s[i]) & M64;
  }
  const result = new Uint8Array(is384 ? 48 : 64);
  const rv = new DataView(result.buffer);
  for (let i = 0; i < result.length / 8; i++) rv.setBigUint64(i * 8, h[i]);
  return result;
}

/**
 * The digest of `data` named `name` (`MD4`, `MD5`, `SHA1`, `SHA224`,
 * `SHA256`, `SHA384`, `SHA512` or `CRC16`, as FTEQW's `digest_hex` spells
 * them, and `SHA2-256` and so on), or
 * null for a name it doesn't know. The array may be reused by the next call.
 * @see FTEQW engine/common/pr_bgcmd.c PF_digest_internal
 */
export function digestBytes(name: string, data: Uint8Array): Uint8Array | null {
  switch (name) {
    case "MD4":
      return comBlockFullChecksum(data);
    case "MD5":
      return md5(data);
    case "SHA1":
      return sha1(data);
    case "SHA224":
    case "SHA2-224":
      return sha256(data, true);
    case "SHA256":
    case "SHA2-256":
      return sha256(data, false);
    case "SHA384":
    case "SHA2-384":
      return sha512(data, true);
    case "SHA512":
    case "SHA2-512":
      return sha512(data, false);
    case "CRC16": {
      // Least significant byte first, as FTEQW's CRC16_Finish and
      // Quakespasm-Spiked's PF_digest_hex do
      const crc = crcBlock(data);
      return Uint8Array.of(crc & 0xff, crc >> 8);
    }
    default:
      return null;
  }
}

/** The lowercase hex digits of bytes */
export function bytesToHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
  }
  return s;
}
