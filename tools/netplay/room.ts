// Web-only developer tool, no Quake equivalent: the netplay harness's room
// (Phase 9 step 9.4, tools/netplay/README.md): apps/room-server/game_server.ts in a
// child process, WebSocket only, bound to 127.0.0.1.

import { fileURLToPath } from "node:url";
import { type netplay_room_stats_t, ROOM_PREFIX } from "./room_preload.ts";

export const NETPLAY_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The only address the harness listens on or connects to */
const HOST = "127.0.0.1";
const START_TIMEOUT_MS = 60000;
const REPORT_TIMEOUT_MS = 10000;

export interface netplay_room_options_t {
  map: string;
  maxclients: number;
  /** A coop room; deathmatch without it */
  coop?: boolean;
  /** A pak file's path; the room's default data without one */
  pak?: string;
  /** -ticrate, seconds per server tick; the room's 1/60 without one */
  ticrate?: number;
  /** Seeds the room's random(), which picks deathmatch spawns; none without */
  seed?: number;
  /** Cvars room_preload.ts sets before the first window, name to value */
  cvars?: Record<string, string | number>;
}

export interface netplay_room_t {
  port: number;
  url: string;
  /** Everything the room has printed */
  log(): string;
  exited(): boolean;
  /** Starts a window of CPU and frame times */
  measureStart(): void;
  /** Ends the window and resolves with what the room measured in it */
  measureEnd(): Promise<netplay_room_stats_t>;
  /** Kills the room and resolves once it has exited */
  stop(): Promise<void>;
}

/** A port that was free a moment ago: other sessions share this machine */
function freePort(): number {
  const listener = Deno.listen({ hostname: HOST, port: 0 });
  const { port } = listener.addr as Deno.NetAddr;
  listener.close();
  return port;
}

/** Starts a room and resolves once it has spawned the map */
export async function netplay_start_room(
  opts: netplay_room_options_t,
): Promise<netplay_room_t> {
  const port = freePort();
  const args = [
    "run",
    "--quiet",
    "--no-prompt",
    // only this address and port: a listener on any other stops the room
    "--allow-net=" + HOST + ":" + port,
    "--allow-read",
    "--allow-env=ICARO_DATA,HOME,USERPROFILE",
    "--preload",
    "tools/netplay/room_preload.ts",
    "apps/room-server/game_server.ts",
    "-port",
    String(port),
    "-ip",
    HOST,
    "-map",
    opts.map,
    "-maxclients",
    String(opts.maxclients),
    // every client connects from HOST; 8 is the room's default
    "-maxperip",
    String(Math.max(8, opts.maxclients)),
  ];
  if (opts.pak !== undefined) args.push("-pak", opts.pak);
  if (opts.ticrate !== undefined) args.push("-ticrate", String(opts.ticrate));
  if (opts.coop === true) args.push("-coop", "1");
  if (opts.seed !== undefined) args.push("-netplayseed", String(opts.seed));
  for (const [name, value] of Object.entries(opts.cvars ?? {})) {
    args.push("-netplaycvar", name, String(value));
  }

  const child = new Deno.Command(Deno.execPath(), {
    args,
    cwd: NETPLAY_ROOT,
    // room_preload.ts exits the room when it closes, so a room can't outlive a
    // killed harness
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  let log = "";
  const collect = async (stream: ReadableStream<Uint8Array<ArrayBuffer>>) => {
    for await (const text of stream.pipeThrough(new TextDecoderStream())) {
      log += text;
    }
  };
  const output = [collect(child.stdout), collect(child.stderr)];
  let exited = false as boolean;
  const status = child.status.then((s) => {
    exited = true;
    return s;
  });

  const stop = async () => {
    if (exited === false) child.kill("SIGKILL");
    await status;
    await Promise.all(output);
    await child.stdin.close().catch(() => {});
  };

  const deadline = performance.now() + START_TIMEOUT_MS;
  while (log.includes("Server initialized!") === false) {
    if (exited === true || performance.now() > deadline) {
      await stop();
      throw new Error("netplay: the room did not start:\n" + log.slice(-4000));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  return {
    port,
    url: "ws://" + HOST + ":" + port,
    log: () => log,
    exited: () => exited,
    measureStart: () => child.kill("SIGUSR1"),
    measureEnd: async () => {
      const from = log.length;
      child.kill("SIGUSR2");
      const deadline = performance.now() + REPORT_TIMEOUT_MS;
      for (;;) {
        const at = log.indexOf(ROOM_PREFIX, from);
        const end = at === -1 ? -1 : log.indexOf("\n", at);
        if (end !== -1) {
          return JSON.parse(log.slice(at + ROOM_PREFIX.length, end));
        }
        if (exited === true || performance.now() > deadline) {
          throw new Error("netplay: the room gave no report");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    stop,
  };
}
