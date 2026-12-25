// Tests for the shared Screen Wake Lock (src/platform/browser/wake_lock.ts):
// reasons, the
// pending request, the browser's release on hide and the retake on show.

import { assertEqual, assertExists } from "../../support/assert.ts";
import {
  wakeLockHeld,
  wakeLockHold,
  wakeLockIsHeldFor,
  wakeLockPending,
  wakeLockRelease,
  wakeLockSetPlatform,
} from "../../../src/platform/browser/wake_lock.ts";

type FakeNavigator = NonNullable<Parameters<typeof wakeLockSetPlatform>[0]>;

/** Makes a lock, whose drop is the browser taking it (the page was hidden) */
function makeLock() {
  const handlers: (() => void)[] = [];
  const lock = {
    released: false,
    addEventListener: (type: string, fn: () => void) => {
      if (type === "release") handlers.push(fn);
    },
    release: () => {
      lock.drop();
      return Promise.resolve();
    },
    drop: () => {
      lock.released = true;
      for (const fn of handlers) fn();
    },
  };
  return lock;
}

// A fake navigator.wakeLock whose requests resolve when the test says so
function makePlatform() {
  const requests: PromiseWithResolvers<ReturnType<typeof makeLock>>[] = [];
  const listeners: { type: string; fn: () => void }[] = [];
  const doc = {
    visibilityState: "visible",
    addEventListener: (type: string, fn: () => void) => {
      listeners.push({ type, fn });
    },
  };
  const nav: FakeNavigator = {
    wakeLock: {
      request: (type) => {
        if (type !== "screen") throw new Error("not a screen lock");
        const request = Promise.withResolvers<ReturnType<typeof makeLock>>();
        requests.push(request);
        return request.promise;
      },
    },
  };
  const oldestRequest = () => {
    const request = requests.shift();
    assertExists(request, "a request");
    return request;
  };
  const gesture = (type: string) => {
    for (const l of listeners) if (l.type === type) l.fn();
  };
  const refuseNext = async (
    error: Error = new DOMException("no", "NotAllowedError"),
  ) => {
    oldestRequest().reject(error);
    await settle();
  };
  // Grant the oldest request
  const grant = async () => {
    const request = oldestRequest();
    const lock = makeLock();
    request.resolve(lock);
    await settle();
    return lock;
  };
  const setVisible = (visible: boolean) => {
    doc.visibilityState = visible ? "visible" : "hidden";
    gesture("visibilitychange");
  };
  wakeLockSetPlatform(nav, doc);
  return {
    requests,
    listeners,
    doc,
    nav,
    grant,
    setVisible,
    refuseNext,
    gesture,
  };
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
    await env.refuseNext(new Error("NotAllowedError"));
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

Deno.test("WakeLock: a tap asks again after a refusal at load", async () => {
  const env = makePlatform();
  const { log } = console;
  const logged: string[] = [];
  console.log = (...args: unknown[]) => logged.push(args.join(" "));
  try {
    wakeLockHold("touch");
    await env.refuseNext();
    assertEqual(wakeLockHeld(), false, "refused");

    for (const type of ["touchend", "click"]) {
      env.gesture(type);
      assertEqual(env.requests.length, 1, type + " asks");
      await env.refuseNext();
    }
    assertEqual(logged.length, 1, "logged once");

    env.gesture("touchend");
    const lock = await env.grant();
    assertEqual(wakeLockHeld(), true, "held");
    for (let i = 0; i < 100; i++) env.gesture("touchend");
    assertEqual(env.requests.length, 0, "a tap with the lock held is nothing");
    lock.drop(); // by the browser, with the page shown
    env.gesture("touchend");
    assertEqual(env.requests.length, 1, "and one without it asks");
    await env.grant();

    wakeLockRelease("touch");
    env.gesture("touchend");
    assertEqual(env.requests.length, 0, "nor is one nothing needs it for");
  } finally {
    console.log = log;
  }
});

Deno.test("WakeLock: a tap while the refused request is in flight still counts", async () => {
  const env = makePlatform();
  const { log } = console;
  console.log = () => {};
  try {
    wakeLockHold("touch");
    env.gesture("touchend");
    assertEqual(env.requests.length, 1, "one at a time");
    await env.refuseNext();
    assertEqual(env.requests.length, 1, "asked again");
    await env.grant();
    assertEqual(wakeLockHeld(), true, "held");
    wakeLockRelease("touch");
  } finally {
    console.log = log;
  }
});

Deno.test("WakeLock: taps stop asking where the answer is always no", async () => {
  const env = makePlatform();
  const { log } = console;
  console.log = () => {};
  try {
    wakeLockHold("touch");
    await env.refuseNext();
    let asked = 0;
    for (let i = 0; i < 100; i++) {
      env.gesture("touchend");
      if (env.requests.length === 0) continue;
      asked++;
      await env.refuseNext();
    }
    assertEqual(asked, 20, "a few");

    env.setVisible(false);
    env.setVisible(true);
    await env.refuseNext();
    env.gesture("touchend");
    assertEqual(env.requests.length, 1, "shown again: taps ask again");
    await env.grant();
    wakeLockRelease("touch");
  } finally {
    console.log = log;
  }
});

Deno.test("WakeLock: drags the browser takes for no gesture don't use up the taps", async () => {
  const env = makePlatform();
  const { log } = console;
  const logged: unknown[][] = [];
  console.log = (...args: unknown[]) => logged.push(args);
  try {
    const userActivation = { isActive: false };
    env.nav.userActivation = userActivation;
    wakeLockHold("touch");
    await env.refuseNext();
    for (let i = 0; i < 50; i++) {
      env.gesture("touchend");
      assertEqual(env.requests.length, 1, "still asks");
      await env.refuseNext();
    }
    assertEqual(logged.length, 1, "logged once");

    userActivation.isActive = true;
    env.gesture("touchend");
    await env.grant();
    assertEqual(wakeLockHeld(), true, "the first real tap gets it");
    wakeLockRelease("touch");
  } finally {
    console.log = log;
  }
});
