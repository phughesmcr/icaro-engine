// Web-only developer tool, no Quake equivalent: the netplay harness (Phase 9
// step 9.4, tools/netplay/README.md). One room on 127.0.0.1 and N headless
// clients, each in a process of its own with its own network profile, run a
// script and return what each client measured.
//
//   deno task netplay <script> [--pak=<path>]

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type netplay_client_config_t,
  type netplay_client_result_t,
  type netplay_impair_t,
  type netplay_move_command_t,
  NETPLAY_PREFIX,
  type netplay_profile_t,
} from "./client_child.ts";
import { ROOM_MAX_PLAYERS } from "../../src/platform/player_limits.ts";
import { NETPLAY_ROOT, netplay_start_room } from "./room.ts";
import { type netplay_room_stats_t } from "./room_preload.ts";
import {
  type netplay_probe_t,
  netplay_stable,
  type netplay_stable_client_t,
} from "./metrics.ts";

export interface netplay_client_t {
  profile?: netplay_profile_t;
  /** Played right after signon, before the next client joins */
  join?: netplay_move_command_t[];
  /** Played in the measured window */
  moves?: netplay_move_command_t[];
  /** Impulses and jump taps sent in the window, and how many took effect */
  probe?: netplay_probe_t;
  /** Report the server origin of each acknowledged move in the window */
  path?: boolean;
  /**
   * Empty moves sent in each frame of the window besides the client's own
   * (72 frames a second): a client that floods the room
   */
  flood?: number;
  /**
   * Frames a second once signed on, 1 to 72; default 72. Below the room's
   * tick rate, a frame has more than one snapshot to read: a slow device
   */
  fps?: number;
  /**
   * In the window, turns each frame to face this player slot where the last
   * frame drew it, eye to origin: a player that tracks another (hitscan lag
   * compensation, `sv_antilag`)
   */
  aim?: number;
}

/** A script's default export (or each entry of it, if it is a list) */
export interface netplay_script_t {
  map?: string;
  /** The room's -ticrate, seconds per server tick; 1/60 by default */
  ticrate?: number;
  /**
   * Where the profiles are applied: "cvars" (default) sets net_fakelag and
   * the like in the client; "socket" holds and drops frames below the
   * transport driver (impair.ts), so sequences and acks behave as on a network
   */
  impair?: netplay_impair_t;
  /** A coop room, where spawn points are taken in a fixed order */
  coop?: boolean;
  /**
   * Cvars the room sets before the window, name to value:
   * `{ sv_antilag: 0, sv_guestcheats: 1 }`
   */
  cvars?: Record<string, string | number>;
  /** The measured window */
  seconds: number;
  /** Time between the last signon and the window */
  settle?: number;
  /** Client i's net_fakeseed is seed + i */
  seed?: number;
  /** Times the whole thing is run, each with a new room and clients */
  runs?: number;
  clients: netplay_client_t[];
}

export interface netplay_result_t {
  map: string;
  ticrate: number;
  impair: netplay_impair_t;
  seconds: number;
  settle: number;
  seed: number;
  runs: number;
  /** One entry per run */
  results: {
    port: number;
    /** The room's CPU and frame times over the window */
    room: netplay_room_stats_t;
    /** The clients the room's move flood limit has refused moves from */
    flooded: string[];
    clients: netplay_client_result_t[];
  }[];
  /**
   * Each client's prediction error over the runs: the median and range of its
   * per-run mean, p50, p95 and max. Compare builds by the median of `mean`.
   */
  stable: netplay_stable_client_t[];
}

const SIGNON_TIMEOUT_MS = 60000;
const SPARE_TIMEOUT_MS = 30000;
const MAX_CLIENTS = ROOM_MAX_PLAYERS;

