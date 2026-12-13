// src/platform/deno/client_address.ts: whose forwarded addresses are trusted.

import { assertEqual } from "../../../tests/support/assert.js";
import { WS_ClientAddress } from "../../../src/platform/deno/client_address.ts";

Deno.test("WS_ClientAddress trusts forwarded addresses only from loopback", () => {
  const url = new URL("ws://127.0.0.1:4500/?ip=203.0.113.9");
  const cf = new Headers({ "cf-connecting-ip": "198.51.100.7" });
  const none = new Headers();
  assertEqual(
    WS_ClientAddress(url, none, "127.0.0.1", true),
    "203.0.113.9",
    "?ip= from the lobby proxy",
  );
  assertEqual(
    WS_ClientAddress(url, cf, "127.0.0.1", false),
    "198.51.100.7",
    "CF-Connecting-IP when ?ip= is not trusted",
  );
  assertEqual(
    WS_ClientAddress(url, none, "127.0.0.1", false),
    "127.0.0.1",
    "loopback with nothing forwarded",
  );
  assertEqual(
    WS_ClientAddress(url, cf, "192.0.2.4", true),
    "192.0.2.4",
    "a remote peer cannot forward",
  );
  assertEqual(
    WS_ClientAddress(url, cf, "::1", false),
    "198.51.100.7",
    "IPv6 loopback",
  );
  assertEqual(
    WS_ClientAddress(
      new URL("ws://x/?ip=evil%20value"),
      none,
      "127.0.0.1",
      true,
    ),
    "127.0.0.1",
    "malformed ?ip= ignored",
  );
  assertEqual(
    WS_ClientAddress(
      url,
      new Headers({ "cf-connecting-ip": "not an ip" }),
      "127.0.0.1",
      false,
    ),
    "127.0.0.1",
    "malformed header ignored",
  );
});

Deno.test("WS_ClientAddress with trustAnyPeer (-trustproxy) takes the forwarded address from any peer, header first", () => {
  const url = new URL("ws://10.0.0.5:4500/?ip=203.0.113.9");
  const bare = new URL("ws://10.0.0.5:4500/");
  const cf = new Headers({ "cf-connecting-ip": " 198.51.100.7 " });
  const none = new Headers();
  assertEqual(
    WS_ClientAddress(url, cf, "10.0.0.2", true, true),
    "198.51.100.7",
    "header wins over a client-supplied ?ip=",
  );
  assertEqual(
    WS_ClientAddress(url, none, "10.0.0.2", true, true),
    "203.0.113.9",
    "?ip= when the proxy sets no header",
  );
  assertEqual(
    WS_ClientAddress(url, none, "10.0.0.2", false, true),
    "10.0.0.2",
    "?ip= still needs trustQuery",
  );
  assertEqual(
    WS_ClientAddress(bare, none, "10.0.0.2", true, true),
    "10.0.0.2",
    "nothing forwarded: the peer",
  );
  assertEqual(
    WS_ClientAddress(url, cf, "127.0.0.1", true, true),
    "198.51.100.7",
    "loopback peer too",
  );
  assertEqual(
    WS_ClientAddress(
      new URL("ws://x/?ip=evil%20value"),
      new Headers({ "cf-connecting-ip": "not an ip" }),
      "10.0.0.2",
      true,
      true,
    ),
    "10.0.0.2",
    "malformed values ignored",
  );
  assertEqual(
    WS_ClientAddress(
      url,
      new Headers({ "cf-connecting-ip": "not an ip" }),
      "10.0.0.2",
      true,
      true,
    ),
    "10.0.0.2",
    "a malformed header does not fall through to ?ip=",
  );
  assertEqual(
    WS_ClientAddress(url, cf, "10.0.0.2", true, false),
    "10.0.0.2",
    "without it a remote peer still cannot forward",
  );
});
