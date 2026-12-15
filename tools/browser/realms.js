// perf.js's server Worker passes (PERF_SERVERS), for stage 4 of the structure migration
// (docs/design/stage-4-separate-realms.md, "Latency and frame budget"). Three
// probes, none of which needs a hook in src/:
//
// - roundTrip (runs in the page): time from a move to the first page frame
//   whose client state reflects the server's reply, split by tickProbeInit's
//   record of the Worker's ticks;
// - workerHeaps: the JS heap of each dedicated Worker, over CDP;
// - autosaveProbeInit, hideAutosave and closeAutosave: whether the autosave
//   on hiding and on closing the page lands, and how long it takes.
//
// See README.md, "The server Worker". The "in thread" cases below are how a
// checkout from before the in-thread server was removed measures.

/**
 * An init script: records when the page posts the server Worker its `tick`
 * (src/host/server_worker_link.ts sendTick, through MessagePort.postMessage)
 * and when the Worker's `tock` arrives (the port's onmessage), in two rings of
 * performance.now() times. One tick is in flight at a time, so the nth tock
 * answers the nth tick. Nothing is recorded with the server in thread.
 */
export function tickProbeInit() {
  const N = 8192;
  const probe = {
    N,
    ticks: new Float64Array(N),
    tocks: new Float64Array(N),
    nTick: 0,
    nTock: 0,
  };
  globalThis.__perfTicks = probe;
  const post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, ...rest) {
    if (
      message !== null && typeof message === "object" && message.t === "tick"
    ) {
      probe.ticks[probe.nTick++ % N] = performance.now();
    }
    return post.call(this, message, ...rest);
  };
  const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
  Object.defineProperty(MessagePort.prototype, "onmessage", {
    configurable: true,
    enumerable: d.enumerable,
    get() {
      return d.get.call(this);
    },
    set(handler) {
      d.set.call(
        this,
        typeof handler !== "function" ? handler : function (event) {
          const data = event.data;
          if (data !== null && typeof data === "object" && data.t === "tock") {
            probe.tocks[probe.nTock++ % N] = performance.now();
          }
          return handler.call(this, event);
        },
      );
    },
  });
}

/**
 * Runs in the page: `samples` jumps, each timed from the move to the reply.
 *
 * Each sample waits until the player stands on the ground with no vertical
 * velocity for 10 page frames (both as the client last heard from the server).
 * With `settle` "spread" (the default) it then keeps drawing frames for a
 * further fraction of the 72 Hz tick interval, a different one each sample
 * (the sample's index times the golden ratio, mod 1), so t0 falls evenly over
 * the interval. With "frames" it doesn't: t0 then comes a fixed number of
 * frames after the frame that read a tick's reply, so its place between ticks
 * depends on the frame time and on which frame reads the reply, and its wait
 * for the next tick is nearly the same every sample (the uncapped figures in
 * docs/perf/perf-realms-2026-12.md). In a requestAnimationFrame callback that
 * runs after the engine's (registered later in the same frame), it takes
 * t0 = performance.now() and queues `+jump` with Cbuf_AddText. The next host
 * frame runs the command, and the next frame that runs a server tick sends the
 * move with the jump button. t1 is performance.now() in the first such
 * callback after the client's cl.mvelocity[0][2] (the velocity in the server's
 * svc_clientdata) reads over 100 (a jump adds 270): the end of the page frame
 * that read the reply and drew it. `ms` is t1 - t0 and `frames` the page
 * frames from t0 to t1. In thread the listen frame sends the move, runs the
 * server and reads the reply in one host frame; with a Worker the page sends
 * the move and the tick, and reads the reply in a later frame. Both wait for
 * the next 72 Hz tick.
 *
 * `fromTick` is t1 minus the start (requestAnimationFrame time) of the frame
 * that sent the move: the round trip without the wait for the tick, which
 * doesn't depend on where t0 falls between ticks. `phase` is where it falls:
 * t0 minus the start of the last frame before t0 that sent a tick. In thread
 * a frame that sent a tick is one that read a new server message
 * (cl.mtime[0]); with a Worker it is the frame that posted the `tick`
 * (tickProbeInit's ring, which stays empty in thread).
 *
 * The view turns as on the spin path (one revolution every `rev` frames), so
 * the page draws what it draws there. `spurious` counts the settle frames whose
 * vertical velocity rose with no jump held (a rocket's push, on the combat
 * path) after the landing: a sample may then be early, so read the combat figures with that.
 * A sample with no reply within 2 s is a miss.
 *
 * With a Worker, tickProbeInit's rings split each sample: `toTick` from t0 to
 * the first tick posted after it (the page posts one only on a frame that
 * runs a tick, and only once the last tock is back), `turnaround` from that
 * tick to its tock, and `toRead` from the tock to t1. `tickGaps` are the
 * intervals between ticks posted during the pass.
 */
