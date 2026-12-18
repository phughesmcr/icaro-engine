// resume_secret.ts: the secret a client sends in its hello, one per room.

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  netResumeForget,
  netResumeForgetAll,
  netResumeRoom,
  netResumeSecret,
} from "../../src/net/resume_secret.ts";

const hex = (b: Uint8Array) => Array.from(b).join();

/** A sessionStorage stand-in, put in place for fn */
function withStorage(store: unknown, fn: () => void): void {
  const real = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: store,
  });
  try {
    fn();
  } finally {
    if (real !== undefined) {
      Object.defineProperty(globalThis, "sessionStorage", real);
    } else {
      delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  }
}

function fakeStorage(full = false) {
  const items = new Map<string, string>();
  return {
    items,
    get length() {
      return items.size;
    },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("quota");
      items.set(k, v);
    },
    removeItem: (k: string) => void items.delete(k),
  };
}

Deno.test("a room's secret is the same across retries, and not another room's", () => {
  const a = netResumeSecret("rtc:ONE");
  assertEquals(a.length, 16);
  assertEquals(hex(netResumeSecret("rtc:ONE")), hex(a), "kept");
  assertNotEquals(hex(netResumeSecret("rtc:TWO")), hex(a), "per room");
  netResumeForgetAll();
});

Deno.test("a secret is kept in the tab's sessionStorage, so a reload finds it", async () => {
  const store = fakeStorage();
  const a = await new Promise<Uint8Array>((resolve) =>
    withStorage(store, () => resolve(netResumeSecret("rtc:TAB")))
  );
  assertEquals(store.items.size, 1, "stored for the tab");
  // a reload runs the module again: a copy with no memory of its own
  const reloaded = await import("../../src/net/resume_secret.ts?reloaded");
  withStorage(store, () => {
    assertEquals(hex(reloaded.netResumeSecret("rtc:TAB")), hex(a));
    reloaded.netResumeForget("rtc:TAB");
    assertEquals(store.items.size, 0, "a deliberate leave removes it");
  });
  netResumeForget("rtc:TAB");
});

Deno.test("quit forgets every room's secret", () => {
  const store = fakeStorage();
  withStorage(store, () => {
    netResumeSecret("rtc:A");
    netResumeSecret("rtc:B");
    store.items.set("other", "kept");
    netResumeForgetAll();
    assertEquals([...store.items.keys()].join(), "other");
  });
});

Deno.test("a copy can't change the kept secret, and a full store still gives one", () => {
  const a = netResumeSecret("rtc:COPY");
  const before = hex(a);
  a.fill(0);
  assertEquals(hex(netResumeSecret("rtc:COPY")), before);
  netResumeForgetAll();

  withStorage(fakeStorage(true), () => {
    const s = netResumeSecret("rtc:FULL");
    assertEquals(hex(netResumeSecret("rtc:FULL")), hex(s), "session");
  });
  netResumeForgetAll();
});

Deno.test("the room is the address's, whatever its case", () => {
  assertEquals(netResumeRoom("RTC:AbC"), "rtc:AbC");
  assertEquals(netResumeRoom("WSS://Host:4000"), "wss://host:4000");
  // a path is case sensitive: two rooms named by case are two rooms
  assertEquals(netResumeRoom("WSS://Host:4000/Room"), "wss://host:4000/Room");
  assertEquals(netResumeRoom("ws://H/a/B?x=Y"), "ws://h/a/B?x=Y");
});

Deno.test("a stored value that isn't a whole hex secret is replaced, not part-read", () => {
  for (
    const bad of ["zz".repeat(16), "0g" + "00".repeat(15), "1 ".repeat(16)]
  ) {
    const store = fakeStorage();
    store.items.set("icaro.resume.rtc:BAD", bad);
    withStorage(store, () => {
      const secret = netResumeSecret("rtc:BAD");
      assertEquals(secret.length, 16);
      assertNotEquals(hex(secret), hex(new Uint8Array(16)), bad);
      assertEquals(
        store.items.get("icaro.resume.rtc:BAD")!.length,
        32,
        "a new one is stored",
      );
      assert(
        /^[0-9a-f]{32}$/.test(store.items.get("icaro.resume.rtc:BAD")!),
        "whole hex",
      );
      netResumeForget("rtc:BAD");
    });
  }
});
