// Tests for the host's backup frame driver (src/host_hidden.ts): which ticker
// runs, when its ticks run frames (a hidden tab, or a shown one whose
// animation loop stalls), the wake lock it holds while hosting, the flush on
// hide and the fallback to the page's timer.

import { assertEqual } from "./support/assert.js";
import {
  HOSTHIDDEN_BACK_MESSAGE,
  HostHidden_ChooseDriver,
  HostHidden_Driver,
  HostHidden_Init,
  HostHidden_IsHosting,
  HostHidden_ReturnMessage,
  HostHidden_SetHidden,
  HostHidden_SetHosting,
  HostHidden_TellJoiners,
  HOSTHIDDEN_TICK_MS,
  HOSTHIDDEN_WAKE_REASON,
  HOSTSTALL_IDLE_MS,
  HostStall_LoopFrame,
  HOSTSTALL_MIN_IDLE_MS,
  HostStall_New,
  HOSTSTALL_RECOVER_FRAMES,
  HOSTSTALL_RETRY_GAP_MS,
  HostStall_RetryDelay,
  HostStall_TickDue,
  HostStall_TickFrame,
} from "../src/platform/browser/host_hidden.ts";
import { dynres_state } from "../src/core/vid_dynres.ts";
import { sizebuf_t, SZ_Alloc } from "../src/core/common.ts";
import { svc_print } from "../src/games/quake/protocol.ts";
import { svs } from "../src/core/server/server.ts";
import {
  WakeLock_IsHeldFor,
  WakeLock_SetPlatform,
} from "../src/platform/browser/wake_lock.ts";

Deno.test("HostHidden_ChooseDriver: only a host needs a ticker", () => {
  assertEqual(HostHidden_ChooseDriver(false, true), "raf", "not hosting");
  assertEqual(HostHidden_ChooseDriver(false, false), "raf", "nor Worker");
  assertEqual(HostHidden_ChooseDriver(true, true), "worker", "host");
  assertEqual(HostHidden_ChooseDriver(true, false), "timer", "no Worker");
});

// A host on a fake clock: animation frames every rafMs (0: none), ticks every
// HOSTHIDDEN_TICK_MS plus the extra ones asked for, each frame taking
// frameMs. A tick or animation frame that falls due during a frame waits for
// it to end. Returns what ran, the game time Host_Frame would have counted
// (it clamps a frame to 100 ms) and the shortest idle time before a tick
// frame.
function simulate(st, { rafMs, frameMs = 5, from = 0, ms = 10000 }) {
  const end = from + ms;
  let raf = rafMs > 0 ? from + 1 : Infinity;
  let tick = from + HOSTHIDDEN_TICK_MS;
  const extra = []; // when the extra ticks are due, soonest first
  let free = from;
  let last = from;
  const out = { loop: 0, ticks: 0, game: 0, real: 0, idle: Infinity, end };
  const run = (start) => {
    const gap = start - last;
    out.game += Math.min(gap, 100);
    out.real += gap;
    last = start;
    free = start + frameMs;
    return free;
  };
  const nextExtra = () => extra[0] ?? Infinity;
  while (Math.min(raf, tick, nextExtra()) < end) {
    if (raf <= Math.min(tick, nextExtra())) {
      const start = Math.max(raf, free);
      HostStall_LoopFrame(st, start, run(start));
      out.loop++;
      // the next one is asked for once this one has run
      while (raf < free) raf += rafMs;
    } else {
      const start = Math.max(Math.min(tick, nextExtra()), free);
      if (nextExtra() < tick) extra.shift();
      else tick += HOSTHIDDEN_TICK_MS;
      const idle = start - st.frameEnd;
      if (HostStall_TickDue(st, start, false, false)) {
        out.idle = Math.min(out.idle, idle);
        HostStall_TickFrame(st, start, run(start));
        out.ticks++;
      } else {
        const delay = HostStall_RetryDelay(st, start);
        if (delay > 0) extra.push(start + delay);
        extra.sort((a, b) => a - b);
      }
    }
  }
  return out;
}

