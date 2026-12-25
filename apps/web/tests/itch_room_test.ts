// apps/web/src/itch_room.ts: the room an itch.io page was opened with, read from
// the referrer, and the rooms this tab has left.

import { assertEquals } from "@std/assert";
import { itchPageHooks, itchRoom } from "../src/itch_room.ts";

const ITCH = "https://maker.itch.io/swarm/";
const FRAME = "https://html-classic.itch.zone";
const LINK = ITCH + "?room=ABCD2345";

const opened = (referrer: string, search = "?v=1") =>
  itchRoom(ITCH, { search, origin: FRAME }, referrer);

// sessionStorage as a new tab has it, or one that throws, for the length of fn
function withTab(fn: () => void, { blocked = false } = {}) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get: () => {
      if (blocked) throw new DOMException("no", "SecurityError");
      return {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
        removeItem: (key: string) => items.delete(key),
      };
    },
  });
  try {
    fn();
  } finally {
    if (saved !== undefined) {
      Object.defineProperty(globalThis, "sessionStorage", saved);
    } else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

// The frame's address at search, as sys.ts moves it
function frame(search: string): (to: string) => void {
  const hooks = itchPageHooks({
    base: () => FRAME + "/html/1/index.html",
    search: () => search,
    replaceURL: (url) => search = new URL(url).search,
    openURL: () => {},
  });
  return (to) => hooks.replaceURL(hooks.base() + to);
}

Deno.test("itch: the room comes from the itch page's address, and only a valid code", () => {
  withTab(() => {
    assertEquals(opened(LINK), "ABCD2345");
    // itch redirects between the two, and keeps the query
    assertEquals(
      opened("https://maker.itch.io/swarm?room=abcd2345&base=id1&map=x"),
      "ABCD2345",
    );
    for (
      const referrer of [
        "",
        "not an address",
        ITCH,
        "https://maker.itch.io/", // all that Firefox and Safari tell
        ITCH + "?room=",
        ITCH + "?room=ABCD234", // short
        ITCH + "?room=ABCD2345%22%3Bquit",
        ITCH + "#?room=ABCD2345",
        "http://maker.itch.io/swarm/?room=ABCD2345",
        "https://other.itch.io/swarm/?room=ABCD2345",
        "https://maker.itch.io.evil.example/?room=ABCD2345",
        "https://evil.example/?room=ABCD2345&u=" + ITCH,
      ]
    ) {
      assertEquals(opened(referrer), null, referrer);
    }
  });
});

Deno.test("itch: the frame's own room wins, even one that isn't a code", () => {
  withTab(() => {
    assertEquals(opened(LINK, "?room=WXYZ6789"), null);
    assertEquals(opened(LINK, "?room=abc"), null);
  });
});

Deno.test("itch: a reload doesn't go back to a room the player left", () => {
  withTab(() => {
    const go = frame("?room=ABCD2345");
    go("?room=ABCD2345&game=swarm");
    assertEquals(opened(LINK), "ABCD2345", "still in it");
    go("?game=swarm");
    assertEquals(opened(LINK), null, "left it");
    assertEquals(opened(ITCH + "?room=WXYZ6789"), "WXYZ6789", "another");

    go("?room=WXYZ6789");
    go("?game=swarm");
    assertEquals(opened(LINK), null, "left two");
    go("?room=ABCD2345");
    assertEquals(opened(LINK), "ABCD2345", "joined again from the menu");
    go("?room=WXYZ6789");
    assertEquals(opened(LINK), null, "left for another");
  });
});

Deno.test("itch: a page the frame loads itself leaves or joins a room too", () => {
  const page = FRAME + "/html/1/index.html";
  withTab(() => {
    // the game's Launcher row
    assertEquals(opened(page + "?room=ABCD2345", "?launcher=1"), null);
    assertEquals(opened(LINK), null, "left it");
    // the launcher's Join a room
    assertEquals(opened(page + "?launcher=1", "?room=ABCD2345"), null);
    assertEquals(opened(LINK), "ABCD2345", "joined again");
  });
});

Deno.test("itch: without storage no room is taken, and leaving one still works", () => {
  withTab(() => {
    frame("?room=ABCD2345")("?game=swarm");
    assertEquals(opened(LINK), null);
  }, { blocked: true });
});