/** The script with its defaults, or an Error naming what is wrong */
function checkScript(script: netplay_script_t) {
  const {
    map = "start",
    coop = false,
    seconds,
    settle = 1,
    seed = 1,
    runs = 1,
  } = script;
  const { ticrate = 1 / 60 } = script;
  const { impair = "cvars", cvars = {} } = script;
  const fail = (what: string) => {
    throw new Error("netplay script: " + what);
  };
  if (/^[\w-]+$/.test(map) === false) fail("bad map name");
  if (!(ticrate >= 0.001 && ticrate <= 0.1)) fail("ticrate is 0.001 to 0.1");
  if (impair !== "cvars" && impair !== "socket") fail("bad impair");
  for (const [name, value] of Object.entries(cvars)) {
    if (!/^\w+$/.test(name) || !/^[\w.-]*$/.test(String(value))) {
      fail("bad cvar " + name);
    }
  }
  if (!(seconds > 0)) fail("seconds must be above 0");
  if (!(settle >= 0)) fail("settle can't be below 0");
  if (Number.isInteger(seed) === false) fail("seed must be an integer");
  if (!(Number.isInteger(runs) && runs > 0)) fail("runs must be 1 or more");
  const count = script.clients?.length ?? 0;
  if (count < 1 || count > MAX_CLIENTS) {
    fail("1 to " + MAX_CLIENTS + " clients");
  }
  const clients = script.clients.map((client) => {
    const { lag = 0, jitter = 0, loss = 0, ...unknown } = client.profile ?? {};
    const keys = Object.keys(unknown);
    if (keys.length > 0) fail("unknown profile key " + keys[0]);
    const { join = [], moves = [], probe, flood = 0, fps = 0 } = client;
    const { aim = -1, path = false } = client;
    if (!(Number.isInteger(flood) && flood >= 0 && flood <= 32)) {
      fail("flood must be 0 to 32");
    }
    if (fps !== 0 && !(fps >= 1 && fps <= 72)) fail("fps is 1 to 72");
    if (aim !== -1 && !(Number.isInteger(aim) && aim >= 0 && aim < count)) {
      fail("aim names a client's slot");
    }
    if (probe !== undefined && !(probe.every > 0)) fail("bad probe");
    for (const move of [...join, ...moves]) {
      if (!(move.at >= 0) || typeof move.cmd !== "string") fail("bad move");
    }
    return {
      profile: { lag, jitter, loss },
      join,
      moves,
      probe,
      flood,
      fps,
      aim,
      path,
    };
  });
  return {
    map,
    coop,
    cvars,
    ticrate,
    impair,
    seconds,
    settle,
    seed,
    runs,
    clients,
  };
}

/** A client_child.ts process and its two reports */
function spawnClient(port: number, config: netplay_client_config_t) {
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--no-prompt",
      "--allow-net=127.0.0.1:" + port,
      "--allow-read",
      "--allow-env=ICARO_DATA,HOME,USERPROFILE",
      "tools/netplay/client_child.ts",
      JSON.stringify(config),
    ],
    cwd: NETPLAY_ROOT,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  let log = "";
  const ready = Promise.withResolvers<void>();
  const result = Promise.withResolvers<netplay_client_result_t>();
  // Awaited later, or not at all if another client fails first
  ready.promise.catch(() => {});
  result.promise.catch(() => {});

  const fail = (why: string) => {
    const error = new Error(
      "netplay: client " + config.name + " " + why + "\n" + log.slice(-4000),
    );
    ready.reject(error);
    result.reject(error);
  };

  const readReports = async () => {
    let pending = "";
    const text = child.stdout.pipeThrough(new TextDecoderStream());
    for await (const chunk of text) {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith(NETPLAY_PREFIX) === false) {
          log += line + "\n";
          continue;
        }
        const message = JSON.parse(line.slice(NETPLAY_PREFIX.length));
        if (message.type === "ready") ready.resolve();
        else if (message.type === "result") result.resolve(message.result);
        else fail("failed: " + message.message);
      }
    }
    fail("exited early");
  };
  const readLog = async () => {
    const text = child.stderr.pipeThrough(new TextDecoderStream());
    for await (const chunk of text) log += chunk;
  };
  const output = [readReports(), readLog()];

  let exited = false as boolean;
  const status = child.status.then((s) => {
    exited = true;
    return s;
  });
  const stdin = child.stdin.getWriter();

  return {
    ready: ready.promise,
    result: result.promise,
    status,
    log: () => log,
    tell: (order: string) =>
      stdin.write(new TextEncoder().encode(order + "\n")).catch(() => {}),
    /** Kills it if it is still running, and resolves once it has exited */
    stop: async () => {
      if (exited === false) child.kill("SIGKILL");
      await status;
      await Promise.all(output);
      await stdin.close().catch(() => {});
    },
  };
}