Deno.test("HostStall: a shown host with few animation frames keeps real time", () => {
  // none, 1, 2 (as measured), 4 and 9 a second, with some phase drift
  for (const rafMs of [0, 1003, 497, 251, 113]) {
    for (const frameMs of [1, 5, 9, 45, 60, 95]) {
      // not covered: a loop that is over 100 ms apart yet leaves the page idle
      // too briefly to be seen as stalled
      if (rafMs === 113 && frameMs > rafMs - 40) continue;
      const st = HostStall_New(0);
      // long frames can lose time once, as the stall is first seen
      const warm = simulate(st, { rafMs, frameMs, ms: 2000 });
      const out = simulate(st, { rafMs, frameMs, from: warm.end });
      const ratio = out.game / out.real;
      if (ratio < 0.999) {
        throw new Error(`rAF every ${rafMs} ms, ${frameMs} ms: ${ratio}`);
      }
      // about the tick's 20 a second, or as many as long frames allow,
      // never back to back
      const frames = out.loop + out.ticks;
      if (frames > 300) throw new Error("too many frames: " + frames);
      if (out.idle < HOSTSTALL_MIN_IDLE_MS) {
        throw new Error("tick frame after " + out.idle + " ms idle");
      }
    }
  }
});

Deno.test("HostStall: ticks run no frame beside a keeping-up animation loop", () => {
  // 120, 60 and 30 a second, and a slow machine that draws back to back:
  // its frames are long, but the loop is never left idle
  for (
    const [rafMs, frameMs] of [[8.3, 3], [16.7, 5], [33.3, 5], [66.7, 62]]
  ) {
    const out = simulate(HostStall_New(0), { rafMs, frameMs });
    assertEqual(out.ticks, 0, "tick frames at rAF " + rafMs);
  }
});

Deno.test("HostStall: the ticks stop once the animation loop is back", () => {
  const st = HostStall_New(0);
  const slow = simulate(st, { rafMs: 500 });
  assertEqual(st.stalled, true, "stalled");
  const back = simulate(st, { rafMs: 16.7, from: slow.end, ms: 1000 });
  assertEqual(st.stalled, false, "recovered");
  if (back.ticks > 3) throw new Error("ticks after recovery: " + back.ticks);

  // a slow machine's loop recovers too: tick frames aren't its lateness
  const heavy = HostStall_New(0);
  const gone = simulate(heavy, { rafMs: 0, frameMs: 30, ms: 1000 });
  simulate(heavy, { rafMs: 33.3, frameMs: 30, from: gone.end, ms: 1000 });
  assertEqual(heavy.stalled, false, "slow machine recovered");
});

Deno.test("HostStall: one late animation frame doesn't end a stall", () => {
  const st = HostStall_New(0);
  assertEqual(
    HostStall_TickDue(st, HOSTSTALL_IDLE_MS - 1, false, false),
    false,
    "not yet",
  );
  assertEqual(
    HostStall_TickDue(st, HOSTSTALL_IDLE_MS, false, false),
    true,
    "stalled",
  );
  let t = 100;
  for (let i = 1; i < HOSTSTALL_RECOVER_FRAMES; i++) {
    t += 10;
    HostStall_LoopFrame(st, t, t);
    assertEqual(st.stalled, true, "frame " + i);
  }
  HostStall_LoopFrame(st, t += 500, t); // late: the count starts again
  for (let i = 1; i <= HOSTSTALL_RECOVER_FRAMES; i++) {
    t += 10;
    HostStall_LoopFrame(st, t, t);
  }
  assertEqual(st.stalled, false, "recovered");
});

