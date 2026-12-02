// Tests for trusted WebTransport serverCertificateHashes (net_framing.ts +
// net_webtransport.ts) and verification that url_config.ts never accepts cert
// hashes from untrusted URL parameters.

import {
  WT_GetTrustedCertHashes,
  WT_ParseCertHash,
  WT_SetTrustedCertHashes,
} from "../src/platform/net_framing.ts";
import {
  WT_Connect,
  WT_CreateRoom,
  WT_Init,
  WT_QueryRooms,
  WT_Shutdown,
} from "../src/platform/browser/net_webtransport.ts";
import { URLCfg_Parse } from "../src/platform/browser/url_config.ts";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

function assertThrows(fn, msg) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if (!threw) throw new Error(`Expected throw: ${msg}`);
}

const SAMPLE_BYTES = new Uint8Array(32);
for (let i = 0; i < 32; i++) SAMPLE_BYTES[i] = (i * 7 + 3) & 0xff;

const SAMPLE_HEX = Array.from(
  SAMPLE_BYTES,
  (b) => b.toString(16).padStart(2, "0"),
).join("");

const SAMPLE_COLON_HEX = Array.from(
  SAMPLE_BYTES,
  (b) => b.toString(16).padStart(2, "0").toUpperCase(),
).join(":");

const SAMPLE_B64 = btoa(String.fromCharCode(...SAMPLE_BYTES));
const SAMPLE_B64URL = SAMPLE_B64.replaceAll("+", "-").replaceAll("/", "_")
  .replace(/=+$/, "");

Deno.test("WT cert hashes: accepts Uint8Array, ArrayBuffer, hex, colon-hex, base64, base64url", () => {
  try {
    WT_SetTrustedCertHashes([
      { algorithm: "sha-256", value: SAMPLE_BYTES },
      { algorithm: "SHA-256", value: SAMPLE_BYTES.buffer.slice(0) },
      { value: SAMPLE_HEX },
      SAMPLE_COLON_HEX,
      SAMPLE_B64,
      SAMPLE_B64URL,
    ]);

    const got = WT_GetTrustedCertHashes();
    assertEqual(got.length, 6, "hash count");
    for (let i = 0; i < got.length; i++) {
      assertEqual(got[i].algorithm, "sha-256", `algo[${i}]`);
      assertEqual(
        Array.from(got[i].value),
        Array.from(SAMPLE_BYTES),
        `bytes[${i}]`,
      );
    }

    // Defensive copy: mutating returned buffer does not alter stored value
    got[0].value[0] ^= 0xff;
    const again = WT_GetTrustedCertHashes();
    assertEqual(again[0].value[0], SAMPLE_BYTES[0], "immutable stored copy");

    WT_SetTrustedCertHashes(null);
    assertEqual(WT_GetTrustedCertHashes(), [], "cleared with null");
  } finally {
    WT_SetTrustedCertHashes(null);
  }
});

Deno.test("WT cert hashes: rejects invalid algorithms, lengths, and formats atomically", () => {
  try {
    WT_SetTrustedCertHashes([SAMPLE_HEX]);

    assertThrows(
      () => WT_ParseCertHash({ algorithm: "sha-1", value: SAMPLE_BYTES }),
      "sha-1 rejected",
    );
    assertThrows(
      () => WT_ParseCertHash({ algorithm: "md5", value: SAMPLE_BYTES }),
      "md5 rejected",
    );
    assertThrows(
      () =>
        WT_ParseCertHash({ algorithm: "sha-256", value: new Uint8Array(16) }),
      "short Uint8Array rejected",
    );
    assertThrows(
      () =>
        WT_ParseCertHash({ algorithm: "sha-256", value: new Uint8Array(33) }),
      "long Uint8Array rejected",
    );
    assertThrows(
      () => WT_ParseCertHash("not-a-valid-hash"),
      "garbage string rejected",
    );
    assertThrows(
      () => WT_ParseCertHash("zz".repeat(32)),
      "non-hex 64 chars rejected",
    );
    assertThrows(
      () => WT_SetTrustedCertHashes("not-an-array"),
      "non-array rejected",
    );
    assertThrows(
      () => WT_SetTrustedCertHashes(new Array(17).fill(SAMPLE_HEX)),
      "too many hashes rejected",
    );
    // Atomic failure: one bad entry leaves previous valid set intact
    assertThrows(
      () => WT_SetTrustedCertHashes([SAMPLE_HEX, "bad"]),
      "mixed valid/invalid rejected",
    );

    assertEqual(
      WT_GetTrustedCertHashes().length,
      1,
      "previous valid hash preserved after failed update",
    );
  } finally {
    WT_SetTrustedCertHashes(null);
  }
});

