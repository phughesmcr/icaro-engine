// Web-only developer tool, no Quake equivalent: preloaded into the room of the
// netplay harness (tools/netplay/room.ts) and of the load bench
// (tools/room/room_bench.js) with deno run --preload. It times each server
// tick and reads the process's CPU time and memory: SIGUSR1 starts a window,
// SIGUSR2 ends it and prints one "@room {json}" line on stdout. Not used by the
// game.

import process from "node:process";
import { Sys_SetRandomSeed } from "../../src/platform/sys.ts";

/** The line prefix of the report: the room's console shares the pipe */
export const ROOM_PREFIX = "@room ";

export interface netplay_room_stats_t {
  /** The window's length, wall clock */
  seconds: number;
  /** Server ticks in the window */
  ticks: number;
  /** The whole process's CPU time in the window, user plus system */
  cpuMs: number;
  /** Wall time inside a server tick */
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
}

/**
 * Puts in the timer that server/game_server.ts runs each tick through
 * (__ICARO_ROOM_TICK). The signal listeners go in when the server loop starts:
 * at the top level they would keep --preload from ending.
 */
function install() {
  const loaded = performance.now();
  const durations: number[] = [];
  let initMs = 0;
  let init: Deno.MemoryUsage;
  let peakRss = 0;
  let peakIsolate = 0;
  let start = 0;
  let cpu = process.cpuUsage();

  const memory = () => {
    const m = Deno.memoryUsage();
    peakRss = Math.max(peakRss, m.rss);
    peakIsolate = Math.max(peakIsolate, m.heapTotal + m.external);
    return m;
  };
  const begin = () => {
    durations.length = 0;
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
    };
    const line = ROOM_PREFIX + JSON.stringify(stats) + "\n";
    Deno.stdout.writeSync(new TextEncoder().encode(line));
  };

  const timer = (run: () => boolean) => {
    Deno.addSignalListener("SIGUSR1", begin);
    Deno.addSignalListener("SIGUSR2", end);
    initMs = Math.round(performance.now() - loaded);
    init = memory();
    setInterval(memory, 1000);
    return () => {
      const before = performance.now();
      const exit = run();
      durations.push(performance.now() - before);
      return exit;
    };
  };
  (globalThis as { __ICARO_ROOM_TICK?: typeof timer }).__ICARO_ROOM_TICK =
    timer;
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