Deno.test("HostStall: queued ticks, hidden pages and WebXR", () => {
  const st = HostStall_New(0);
  HostStall_TickFrame(st, 100, 200); // a long frame
  assertEqual(
    HostStall_TickDue(st, 200 + HOSTSTALL_MIN_IDLE_MS - 1, false, false),
    false,
    "a tick queued behind it",
  );
  assertEqual(
    HostStall_TickDue(st, 200 + HOSTSTALL_MIN_IDLE_MS, false, false),
    true,
    "the next one",
  );
  assertEqual(HostStall_TickDue(st, 200, true, false), true, "hidden: all");
  // one more tick is asked for after a dropped one, once for each frame
  st.asked = false;
  assertEqual(
    HostStall_RetryDelay(st, 201),
    HOSTSTALL_MIN_IDLE_MS,
    "overdue",
  );
  assertEqual(HostStall_RetryDelay(st, 201), 0, "already asked");
  HostStall_TickFrame(st, 300, 345);
  assertEqual(
    HostStall_RetryDelay(st, 346),
    HOSTSTALL_RETRY_GAP_MS - 46,
    "timed from the frame's start",
  );
  assertEqual(HostStall_RetryDelay(HostStall_New(0), 1), 0, "not stalled");
  assertEqual(HostStall_TickDue(st, 5000, false, true), false, "WebXR");
  assertEqual(HostStall_TickDue(st, 5000, true, true), false, "hidden, XR");
});

Deno.test("HostHidden_ReturnMessage: seconds away, and the slow fallback", () => {
  assertEqual(
    HostHidden_ReturnMessage(12400, "worker"),
    "This tab was in the background for 12 s\n",
    "worker",
  );
  const slow = HostHidden_ReturnMessage(3000, "timer");
  if (!slow.includes("one frame a second")) {
    throw new Error("timer fallback is named: " + slow);
  }
  assertEqual(
    HostHidden_ReturnMessage(-5, "raf"),
    "This tab was in the background for 0 s\n",
    "clamped",
  );
});

