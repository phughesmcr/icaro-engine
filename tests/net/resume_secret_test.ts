// resume_secret.ts: the secret a client sends in its hello, one per room.

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  netResumeForget,
  netResumeRoom,
  netResumeSecret,
  RESUME_SECRET_TTL_MS,
} from "../../src/net/resume_secret.ts";

const hex = (b: Uint8Array) => Array.from(b).join();

Deno.test("a room's secret is the same across retries, and not another room's", () => {
  const a = netResumeSecret("rtc:ONE", 1000);
  assertEquals(a.length, 16);
  assertEquals(hex(netResumeSecret("rtc:ONE", 2000)), hex(a), "kept");
  assertNotEquals(hex(netResumeSecret("rtc:TWO", 2000)), hex(a), "per room");
  netResumeForget("rtc:ONE");
  netResumeForget("rtc:TWO");
});

Deno.test("a secret leaves with a deliberate leave, and with its expiry", () => {
  const a = netResumeSecret("rtc:LEAVE", 1000);
  netResumeForget("rtc:LEAVE");
  assertNotEquals(hex(netResumeSecret("rtc:LEAVE", 1500)), hex(a), "forgotten");

  const b = netResumeSecret("rtc:LATE", 1000);
  const later = 1000 + RESUME_SECRET_TTL_MS + 1;
  assertNotEquals(hex(netResumeSecret("rtc:LATE", later)), hex(b), "expired");
  netResumeForget("rtc:LEAVE");
  netResumeForget("rtc:LATE");
});

Deno.test("a copy can't change the kept secret, and a full store still gives one", () => {
  const a = netResumeSecret("rtc:COPY", 1000);
  const before = hex(a);
  a.fill(0);
  assertEquals(hex(netResumeSecret("rtc:COPY", 1100)), before);

  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem() {},
    },
  });
  try {
    const s = netResumeSecret("rtc:FULL", 1000);
    assertEquals(hex(netResumeSecret("rtc:FULL", 1100)), hex(s), "session");
  } finally {
    if (real !== undefined) {
      Object.defineProperty(globalThis, "localStorage", real);
    }
    netResumeForget("rtc:FULL");
    netResumeForget("rtc:COPY");
  }
});

Deno.test("the room is the address's, whatever its case", () => {
  assertEquals(netResumeRoom("RTC:AbC"), "rtc:AbC");
  assert(netResumeRoom("WSS://Host:4000") === "wss://host:4000");
});