export async function roundTrip({ samples, yaw0, rev, settle = "spread" }) {
  const cl = globalThis.cl;
  const addText = globalThis.Cbuf_AddText;
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  let turn = 0;
  const spinView = () => {
    turn++;
    cl.viewangles[0] = 0;
    cl.viewangles[1] = yaw0 + 360 * (turn % rev) / rev;
  };
  const ticks = globalThis.__perfTicks ?? null;
  const tick0 = ticks !== null ? ticks.nTick : 0;
  const split = { toTick: [], turnaround: [], toRead: [] };
  const ms = [];
  const frames = [];
  const stamps = [];
  let misses = 0;
  let spurious = 0;
  let last = -1;
  const stamp = (t) => {
    if (last >= 0) stamps.push(t - last);
    last = t;
  };
  const tickMs = 1000 / 72;
  const fromTick = [];
  const phase = [];
  // the start times of the last frames drawn, to find the frame that posted
  // a Worker tick
  const recent = new Float64Array(256);
  let nRecent = 0;
  // in thread: the start of the last frame that read a new server message,
  // which is a frame that ran a tick
  let mtime = cl.mtime[0];
  let tickFrame = -1;
  const step = async () => {
    const ts = await frame();
    stamp(ts);
    spinView();
    recent[nRecent++ % recent.length] = ts;
    if (cl.mtime[0] !== mtime) {
      mtime = cl.mtime[0];
      tickFrame = ts;
    }
    return ts;
  };
  // the start of the frame drawn last at or before time t, or -1
  const frameAt = (t) => {
    const oldest = Math.max(0, nRecent - recent.length);
    for (let i = nRecent - 1; i >= oldest; i--) {
      const ts = recent[i % recent.length];
      if (ts <= t) return ts;
    }
    return -1;
  };
  addText("-jump\n");
  while (ms.length < samples && misses < 5) {
    let still = 0;
    let landed = false;
    for (let f = 0; still < 10 && f < 600; f++) {
      await step();
      const vz = cl.mvelocity[0][2];
      // after the landing, a rise with no jump held
      if (landed && vz > 100) spurious++;
      still = cl.onground === true && vz === 0 ? still + 1 : 0;
      if (still > 0) landed = true;
    }
    if (settle === "spread") {
      const u = ((ms.length + misses) * 0.6180339887498949) % 1;
      const until = performance.now() + u * tickMs;
      while (performance.now() < until) await step();
    }
    const t0 = performance.now();
    const k = ticks !== null ? ticks.nTick : 0;
    // tickProbeInit runs in thread too, but records no tick there
    const worker = ticks !== null && k > 0;
    const lastTick = worker ?
      frameAt(ticks.ticks[(k - 1) % ticks.N]) :
      tickFrame;
    addText("+jump\n");
    let t1 = -1;
    let t1Frame = -1;
    let n = 0;
    while (performance.now() - t0 < 2000) {
      const ts = await step();
      n++;
      if (cl.mvelocity[0][2] > 100) {
        t1 = performance.now();
        t1Frame = ts;
        break;
      }
    }
    addText("-jump\n");
    if (t1 < 0) {
      misses++;
      continue;
    }
    ms.push(t1 - t0);
    frames.push(n);
    const moveFrame = !worker ?
      t1Frame :
      ticks.nTick > k ?
      frameAt(ticks.ticks[k % ticks.N]) :
      -1;
    fromTick.push(moveFrame >= 0 ? t1 - moveFrame : null);
    phase.push(lastTick >= 0 ? t0 - lastTick : null);
    if (ticks !== null && ticks.nTock > k) {
      const tick = ticks.ticks[k % ticks.N];
      const tock = ticks.tocks[k % ticks.N];
      split.toTick.push(tick - t0);
      split.turnaround.push(tock - tick);
      split.toRead.push(t1 - tock);
    }
  }
  cl.viewangles[1] = yaw0;
  const tickGaps = [];
  if (ticks !== null) {
    const first = Math.max(tick0 + 1, ticks.nTick - ticks.N + 1);
    for (let i = first; i < ticks.nTick; i++) {
      tickGaps.push(ticks.ticks[i % ticks.N] - ticks.ticks[(i - 1) % ticks.N]);
    }
  }
  return {
    ms,
    frames,
    stamps,
    misses,
    spurious,
    settle,
    fromTick,
    phase,
    split: ticks !== null && tickGaps.length > 0 ? split : null,
    tickGaps,
  };
}