Deno.test("HostHidden: hosting holds the wake lock and drives hidden frames", async () => {
  WakeLock_SetPlatform(null, null);
  const frames = [];
  const loopFrame = HostHidden_Init((t) => {
    frames.push(t);
    dynres_state.last = t / 1000; // as a rendered frame samples
  });
  // an animation loop that keeps up, for ms
  const animate = async (ms) => {
    const until = performance.now() + ms;
    let ran = 0;
    while (performance.now() < until) {
      loopFrame(performance.now());
      ran++;
      await new Promise((r) => setTimeout(r, 5));
    }
    return ran;
  };

  // Deno has no classic Worker, so the hidden driver falls back to the
  // page's timer here (the browser path is checked by hand)
  const log = console.log;
  console.log = () => {};
  try {
    HostHidden_SetHidden(true);
    assertEqual(HostHidden_Driver(), "raf", "hidden, not hosting");
    assertEqual(frames.length, 0, "no flush without a room");
    HostHidden_SetHidden(false);
    await new Promise((r) => setTimeout(r, HOSTHIDDEN_TICK_MS * 3));
    assertEqual(frames.length, 0, "no ticks without a room");

    HostHidden_SetHosting(true);
    assertEqual(HostHidden_IsHosting(), true, "hosting");
    assertEqual(
      WakeLock_IsHeldFor(HOSTHIDDEN_WAKE_REASON),
      true,
      "wake lock reason",
    );
    const driver = HostHidden_Driver();
    if (driver !== "worker" && driver !== "timer") {
      throw new Error("a host has a ticker: " + driver);
    }

    // shown with no animation frames, the ticks run them
    dynres_state.level = 0;
    dynres_state.vsync = Infinity;
    // waits for two ticks, however late a loaded machine runs them
    const until = performance.now() + 2000;
    while (frames.length < 2 && performance.now() < until) {
      await new Promise((r) => setTimeout(r, HOSTHIDDEN_TICK_MS));
    }
    if (frames.length < 2) {
      throw new Error("stalled loop, ticks ran frames: " + frames.length);
    }
    assertEqual(dynres_state.last, 0, "vid_dynres doesn't time tick frames");
    // beside a loop that keeps up, they stop
    await animate(HOSTHIDDEN_TICK_MS * 2);
    let before = frames.length;
    let ran = await animate(HOSTHIDDEN_TICK_MS * 4);
    // (allow one for a late timer on a loaded machine)
    if (frames.length - before > ran + 1) {
      throw new Error(`ticks beside the loop: ${frames.length - before - ran}`);
    }

    before = frames.length;
    HostHidden_SetHidden(true);
    assertEqual(
      frames.length,
      before + 1,
      "one frame at once, to send the notice",
    );

    await new Promise((r) => setTimeout(r, HOSTHIDDEN_TICK_MS * 3));
    if (frames.length < before + 2) {
      throw new Error("ticks ran frames: " + (frames.length - before));
    }
    for (let i = 1; i < frames.length; i++) {
      if (frames[i] < frames[i - 1]) throw new Error("timestamps go back");
    }

    HostHidden_SetHidden(false);
    before = frames.length;
    ran = await animate(HOSTHIDDEN_TICK_MS * 4);
    if (frames.length - before > ran + 1) {
      throw new Error(`ticks once shown: ${frames.length - before - ran}`);
    }

    // a room that ends while hidden stops the driver and the lock
    HostHidden_SetHidden(true);
    HostHidden_SetHosting(false);
    assertEqual(HostHidden_Driver(), "raf", "room ended");
    before = frames.length;
    await new Promise((r) => setTimeout(r, HOSTHIDDEN_TICK_MS * 3));
    assertEqual(frames.length, before, "no ticks once the room ends");
    assertEqual(
      WakeLock_IsHeldFor(HOSTHIDDEN_WAKE_REASON),
      false,
      "lock released",
    );

    // a room listed while hidden starts the driver, and the return is told
    // to the joiners as for a hide while hosting
    const joiner = {
      active: true,
      spawned: true,
      netconnection: { driver: 2 },
    };
    joiner.message = new sizebuf_t();
    SZ_Alloc(joiner.message, 64);
    const saved = { maxclients: svs.maxclients, clients: svs.clients };
    svs.maxclients = 1;
    svs.clients = [joiner];
    try {
      HostHidden_SetHosting(true);
      const late = HostHidden_Driver();
      if (late !== "worker" && late !== "timer") {
        throw new Error("room listed while hidden has a driver: " + late);
      }
      HostHidden_SetHidden(false);
      const told = new TextDecoder().decode(
        joiner.message.data.subarray(1, joiner.message.cursize - 1),
      );
      assertEqual(told, HOSTHIDDEN_BACK_MESSAGE, "joiner told of the return");
    } finally {
      svs.maxclients = saved.maxclients;
      svs.clients = saved.clients;
    }
  } finally {
    HostHidden_SetHosting(false);
    HostHidden_SetHidden(false);
    console.log = log;
  }
});

Deno.test("HostHidden_TellJoiners: spawned remote clients only", () => {
  const make = (active, spawned, driver) => {
    const message = new sizebuf_t();
    SZ_Alloc(message, 64);
    return {
      active,
      spawned,
      netconnection: driver === null ? null : { driver },
      message,
    };
  };
  const clients = [
    make(true, true, 0), // the host's own player (loopback)
    make(true, true, 2), // a joiner
    make(true, false, 2), // still connecting
    make(false, false, null),
  ];
  const saved = { maxclients: svs.maxclients, clients: svs.clients };
  svs.maxclients = clients.length;
  svs.clients = clients;
  try {
    assertEqual(HostHidden_TellJoiners("away\n"), 1, "one told");
    assertEqual(clients[0].message.cursize, 0, "not the host");
    assertEqual(clients[1].message.data[0], svc_print, "svc_print");
    assertEqual(
      new TextDecoder().decode(
        clients[1].message.data.subarray(1, clients[1].message.cursize - 1),
      ),
      "away\n",
      "the text",
    );
    assertEqual(clients[2].message.cursize, 0, "not before spawn");
  } finally {
    svs.maxclients = saved.maxclients;
    svs.clients = saved.clients;
  }
});
