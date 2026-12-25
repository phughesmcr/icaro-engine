// digest.ts: the digests digest_hex answers, against Web Crypto's where it has
// them and the published vectors where it has not.

import { assertEqual, assertExists } from "../support/assert.ts";
import { bytesToHex, digestBytes } from "../../src/util/digest.ts";

const encode = (s: string) => new TextEncoder().encode(s);

/** The hex digest, for a name digestBytes must know. */
function digestHex(name: string, data: Uint8Array): string {
  const bytes = digestBytes(name, data);
  assertExists(bytes, `no digest named ${name}`);
  return bytesToHex(bytes);
}

Deno.test("digest: the published vectors for abc", () => {
  const vectors = {
    MD4: "a448017aaf21d8525fc10ae87aa6729d",
    MD5: "900150983cd24fb0d6963f7d28e17f72",
    SHA1: "a9993e364706816aba3e25717850c26c9cd0d89d",
    SHA224: "23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7",
  };
  for (const [name, hex] of Object.entries(vectors)) {
    assertEqual(digestHex(name, encode("abc")), hex, name);
  }
  assertEqual(digestBytes("MD2", encode("abc")), null, "an unknown name");
  assertEqual(
    digestHex("MD5", encode("")),
    "d41d8cd98f00b204e9800998ecf8427e",
    "MD5 of nothing",
  );
});

Deno.test("digest: SHA-1, SHA-256, SHA-384 and SHA-512 agree with Web Crypto across block edges", async () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 111, 112, 127, 128, 1000]) {
    const data = encode("x".repeat(length));
    for (
      const [name, algorithm] of [
        ["SHA1", "SHA-1"],
        ["SHA256", "SHA-256"],
        ["SHA384", "SHA-384"],
        ["SHA512", "SHA-512"],
      ]
    ) {
      const web = new Uint8Array(await crypto.subtle.digest(algorithm, data));
      assertEqual(
        digestHex(name, data),
        bytesToHex(web),
        `${name} of ${length} bytes`,
      );
    }
  }
});

Deno.test("digest: CRC16 is two bytes of Quake's CRC, low byte first", () => {
  assertEqual(
    digestHex("CRC16", encode("123456789")),
    "b129",
    "crc",
  );
});