const round = (x, places = 2) => {
  const k = 10 ** places;
  return Math.round(x * k) / k;
};

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}

/** roundTrip's samples as median, p95 and so on. */
export function roundTripStats(run) {
  if (run.ms.length === 0) {
    return { samples: 0, misses: run.misses, spurious: run.spurious };
  }
  const ms = [...run.ms].sort((a, b) => a - b);
  const frames = [...run.frames].sort((a, b) => a - b);
  const page = [...run.stamps].sort((a, b) => a - b);
  return {
    samples: ms.length,
    medianMs: round(quantile(ms, 0.5)),
    p95Ms: round(quantile(ms, 0.95)),
    worstMs: round(ms[ms.length - 1]),
    meanMs: round(ms.reduce((a, b) => a + b, 0) / ms.length),
    medianFrames: quantile(frames, 0.5),
    p95Frames: quantile(frames, 0.95),
    pageFrameMedianMs: page.length > 0 ? round(quantile(page, 0.5)) : null,
    misses: run.misses,
    spurious: run.spurious,
    settle: run.settle,
    // the round trip from the start of the frame that sent the move
    tickToReply: (() => {
      const s = run.fromTick.filter((x) => x !== null).sort((a, b) => a - b);
      return s.length === 0 ? null : {
        medianMs: round(quantile(s, 0.5)),
        p95Ms: round(quantile(s, 0.95)),
      };
    })(),
    // the Worker's share of each sample (medians and p95s), and its ticks
    split: run.split === null ? null : Object.fromEntries(
      Object.entries(run.split).map(([k, xs]) => {
        const s = [...xs].sort((a, b) => a - b);
        return [k, {
          medianMs: round(quantile(s, 0.5)),
          p95Ms: round(quantile(s, 0.95)),
        }];
      }),
    ),
    ticks: run.tickGaps.length === 0 ? null : (() => {
      const s = [...run.tickGaps].sort((a, b) => a - b);
      return {
        count: s.length,
        medianGapMs: round(quantile(s, 0.5)),
        p95GapMs: round(quantile(s, 0.95)),
        // over 1.5 of the 72 Hz interval: a tick frame passed with the last
        // tock not back, or the page drew no frame then
        late: s.filter((x) => x > 1.5 * 1000 / 72).length,
      };
    })(),
    // every sample, in order, so rounds can be pooled (perf_compare.js)
    samplesMs: run.ms.map((x) => round(x)),
    // and each sample's tick to reply, and where its t0 fell after a tick
    tickToReplyMs: run.fromTick.map((x) => x === null ? null : round(x)),
    phaseMs: run.phase.map((x) => x === null ? null : round(x)),
  };
}

/**
 * Attaches to the page's dedicated Workers through `cdp` (the page's CDP
 * session), without flattening, so Playwright's own sessions are untouched.
 * Call before the navigation. heaps() forces a full GC in each and returns
 * [{ url, usedMB, totalMB, backingStorageMB?, embedderMB? }]
 * (Runtime.getHeapUsage: usedMB is the V8 heap, and ArrayBuffer contents such
 * as the paks are outside it; backingStorageMB counts those where Chrome
 * reports it).
 */
export async function workerHeaps(cdp) {
  const sessions = new Map();
  const pending = new Map();
  let nextId = 1;
  cdp.on("Target.attachedToTarget", (e) => {
    if (e.targetInfo.type === "worker") {
      sessions.set(e.sessionId, e.targetInfo.url);
    }
  });
  cdp.on("Target.detachedFromTarget", (e) => sessions.delete(e.sessionId));
  cdp.on("Target.receivedMessageFromTarget", (e) => {
    const message = JSON.parse(e.message);
    const waiting = pending.get(message.id);
    if (waiting === undefined) return;
    pending.delete(message.id);
    if (message.error !== undefined) {
      waiting.reject(new Error(message.error.message));
    } else waiting.resolve(message.result);
  });
  await cdp.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });
  const send = (sessionId, method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      }).catch((e) => {
        pending.delete(id);
        reject(e);
      });
    });
  return {
    async heaps() {
      const out = [];
      for (const [sessionId, url] of sessions) {
        try {
          await send(sessionId, "HeapProfiler.collectGarbage");
          const use = await send(sessionId, "Runtime.getHeapUsage");
          out.push({
            url: url.replace(/^[a-z]+:\/\/[^/]+/, "").replace(/\?.*$/, ""),
            usedMB: round(use.usedSize / 1048576, 1),
            totalMB: round(use.totalSize / 1048576, 1),
            ...heapExtras(use),
          });
        } catch (e) {
          out.push({ url, error: e.message });
        }
      }
      return out;
    },
  };
}

