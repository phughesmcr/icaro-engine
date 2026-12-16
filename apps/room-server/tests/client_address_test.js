// src/platform/deno/client_address.ts: whose forwarded addresses are trusted.

import { assertEqual } from "../../../tests/support/assert.ts";
import { WS_ClientAddress } from "../../../src/platform/deno/client_address.ts";

Deno.test("WS_ClientAddress trusts CF-Connecting-IP from loopback, or from any peer with -trustproxy", () => {
  const cf = { "cf-connecting-ip": " 198.51.100.7 " };
  const bad = { "cf-connecting-ip": "not an ip" };
  for (
    const [headers, peer, trustAnyPeer, want] of [
      [cf, "127.0.0.1", false, "198.51.100.7"],
      [cf, "::1", false, "198.51.100.7"],
      [{}, "127.0.0.1", false, "127.0.0.1"],
      [bad, "127.0.0.1", false, "127.0.0.1"],
      [cf, "192.0.2.4", false, "192.0.2.4"],
      [cf, "10.0.0.2", true, "198.51.100.7"],
      [{}, "10.0.0.2", true, "10.0.0.2"],
      [bad, "10.0.0.2", true, "10.0.0.2"],
    ]
  ) {
    assertEqual(
      WS_ClientAddress(new Headers(headers), peer, trustAnyPeer),
      want,
      JSON.stringify([headers, peer, trustAnyPeer]),
    );
  }
});
