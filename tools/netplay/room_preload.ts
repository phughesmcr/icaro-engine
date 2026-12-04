// Web-only developer tool, no Quake equivalent: preloaded into the netplay
// harness's room (deno run --preload; tools/netplay/room.ts). It times each
// server frame and reads the process's CPU time: SIGUSR1 starts a window,
// SIGUSR2 ends it and prints one "@room {json}" line on stdout. Not used by the
// game.

import process from "node:process";

/** The line prefix of the report: the room's console shares the pipe */
export const ROOM_PREFIX = "@room ";
/** The harness's own room argument; game_server.ts ignores it */
export const DEATHMATCH_ARG = "-netplaydm";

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
  tickMaxMs: number;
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
  const durations: number[] = [];
  let start = 0;
  let cpu = process.cpuUsage();

  const begin = () => {
    durations.length = 0;
    start = performance.now();
    cpu = process.cpuUsage();
  };
  const end = () => {
    const used = process.cpuUsage(cpu);
    const sorted = durations.slice().sort((a, b) => a - b);
    const rank = (q: number) =>
      sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
    const stats: netplay_room_stats_t = {
      seconds: (performance.now() - start) / 1000,
      ticks: sorted.length,
      cpuMs: (used.user + used.system) / 1000,
      tickMeanMs: sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1),
      tickP95Ms: rank(0.95),
      tickMaxMs: rank(1),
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
    return native(() => {
      const before = performance.now();
      fn(...args);
      durations.push(performance.now() - before);
    }, ms);
  }) as typeof setInterval;
}

/**
 * The room never registers deathmatch, so QuakeC's cvar("deathmatch") reads
 * 0 and LibreQuake plays single-player rules: one spawn, and players telefrag
 * each other. A run with register_deathmatch registers it, before the room
 * sets it to 1.
 */
async function registerDeathmatch() {
  const { Cvar_RegisterVariable } = await import("../../src/core/cvar.ts");
  const { deathmatch } = await import("../../src/core/host.ts");
  Cvar_RegisterVariable(deathmatch);
}

// Only as a preload: room.ts imports the types and the prefix
if (Deno.mainModule.endsWith("/server/game_server.ts")) {
  if (Deno.args.includes(DEATHMATCH_ARG)) await registerDeathmatch();
  install();
}