/**
 * Runtime.getHeapUsage's newer fields where this Chrome has them:
 * ArrayBuffer backing stores (the paks' bytes) and the embedder's heap.
 */
function heapExtras(use) {
  const out = {};
  if (typeof use.backingStorageSize === "number") {
    out.backingStorageMB = round(use.backingStorageSize / 1048576, 1);
  }
  if (typeof use.embedderHeapUsedSize === "number") {
    out.embedderMB = round(use.embedderHeapUsedSize / 1048576, 1);
  }
  return out;
}

/** The page's own Runtime.getHeapUsage, after a full GC, in MB. */
export async function pageHeapUsage(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  const use = await cdp.send("Runtime.getHeapUsage");
  return {
    usedMB: round(use.usedSize / 1048576, 1),
    totalMB: round(use.totalSize / 1048576, 1),
    ...heapExtras(use),
  };
}

/** The server Worker's entry among workerHeaps' (its script names it). */
export function serverWorkerHeap(heaps) {
  return heaps.find((h) => /server_worker/.test(h.url)) ?? null;
}

// The page's autosave slot and the record that offers it
// (src/platform/browser/autosave.ts)
const KEYS = {
  slotKey: "quake_save_autosave",
  metaKey: "quake_autosave_meta",
  probeKey: "__perf_autosave_probe",
};

/**
 * An init script (page.addInitScript, so it runs before the engine registers
 * its listeners): capture listeners take the time of visibilitychange (hidden)
 * and pagehide before the engine's, bubbling ones (added when armed, after the
 * engine's) the time after them, and a
 * wrapper on Storage.prototype.setItem the time the slot and the record are
 * written. They record only once armAutosaveProbe has armed them. On pagehide
 * the times go into localStorage under probeKey, as the page can't be asked
 * afterwards.
 */
export function autosaveProbeInit({ slotKey, metaKey, probeKey }) {
  globalThis.__perfAutosave = null;
  const setItem = Storage.prototype.setItem;
  globalThis.__perfSetItem = setItem;
  Storage.prototype.setItem = function (key, value) {
    const p = globalThis.__perfAutosave;
    if (p !== null) {
      if (key === slotKey && p.slotAt === null) p.slotAt = performance.now();
      // the event's own record names an older save; the slot's follows the slot
      if (key === metaKey && (p.metaAt === null || p.slotAt !== null)) {
        p.metaAt = performance.now();
      }
    }
    return setItem.call(this, key, value);
  };
  const hidden = () => document.visibilityState === "hidden";
  const first = (name) => () => {
    const p = globalThis.__perfAutosave;
    if (p !== null && p[name] === null) p[name] = performance.now();
  };
  const hiddenAt = first("hiddenAt");
  const afterHiddenAt = first("afterHiddenAt");
  document.addEventListener("visibilitychange", () => {
    if (hidden()) hiddenAt();
  }, true);
  // armAutosaveProbe adds these, after the engine has added its own
  globalThis.__perfAfterListeners = () => {
    document.addEventListener("visibilitychange", () => {
      if (hidden()) afterHiddenAt();
    });
    addEventListener("pagehide", () => {
      const p = globalThis.__perfAutosave;
      if (p === null) return;
      p.afterPagehideAt = performance.now();
      setItem.call(localStorage, probeKey, JSON.stringify(p));
    });
    globalThis.__perfAfterListeners = null;
  };
  addEventListener("pagehide", (e) => {
    const p = globalThis.__perfAutosave;
    if (p === null) return;
    p.pagehideAt = performance.now();
    p.persisted = e.persisted;
  }, true);
}

/**
 * Runs in the page: detaches the agent (an agent-driven page doesn't autosave,
 * src/platform/browser/web_input.ts handlePageHide), removes the record, and
 * the slot unless keepSlot (closing falls back on a save already stored), and arms autosaveProbeInit's listeners (adding the bubbling ones
 * the first time).
 */