Deno.test("WT cert hashes: passed to WebTransport constructor only when configured", async () => {
  const originalWT = globalThis.WebTransport;
  const calls = [];

  class SpyWebTransport {
    constructor(url, options) {
      calls.push({ url, options });
      this.ready = Promise.reject(new Error("spy abort"));
      this.closed = Promise.resolve();
      this.ready.catch(() => {});
    }
    close() {}
  }

  globalThis.WebTransport = SpyWebTransport;
  try {
    WT_Init();

    // Without cert hashes: 1-arg constructor (options === undefined)
    WT_SetTrustedCertHashes(null);
    await WT_Connect("https://127.0.0.1:4433");
    assertEqual(calls.length, 1, "connect call recorded");
    assertEqual(calls[0].options, undefined, "no options without hashes");

    // With cert hashes: passes serverCertificateHashes in WT_Connect, WT_QueryRooms, WT_CreateRoom
    WT_SetTrustedCertHashes([SAMPLE_HEX]);

    await WT_Connect("https://127.0.0.1:4433");
    assertEqual(calls.length, 2, "second connect recorded");
    assert(
      Array.isArray(calls[1].options?.serverCertificateHashes),
      "connect passed serverCertificateHashes",
    );
    assertEqual(
      Array.from(calls[1].options.serverCertificateHashes[0].value),
      Array.from(SAMPLE_BYTES),
      "connect hash bytes match",
    );

    await WT_QueryRooms("https://127.0.0.1:4433").catch(() => {});
    assertEqual(calls.length, 3, "queryRooms call recorded");
    assertEqual(
      calls[2].options?.serverCertificateHashes?.length,
      1,
      "queryRooms passed serverCertificateHashes",
    );

    await WT_CreateRoom("https://127.0.0.1:4433", { map: "e1m1" }).catch(
      () => {},
    );
    assertEqual(calls.length, 4, "createRoom call recorded");
    assertEqual(
      calls[3].options?.serverCertificateHashes?.length,
      1,
      "createRoom passed serverCertificateHashes",
    );
  } finally {
    WT_Shutdown();
    WT_SetTrustedCertHashes(null);
    globalThis.WebTransport = originalWT;
  }
});

Deno.test("url_config.ts never accepts certificate hashes from untrusted URLs", () => {
  try {
    WT_SetTrustedCertHashes(null);
    const search = `?certhash=${SAMPLE_HEX}&cert_hash=${SAMPLE_HEX}` +
      `&serverCertificateHashes=${SAMPLE_B64}` +
      `&cfg.certhash=${SAMPLE_HEX}&cfg.serverCertificateHashes=${SAMPLE_B64}`;
    const parsed = URLCfg_Parse(search);

    assertEqual(parsed.cvars, [], "no cfg.* cvar accepted");
    assert(
      parsed.messages.some((m) => m.includes("Ignoring cfg.certhash")),
      "cfg.certhash rejected with message",
    );
    assert(
      !("certhash" in parsed) && !("serverCertificateHashes" in parsed),
      "parsed URL config has no cert hash field",
    );
    assertEqual(
      WT_GetTrustedCertHashes(),
      [],
      "URLCfg_Parse never populates trusted cert hashes",
    );
  } finally {
    WT_SetTrustedCertHashes(null);
  }
});
