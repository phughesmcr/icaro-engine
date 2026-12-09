// Web-only developer tool, no Quake equivalent: preloaded into the room of the
// netplay harness (tools/netplay/room.ts) and of the load bench
// (tools/room/room_bench.js) with deno run --preload. It times each server
// frame and reads the process's CPU time and memory: SIGUSR1 starts a window,
// SIGUSR2 ends it and prints one "@room {json}" line on stdout. Not used by the
// game.

import process from "node:process";
import { Sys_SetRandomSeed } from "../../src/platform/sys.ts";

/** The line prefix of the report: the room's console shares the pipe */
export const ROOM_PREFIX = "@room ";

export interface netplay_room_stats_t {
  /** The window's length, wall clock */
  seconds: number;
  /** Server frames in the window */
  ticks: number;
  /** The whole process's CPU time in the window, user plus system */
  cpuMs: number;
  /** Wall time inside the server frame */
  tickMeanMs: number;
  tickP95Ms: number;
  tickP99Ms: number;
  tickMaxMs: number;
  /** When the server loop started, since the preload ran, and memory then */
  initMs: number;
  init: Deno.MemoryUsage;
  /** Memory at the end of the window */
  memory: Deno.MemoryUsage;
  /** The largest seen since the loop started, sampled each second */
  peakRss: number;
  /**
   * The largest heapTotal plus external: what a Workers isolate would count,
   * the JS heap plus ArrayBuffers and other off-heap allocations
   */
  peakIsolate: number;
  /**
   * Sounds and temp entities QuakeC wrote to sv.datagram in the window, which
   * every client's datagram carries unless choked: its sound() calls, and its
   * WriteByte(MSG_BROADCAST, SVC_TEMPENTITY). The engine's own water splashes
   * (sv_phys.ts) are not counted.
   */
  sounds: number;
  tempents: number;
}

const SVC_TEMPENTITY = 23; // protocol_defs.ts svc_temp_entity

/**
 * Counts what the sound and WriteByte builtins add to sv.datagram, by
 * wrapping them in the server VM's builtin table. The engine modules are
 * imported once the room is running, so the preload doesn't evaluate them
 * ahead of game_server.ts.
 */
async function countEvents(counts: { sounds: number; tempents: number }) {
  const { sv } = await import("../../src/core/server/server.ts");
  const { sv_qcvm } = await import("../../src/core/progs/progs_state.ts");
  const table = sv_qcvm.pr_builtins;
  for (let i = 0; i < table.length; i++) {
    const builtin = table[i];
    if (builtin?.name === "PF_sound") {
      table[i] = () => {
        const before = sv.datagram.cursize;
        builtin();
        if (sv.datagram.cursize > before) counts.sounds++;
      };
    } else if (builtin?.name === "PF_WriteByte") {
      table[i] = () => {
        const before = sv.datagram.cursize;
        builtin();
        const after = sv.datagram.cursize;
        if (
          after === before + 1 && sv.datagram.data[before] === SVC_TEMPENTITY
        ) counts.tempents++;
      };
    }
  }
}

/**
 * Wraps setInterval so that the server loop, the interval at -ticrate (or
 * sys_ticrate's default 50 ms), is timed. The signal listeners go in with it:
 * at the top level they would keep --preload from ending.
 */
function install() {
  const at = Deno.args.indexOf("-ticrate");
  const period = at === -1 ? 50 : Number(Deno.args[at + 1]) * 1000;
  const native = globalThis.setInterval;
  const loaded = performance.now();
  const durations: number[] = [];
  let initMs = 0;
  let init: Deno.MemoryUsage;
  let peakRss = 0;
  let peakIsolate = 0;
  let start = 0;
  let cpu = process.cpuUsage();
  const events = { sounds: 0, tempents: 0 };
  let counting: Promise<void> | null = null;

  const memory = () => {
    const m = Deno.memoryUsage();
    peakRss = Math.max(peakRss, m.rss);
    peakIsolate = Math.max(peakIsolate, m.heapTotal + m.external);
    return m;
  };
  const begin = async () => {
    counting ??= countEvents(events);
    await counting;
    durations.length = 0;
    events.sounds = 0;
    events.tempents = 0;
    start = performance.now();
    cpu = process.cpuUsage();
  };
  const end = () => {
    const used = process.cpuUsage(cpu);
    const now = memory();
    const sorted = durations.slice().sort((a, b) => a - b);
    const rank = (q: number) =>
      sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
    const stats: netplay_room_stats_t = {
      seconds: (performance.now() - start) / 1000,
      ticks: sorted.length,
      cpuMs: (used.user + used.system) / 1000,
      tickMeanMs: sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1),
      tickP95Ms: rank(0.95),
      tickP99Ms: rank(0.99),
      tickMaxMs: rank(1),
      initMs,
      init,
      memory: now,
      peakRss,
      peakIsolate,
      sounds: events.sounds,
      tempents: events.tempents,
    };
    const line = ROOM_PREFIX + JSON.stringify(stats) + "\n";
    Deno.stdout.writeSync(new TextEncoder().encode(line));
  };

  globalThis.setInterval = ((
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    if (ms !== period) return native(fn, ms, ...args);
    Deno.addSignalListener("SIGUSR1", begin);
    Deno.addSignalListener("SIGUSR2", end);
    initMs = Math.round(performance.now() - loaded);
    init = memory();
    native(memory, 1000);
    return native(() => {
      const before = performance.now();
      fn(...args);
      durations.push(performance.now() - before);
    }, ms);
  }) as typeof setInterval;
}

/**
 * Seeds the room's gameplay randomness (Sys_Random: QuakeC random(), which
 * picks deathmatch spawn points) when it is started with -netplayseed, so two
 * runs of a script put the same clients on the same spawn points. game_server.ts
 * ignores the argument.
 */
function seedRandom() {
  const at = Deno.args.indexOf("-netplayseed");
  if (at !== -1) Sys_SetRandomSeed(Number(Deno.args[at + 1]));
}

// Only as a preload: room.ts imports the types and the prefix
if (Deno.mainModule.endsWith("/server/game_server.ts")) {
  seedRandom();
  install();
}