function armAutosaveProbe({ slotKey, metaKey, probeKey, keepSlot = false }) {
  globalThis.icaro.detach();
  if (globalThis.__perfAfterListeners !== null) {
    globalThis.__perfAfterListeners();
  }
  if (keepSlot === false) localStorage.removeItem(slotKey);
  localStorage.removeItem(metaKey);
  localStorage.removeItem(probeKey);
  globalThis.__perfAutosave = {
    hiddenAt: null,
    afterHiddenAt: null,
    pagehideAt: null,
    afterPagehideAt: null,
    persisted: null,
    slotAt: null,
    metaAt: null,
  };
}

/**
 * The probe's times from the first event, ms. On closing, pagehide comes
 * before visibilitychange (HTML's "unload a document").
 */
function relative(p) {
  const events = [p.hiddenAt, p.pagehideAt].filter((t) => t !== null);
  const from = events.length > 0 ? Math.min(...events) : null;
  const at = (t) => t === null || from === null ? null : round(t - from);
  const after = p.afterHiddenAt ?? p.afterPagehideAt;
  return {
    // the engine's listeners: the synchronous part of the save
    inEventMs: at(after),
    slotMs: at(p.slotAt),
    metaMs: at(p.metaAt),
  };
}

// Runs in the page: hidden as far as the engine's listeners can tell
function fakeHide(state) {
  if (state === "hidden") {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
  } else delete document.visibilityState;
  document.dispatchEvent(new Event("visibilitychange"));
}

/**
 * Hides the page, waits up to 5 s for the autosave record, then shows the page
 * again. Returns { hidden (the event reached the probe), landed (slot and
 * record written), inEventMs (the engine's listeners: the synchronous part),
 * slotMs and metaMs (from the event to each write) }.
 *
 * Under Playwright no page ever becomes hidden: minimizing the desktop window,
 * switching tabs over CDP, and on a phone a new tab or the Home key all leave
 * visibilityState "visible". So visibilityState is overridden and
 * visibilitychange dispatched: the engine runs its hide code, but frames keep
 * coming, where a real hide stops them.
 */
export async function hideAutosave(page) {
  await page.evaluate(armAutosaveProbe, KEYS);
  await page.evaluate(fakeHide, "hidden");
  try {
    const start = Date.now();
    let p = null;
    while (Date.now() - start < 5000) {
      p = await page.evaluate(() => ({ ...globalThis.__perfAutosave }));
      if (p.slotAt !== null && p.metaAt >= p.slotAt) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    return {
      hidden: p.hiddenAt !== null,
      landed: p.slotAt !== null && p.metaAt >= p.slotAt,
      ...relative(p),
    };
  } finally {
    await page.evaluate(fakeHide, "visible");
  }
}

/**
 * Closes the page with `close` (perf.js's closePage: Playwright's page.close,
 * which runs pagehide and visibilitychange), waits a second, then reads the
 * origin's storage from a new page on the same origin (the web manifest, so no
 * engine starts): whether the record was written and the save it names is
 * stored (`offers`, its slot), and the times pagehide's listener saved. `reader` is called with that page and closes it.
 */
export async function closeAutosave(page, context, origin, close, reader) {
  await page.evaluate(armAutosaveProbe, { ...KEYS, keepSlot: true });
  await close();
  // a Worker that outlives the page a little could still answer
  await new Promise((r) => setTimeout(r, 1000));
  const view = await context.newPage();
  await view.goto(`${origin}/manifest.webmanifest`);
  const stored = await view.evaluate(({ metaKey, probeKey }) => {
    const meta = JSON.parse(localStorage.getItem(metaKey));
    const slot = meta?.slot ?? null;
    const held = slot !== null &&
      localStorage.getItem("quake_save_" + slot) !== null;
    return {
      offers: held ? slot : null,
      probe: localStorage.getItem(probeKey),
    };
  }, KEYS);
  await reader(view);
  const p = stored.probe !== null ? JSON.parse(stored.probe) : null;
  return {
    pagehide: p !== null,
    persisted: p?.persisted ?? null,
    landed: stored.offers !== null,
    offers: stored.offers,
    ...(p !== null ?
      relative(p) :
      { inEventMs: null, slotMs: null, metaMs: null }),
  };
}

export { KEYS as AUTOSAVE_KEYS };
