import "../support/page_hooks.ts";
import { assert, assertEquals } from "@std/assert";
import { OFFICIAL_SERVERS } from "../../apps/web/src/official_servers.ts";
import {
  netJoinOfficialServer,
  type OfficialServer,
} from "../../src/net/official_servers.ts";
import { urlCfgLobbyServer } from "../../src/platform/browser/url_config.ts";
import { sysSetPageContent } from "../../src/platform/sys.ts";

Deno.test("the page's official servers are ones a player can join", () => {
  for (const { name, address } of OFFICIAL_SERVERS) {
    assert(name.length > 0 && name.length <= 22, name + ": 1 to 22 characters");
    assert(address.startsWith("wss://"), name + " needs a wss:// address");
    // the form a ?connect= link's address is compared in
    assertEquals(urlCfgLobbyServer(address), address);
  }
});

Deno.test("joining an official server connects from a page on its game data, and opens its link from any other", () => {
  const server: OfficialServer = {
    name: "Arena",
    address: "wss://play.example.com",
    base: "icaro",
    games: ["mygame"],
  };
  const link = "https://example.test/play/?base=icaro&game=mygame" +
    "&connect=wss%3A%2F%2Fplay.example.com";
  const opened: string[] = [];
  const shown: string[] = [];
  const globals = {
    location: {
      origin: "https://example.test",
      pathname: "/play/",
      assign: (url: string) => opened.push(url),
    },
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => shown.push(url),
    },
  };
  const saved = Object.keys(globals).map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  try {
    sysSetPageContent("icaro", ["mygame"]);
    assertEquals(netJoinOfficialServer(server), server.address);
    assertEquals(shown, [link], "the address bar has a link to share");
    assertEquals(opened, []);

    for (const games of [[], ["other"], ["mygame", "other"]]) {
      sysSetPageContent("icaro", games);
      assertEquals(netJoinOfficialServer(server), null);
    }
    sysSetPageContent("librequake", ["mygame"]);
    assertEquals(netJoinOfficialServer(server), null);
    assertEquals(opened, [link, link, link, link]);
  } finally {
    sysSetPageContent(null);
    for (const [name, descriptor] of saved) {
      if (descriptor !== undefined) {
        Object.defineProperty(globalThis, name, descriptor);
      } else Reflect.deleteProperty(globalThis, name);
    }
  }
});
