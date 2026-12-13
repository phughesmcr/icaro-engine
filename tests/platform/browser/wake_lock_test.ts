// Tests for the shared Screen Wake Lock (src/platform/browser/wake_lock.ts):
// reasons, the
// pending request, the browser's release on hide and the retake on show.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import {
  wakeLockHeld,
  wakeLockHold,
  wakeLockIsHeldFor,
  wakeLockPending,
  wakeLockRelease,
  wakeLockSetPlatform,
} from "../../../src/platform/browser/wake_lock.ts";

// A fake navigator.wakeLock whose requests resolve when the test says so
function makePlatform() {
  const env = { requests: [], locks: [], listeners: [], refuse: false };
  env.doc = {
    visibilityState: "visible",
    addEventListener: (type, fn) => env.listeners.push({ type, fn }),
  };
  env.nav = {
    wakeLock: {
      request: (type) => {
        if (type !== "screen") throw new Error("not a screen lock");
        return new Promise((resolve, reject) => {
          env.requests.push({ resolve, reject });
        });
      },
    },
  };
  // Grant the oldest request
  env.grant = async () => {
    const req = env.requests.shift();
    const handlers = [];
    const lock = {
      released: false,
      addEventListener: (type, fn) => {
        if (type === "release") handlers.push(fn);
      },
      release: () => {
        lock.released = true;
        for (const fn of handlers) fn();
        return Promise.resolve();
      },
      // the browser drops it (the page was hidden)
      drop: () => {
        lock.released = true;
        for (const fn of handlers) fn();
      },
    };
    env.locks.push(lock);
    req.resolve(lock);
    await settle();
    return lock;
  };
  env.setVisible = (visible) => {
    env.doc.visibilityState = visible ? "visible" : "hidden";
    for (const l of env.listeners) {
      if (l.type === "visibilitychange") l.fn();
    }
  };
  wakeLockSetPlatform(env.nav, env.doc);
  return env;
}

async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

Deno.test("WakeLock: one lock for every reason, released by the last", async () => {
  const env = makePlatform();
  wakeLockHold("touch");
  wakeLockHold("host");
  assertEqual(env.requests.length, 1, "one request");
  assertEqual(wakeLockPending(), true, "pending");
  const lock = await env.grant();
  assertEqual(wakeLockHeld(), true, "held");

  wakeLockRelease("touch");
  assertEqual(lock.released, false, "host still holds it");
  assertEqual(wakeLockIsHeldFor("host"), true, "host reason");
  wakeLockRelease("host");
  assertEqual(lock.released, true, "released with the last reason");
  assertEqual(wakeLockHeld(), false, "not held");

  wakeLockRelease("host");
  assertEqual(env.requests.length, 0, "releasing twice does nothing");
});

Deno.test("WakeLock: a grant after every reason went is released", async () => {
  const env = makePlatform();
  wakeLockHold("host");
  wakeLockRelease("host");
  const lock = await env.grant();
  assertEqual(lock.released, true, "released at once");
  assertEqual(wakeLockHeld(), false, "not held");
});

Deno.test("WakeLock: hidden pages wait, and the lock comes back on show", async () => {
  const env = makePlatform();
  env.doc.visibilityState = "hidden";
  wakeLockHold("host");
  assertEqual(env.requests.length, 0, "no request while hidden");

  env.setVisible(true);
  assertEqual(env.requests.length, 1, "asked for on show");
  const lock = await env.grant();

  // the browser drops the lock when the page is hidden
  env.doc.visibilityState = "hidden";
  lock.drop();
  env.setVisible(false);
  assertEqual(wakeLockHeld(), false, "dropped");
  assertEqual(env.requests.length, 0, "no request while hidden");

  env.setVisible(true);
  assertEqual(env.requests.length, 1, "asked for again");
  await env.grant();
  assertEqual(wakeLockHeld(), true, "held again");
  assertEqual(
    env.listeners.filter((l) => l.type === "visibilitychange").length,
    1,
    "one listener",
  );
  wakeLockRelease("host");
});

Deno.test("WakeLock: no retake once released, and no request when unsupported", async () => {
  const env = makePlatform();
  wakeLockHold("touch");
  await env.grant();
  wakeLockRelease("touch");
  env.setVisible(false);
  env.setVisible(true);
  assertEqual(env.requests.length, 0, "nothing wants it");

  wakeLockSetPlatform({}, env.doc);
  wakeLockHold("host");
  assertEqual(wakeLockPending(), false, "no wakeLock: no request");
  assertEqual(wakeLockIsHeldFor("host"), true, "the reason is kept");
  wakeLockRelease("host");
});

Deno.test("WakeLock: a refused request is retried on the next show", async () => {
  const env = makePlatform();
  const log = console.log;
  console.log = () => {};
  try {
    wakeLockHold("host");
    env.requests.shift().reject(new Error("NotAllowedError"));
    await settle();
    assertEqual(wakeLockHeld(), false, "refused");
    assertEqual(wakeLockPending(), false, "not pending");
    env.setVisible(false);
    env.setVisible(true);
    assertEqual(env.requests.length, 1, "retried");
    await env.grant();
    assertEqual(wakeLockHeld(), true, "held");
    wakeLockRelease("host");
  } finally {
    console.log = log;
  }
});
