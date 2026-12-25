// src/platform/deno/client_address.ts: whose forwarded addresses are trusted.

import { assertEqual } from "../../../tests/support/assert.ts";
import { WS_ClientAddress } from "../../../src/platform/deno/client_address.ts";

Deno.test("WS_ClientAddress trusts CF-Connecting-IP from loopback only", () => {
  const cf = { "cf-connecting-ip": " 198.51.100.7 " };
  const bad = { "cf-connecting-ip": "not an ip" };
  const rows: [headers: Record<string, string>, peer: string, want: string][] =
    [
      [cf, "127.0.0.1", "198.51.100.7"],
      [cf, "::1", "198.51.100.7"],
      [{}, "127.0.0.1", "127.0.0.1"],
      [bad, "127.0.0.1", "127.0.0.1"],
      [cf, "192.0.2.4", "192.0.2.4"],
    ];
  for (const [headers, peer, want] of rows) {
    assertEqual(
      WS_ClientAddress(new Headers(headers), peer),
      want,
      JSON.stringify([headers, peer]),
    );
  }
});