/** The promise, or an Error after ms */
async function within<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("netplay: timed out waiting for " + what)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function runOnce(
  script: ReturnType<typeof checkScript>,
  pak: string | undefined,
) {
  const room = await netplay_start_room({
    map: script.map,
    maxclients: script.clients.length,
    coop: script.coop,
    pak,
    ticrate: script.ticrate,
    seed: script.seed,
    cvars: script.cvars,
  });
  const clients: ReturnType<typeof spawnClient>[] = [];
  try {
    // One at a time: client i takes player slot i
    for (const [i, client] of script.clients.entries()) {
      const spawned = spawnClient(room.port, {
        url: room.url,
        pak,
        name: "netplay" + i,
        profile: client.profile,
        seed: script.seed + i,
        impair: script.impair,
        join: client.join,
        moves: client.moves,
        probe: client.probe,
        flood: client.flood,
        fps: client.fps,
        aim: client.aim,
        path: client.path,
        ticrate: script.ticrate,
        seconds: script.seconds,
        settle: script.settle,
      });
      clients.push(spawned);
      await within(
        spawned.ready,
        SIGNON_TIMEOUT_MS,
        "client " + i + " to join",
      );
    }
    for (const client of clients) client.tell("go");
    // The clients settle, then measure: the room's window is the same
    const gathered = Promise.all(clients.map((c) => c.result));
    gathered.catch(() => {}); // awaited below
    await delay(script.settle * 1000);
    room.measureStart();
    await delay(script.seconds * 1000);
    const stats = await room.measureEnd();
    const results = await within(
      gathered,
      SPARE_TIMEOUT_MS,
      "every client's metrics",
    );
    if (room.exited() === true) {
      throw new Error("netplay: the room exited:\n" + room.log().slice(-4000));
    }

    for (const client of clients) client.tell("quit");
    const statuses = await within(
      Promise.all(clients.map((c) => c.status)),
      SPARE_TIMEOUT_MS,
      "the clients to exit",
    );
    const failed = statuses.findIndex((s) => s.success === false);
    if (failed !== -1) {
      throw new Error(
        "netplay: a client did not exit cleanly:\n" +
          clients[failed].log().slice(-4000),
      );
    }
    return {
      port: room.port,
      room: stats,
      flooded: Array.from(
        room.log().matchAll(/(\S+) is flooding moves/g),
        (match) => match[1],
      ),
      clients: results,
    };
  } finally {
    // Clients first, so none outlives its server
    await Promise.all(clients.map((c) => c.stop()));
    await room.stop();
  }
}

/**
 * Runs a script and resolves once every process it started has exited,
 * whether it succeeds or not. pak is the data both ends mount, instead of
 * the default (LibreQuake).
 */
export async function netplay_run(
  script: netplay_script_t,
  opts: { pak?: string } = {},
): Promise<netplay_result_t> {
  const checked = checkScript(script);
  const pak = opts.pak === undefined ? undefined : resolve(opts.pak);
  const results: netplay_result_t["results"] = [];
  for (let run = 0; run < checked.runs; run++) {
    results.push(await runOnce(checked, pak));
  }
  const { clients: _, ...ran } = checked;
  const stable = netplay_stable(results.map((run) => run.clients));
  return { ...ran, results, stable };
}

async function main() {
  const usage = "usage: deno task netplay <script> [--pak=<path>]";
  // deno task runs at the root: paths are relative to where it was typed
  const from = Deno.env.get("INIT_CWD") ?? Deno.cwd();
  let path: string | null = null;
  let pak: string | undefined;
  for (const arg of Deno.args) {
    if (arg.startsWith("--pak=")) pak = resolve(from, arg.slice(6));
    else if (arg.startsWith("-") === false && path === null) path = arg;
    else throw new Error(usage);
  }
  // A script runs with these permissions: a local file only
  if (path === null || path.includes("://")) throw new Error(usage);

  const module = await import(pathToFileURL(resolve(from, path)).href);
  const scripts = [module.default].flat() as netplay_script_t[];
  for (const script of scripts) checkScript(script); // before any runs

  const results: netplay_result_t[] = [];
  for (const script of scripts) {
    const result = await netplay_run(script, { pak });
    results.push(result);
    // stderr, so stdout stays JSON
    for (const c of result.stable) {
      const { median, min, max } = c.mean;
      console.error(
        `${c.name}: mean prediction error median ${median.toFixed(2)} ` +
          `(${min.toFixed(2)} to ${max.toFixed(2)}) over ${c.runs} of ` +
          `${result.runs} runs`,
      );
    }
  }
  console.log(
    JSON.stringify(
      Array.isArray(module.default) ? results : results[0],
      null,
      2,
    ),
  );
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    Deno.exit(1);
  });
}
