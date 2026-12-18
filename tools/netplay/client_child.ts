// Web-only developer tool, no Quake equivalent: one headless client of the
// netplay harness (Phase 9 step 9.4, tools/netplay/README.md), in a process of
// its own. Its one argument is a netplay_client_config_t as JSON. It reports
// on stdout as "@netplay {json}" lines, is told "go" and "quit" on stdin, and
// exits if stdin closes first, so it can't outlive a killed harness.

import process from "node:process";
import {
  HEADLESS_FRAMETIME,
  headlessConnect,
  headlessInit,
  headlessRun,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { joinMenuPorts } from "../../src/ui/menu/join.ts";
import { read } from "../../apps/headless/dev/netplay.ts";
import { cbufAddText } from "../../src/console/cmd.ts";
import { clEventCounts } from "../../src/client/net/parse/svc.ts";
import { clLerpFromSequence, clLerpTime } from "../../src/client/lerp.ts";
import { cl, cls } from "../../src/client/session.ts";
import {
  clCalcPing,
  clGetPredictedPlayer,
  clSimorg,
} from "../../src/client/predict/prediction.ts";
import { ca_connected } from "../../src/host/client_port.ts";
import { netCounts } from "../../src/net/socket.ts";
import { netSendUnreliableMessage } from "../../src/net/driver.ts";
import { msgWriteByte } from "../../src/net/msg_write.ts";
import { SizeBuf, szAlloc } from "../../src/net/sizebuf.ts";
import { clc_move } from "../../src/net/protocol/protocol_defs.ts";
import { netDiagGet } from "../../src/net/diagnostics.ts";
import {
  MAX_SCOREBOARD,
  STAT_ACTIVEWEAPON,
  STAT_HEALTH,
} from "../../src/sim/limits.ts";
import {
  drawn_steps,
  type netplay_drawn_t,
  netplay_input_probe,
  type netplay_inputs_t,
  type netplay_probe_t,
  type netplay_sample_t,
  type netplay_snapshots_t,
  snapshot_gaps,
} from "./metrics.ts";

import {
  type netplay_impair_counts_t,
  netplay_impair_websocket,
} from "./impair.ts";

/** Where a profile is applied: the engine's cvars, or the socket (impair.ts) */
export type netplay_impair_t = "cvars" | "socket";

/** The line prefix of a report: the engine's console shares the pipes */
export const NETPLAY_PREFIX = "@netplay ";

export interface netplay_profile_t {
  /** ms added each way (net_fakelag): the round trip gains twice this */
  lag?: number;
  /** A further 0 to this many ms per message (net_fakejitter) */
  jitter?: number;
  /** Percent of unreliable messages lost each way (net_fakeloss) */
  loss?: number;
}

export interface netplay_move_command_t {
  /** Seconds from the start of the measured window */
  at: number;
  /** A console command, e.g. "+forward" or "impulse 10" */
  cmd: string;
}

export interface netplay_client_config_t {
  url: string;
  pak?: string;
  name: string;
  profile: Required<netplay_profile_t>;
  seed: number;
  impair: netplay_impair_t;
  join: netplay_move_command_t[];
  moves: netplay_move_command_t[];
  probe?: netplay_probe_t;
  /** Extra empty moves sent each frame of the window */
  flood: number;
  /** The room's server frame, seconds */
  ticrate: number;
  /** Frames a second the client runs once signed on; 0 for the default 72 */
  fps: number;
  /** The player slot it faces in the window, where it is drawn; -1 for none */
  aim: number;
  /** Whether to report the path */
  path: boolean;
  seconds: number;
  settle: number;
}

export interface netplay_summary_t {
  count: number;
  mean: number;
  p50: number;
  p95: number;
  max: number;
  /** Records overwritten before they were read */
  dropped: number;
}

export interface netplay_parsed_t {
  snapshots: number;
  maxPerFrame: number;
  sounds: number;
  tempents: number;
}

export interface netplay_client_result_t {
  name: string;
  profile: Required<netplay_profile_t>;
  seed: number;
  /** The measured window's length, wall clock */
  seconds: number;
  /** Distance between predicted and server origin per acknowledged move */
  predictionError: netplay_summary_t;
  /** Every prediction error behind predictionError, for pooling */
  errors: number[];
  /** How far a correction moved the drawn view, per predicted frame */
  viewCorrection: netplay_summary_t;
  /** Every frame's value behind viewCorrection, for pooling */
  corrections: number[];
  /** The same before the view's smoothing: what the replay moved */
  replayCorrection: netplay_summary_t;
  replays: number[];
  /**
   * The client's own round trip estimate at the window's end, ms, from the
   * move acks (clCalcPing); -1 without one
   */
  ping: number;
  /** Frames the client ran in the window */
  frames: number;
  /** New server snapshots, and the longest wait for one */
  snapshots: netplay_snapshots_t;
  /** Snapshots the server said it held back (svc_chokecount) */
  choked: number;
  /**
   * What the client parsed: unreliable messages (each a snapshot), the most
   * in one frame, and the sounds and temp entities in all messages
   */
  parsed: netplay_parsed_t;
  /** The client process's CPU time in the window, user plus system */
  cpuMs: number;
  /** How far another player moved on screen per client frame */
  drawn: netplay_drawn_t;
  /** What the probe sent and saw take effect */
  inputs: netplay_inputs_t | null;
  /** How far another player moved between the snapshots that held them */
  remoteSteps: netplay_summary_t & { maxGap: number };
  /** The path through the server origins of the acknowledged moves */
  travelled: number;
  /** Those origins, with the client's realtime when each was parsed, if asked */
  path: { time: number; origin: number[] }[] | null;
  /** Health at the window's end: a dead player's moves aren't measured */
  health: number;
  /** WebSocket payload bytes at the socket */
  bytes: { up: number; down: number };
  /** Unreliable messages and what net_fakeloss took of them; loss in % */
  loss: {
    sent: number;
    sentDropped: number;
    up: number;
    received: number;
    receivedDropped: number;
    down: number;
  };
}

const socket_bytes = { up: 0, down: 0 };

const byteLength = (data: unknown) =>
  typeof data === "string" ? data.length : (data as ArrayBuffer).byteLength;

/** Counts what the client's driver puts on and takes off its sockets */
function countSocketBytes() {
  globalThis.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener("message", (event) => {
        socket_bytes.down += byteLength(event.data);
      });
    }

    override send(data: Parameters<WebSocket["send"]>[0]) {
      socket_bytes.up += byteLength(data);
      super.send(data);
    }
  };
}

function summary(values: number[], dropped: number): netplay_summary_t {
  const sorted = values.slice().sort((a, b) => a - b);
  const rank = (q: number) =>
    sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    mean: sorted.length > 0 ? sum / sorted.length : 0,
    p50: rank(0.5),
    p95: rank(0.95),
    max: rank(1),
    dropped,
  };
}

/** The client's frame once signed on: config.fps, else the default */
let frametime = HEADLESS_FRAMETIME;

/**
 * Runs the client on the wall clock for seconds, giving each command at its
 * time; each() runs before every frame.
 */
async function play(
  commands: netplay_move_command_t[],
  seconds: number,
  each: (time: number) => void = () => {},
) {
  const moves = commands.slice().sort((a, b) => a.at - b.at);
  const start = performance.now();
  let next = 0;
  await headlessRun(seconds, () => {
    const time = (performance.now() - start) / 1000;
    while (next < moves.length && moves[next].at <= time) {
      cbufAddText(moves[next++].cmd + "\n");
    }
    each(time);
    return false;
  }, frametime);
}

/** The socket's counts, when the profile is applied there */
let socket_impaired: netplay_impair_counts_t | null = null;

/** Unreliable messages and what the profile has taken of them, so far */
function lossCounts() {
  if (socket_impaired !== null) return { ...socket_impaired };
  return {
    sent: netCounts.unreliableMessagesSent,
    sentDropped: netCounts.fakeDroppedSent,
    // received counts what got through: the dropped are added below
    received: netCounts.unreliableMessagesReceived +
      netCounts.fakeDroppedReceived,
    receivedDropped: netCounts.fakeDroppedReceived,
  };
}

/**
 * Turns the view to face player slot `target` where the last frame drew it,
 * from the predicted eye (QuakeC's FireBullets shoots from about 16 units up)
 */
function face(target: number): void {
  const other = clGetPredictedPlayer(target);
  if (other === null || target + 1 === cl.viewentity) return;
  const dx = other.origin[0] - clSimorg[0];
  const dy = other.origin[1] - clSimorg[1];
  const dz = other.origin[2] - (clSimorg[2] + 16);
  cl.viewangles[1] = Math.atan2(dy, dx) * 180 / Math.PI;
  cl.viewangles[0] = -Math.atan2(dz, Math.hypot(dx, dy)) * 180 / Math.PI;
}

/**
 * One message of `count` empty clc_moves (input.ts clSendMove's revision
 * 6 layout: the ping time, a count of 1, then a move of sequence 0 and no
 * length, movement or view time), for a client that floods the server, or
 * null for none
 */
function flood_message(count: number): SizeBuf | null {
  if (count === 0) return null;
  const buf = new SizeBuf();
  szAlloc(buf, count * 32);
  for (let i = 0; i < count; i++) {
    msgWriteByte(buf, clc_move);
    for (let j = 0; j < 4; j++) msgWriteByte(buf, 0); // ping time
    msgWriteByte(buf, 1); // one move
    // its 26 bytes (revision 19, input.ts clSendMove)
    for (let j = 0; j < 26; j++) msgWriteByte(buf, 0);
  }
  return buf;
}

async function measure(
  config: netplay_client_config_t,
): Promise<netplay_client_result_t> {
  const errors: number[] = [];
  const steps: number[] = [];
  const corrections: number[] = [];
  const replays: number[] = [];
  const dropped = { errors: 0, moves: 0, corrections: 0 };
  let max_gap = 0;
  let travelled = 0;
  let last_origin: number[] | null = null;
  const path: { time: number; origin: number[] }[] = [];
  let cursor = read().next;

  const collect = () => {
    const records = read(cursor);
    cursor = records.next;
    dropped.errors += records.dropped.errors;
    dropped.moves += records.dropped.moves;
    dropped.corrections += records.dropped.corrections;
    for (const record of records.corrections) {
      corrections.push(record.distance);
      replays.push(record.replay);
    }
    for (const record of records.errors) {
      errors.push(record.error);
      if (last_origin !== null) {
        travelled += Math.hypot(
          record.server[0] - last_origin[0],
          record.server[1] - last_origin[1],
          record.server[2] - last_origin[2],
        );
      }
      last_origin = record.server;
      if (config.path) {
        path.push({ time: record.time, origin: Array.from(record.server) });
      }
    }
    for (const record of records.moves) {
      steps.push(record.distance);
      max_gap = Math.max(max_gap, record.gap);
    }
  };

  const probe = config.probe === undefined ?
    null :
    netplay_input_probe(config.probe, config.seconds);
  const samples: netplay_sample_t[][] = [];
  let frames = 0;

  /** The last frame's drawn and server origins of the other players */
  const sample = (time: number) => {
    for (let j = 0; j < MAX_SCOREBOARD; j++) {
      const player = clGetPredictedPlayer(j);
      if (player === null) continue;
      if (j + 1 === cl.viewentity) {
        const commands = probe?.frame(
          time,
          cl.stats[STAT_ACTIVEWEAPON],
          player.stateOrigin[2],
        );
        for (const command of commands ?? []) cbufAddText(command + "\n");
        continue;
      }
      (samples[j] ??= []).push({
        frame: frames,
        time,
        serverTime: cl.mtime[0],
        drawn: Array.from(player.origin),
        server: Array.from(player.stateOrigin),
        speed: Math.hypot(...player.stateVelocity),
        drawnTime: clLerpFromSequence() >= 0 ? clLerpTime() : cl.time,
      });
    }
    frames++;
  };

  const snapshot_times: number[] = [];
  let snapshot_time = cl.mtime[0];

  const choked = netDiagGet(cls.netcon)?.choked ?? 0;
  const counts = lossCounts();
  const events = { ...clEventCounts };
  const parsedStart = netCounts.unreliableMessagesReceived;
  let parsedLast = parsedStart;
  let maxPerFrame = 0;
  const cpu = process.cpuUsage();
  const bytes = { ...socket_bytes };
  const start = performance.now();
  let next_collect = 1;
  const flood = flood_message(config.flood);
  await play(config.moves, config.seconds, (time) => {
    if (flood !== null) netSendUnreliableMessage(cls.netcon, flood);
    if (config.aim >= 0) face(config.aim);
    sample(time);
    // what the last frame parsed (each() runs before the frame)
    const parsedNow = netCounts.unreliableMessagesReceived;
    maxPerFrame = Math.max(maxPerFrame, parsedNow - parsedLast);
    parsedLast = parsedNow;
    if (cl.mtime[0] !== snapshot_time) {
      snapshot_time = cl.mtime[0];
      snapshot_times.push(time);
    }
    if (time >= next_collect) {
      collect();
      next_collect++;
    }
  });
  const seconds = (performance.now() - start) / 1000;
  const used = process.cpuUsage(cpu);
  maxPerFrame = Math.max(
    maxPerFrame,
    netCounts.unreliableMessagesReceived - parsedLast,
  );
  const parsed: netplay_parsed_t = {
    snapshots: netCounts.unreliableMessagesReceived - parsedStart,
    maxPerFrame,
    sounds: clEventCounts.sounds - events.sounds,
    tempents: clEventCounts.tempents - events.tempents,
  };
  collect();
  if (cls.state !== ca_connected) {
    throw new Error("lost the connection during the measured window");
  }

  const now = lossCounts();
  const sent = now.sent - counts.sent;
  const sentDropped = now.sentDropped - counts.sentDropped;
  const receivedDropped = now.receivedDropped - counts.receivedDropped;
  const received = now.received - counts.received - receivedDropped;
  const percent = (part: number, whole: number) =>
    whole > 0 ? 100 * part / whole : 0;

  return {
    name: config.name,
    profile: config.profile,
    seed: config.seed,
    seconds,
    predictionError: summary(errors, dropped.errors),
    errors: errors.map((e) => Math.round(e * 1000) / 1000),
    viewCorrection: summary(corrections, dropped.corrections),
    corrections: corrections.map((c) => Math.round(c * 1000) / 1000),
    replayCorrection: summary(replays, dropped.corrections),
    replays: replays.map((c) => Math.round(c * 1000) / 1000),
    ping: clCalcPing(),
    frames,
    snapshots: snapshot_gaps(snapshot_times, seconds),
    choked: (netDiagGet(cls.netcon)?.choked ?? 0) - choked,
    parsed,
    cpuMs: (used.user + used.system) / 1000,
    drawn: drawn_steps(samples.filter(Boolean), config.ticrate),
    inputs: probe === null ? null : probe.result(),
    remoteSteps: { ...summary(steps, dropped.moves), maxGap: max_gap },
    travelled,
    path: config.path ? path : null,
    health: cl.stats[STAT_HEALTH],
    bytes: {
      up: socket_bytes.up - bytes.up,
      down: socket_bytes.down - bytes.down,
    },
    loss: {
      sent,
      sentDropped,
      up: percent(sentDropped, sent),
      received,
      receivedDropped,
      down: percent(receivedDropped, received + receivedDropped),
    },
  };
}

const orders = { go: false, quit: false };

async function readOrders() {
  const lines = Deno.stdin.readable.pipeThrough(new TextDecoderStream());
  for await (const text of lines) {
    if (text.includes("go")) orders.go = true;
    if (text.includes("quit")) orders.quit = true;
  }
  if (orders.quit === false) Deno.exit(1); // the harness has gone
}

const encoder = new TextEncoder();

function report(message: Record<string, unknown>) {
  const line = encoder.encode(NETPLAY_PREFIX + JSON.stringify(message) + "\n");
  for (let at = 0; at < line.length;) {
    at += Deno.stdout.writeSync(line.subarray(at));
  }
}

async function main() {
  const config: netplay_client_config_t = JSON.parse(Deno.args[0]);
  console.log = console.error; // the engine's console: stdout is for reports
  readOrders();
  countSocketBytes();
  const { lag, jitter, loss } = config.profile;
  if (config.impair === "socket") {
    // Above countSocketBytes: it counts what really goes on the socket
    socket_impaired = netplay_impair_websocket(config.profile, config.seed);
  }
  await headlessInit(contentGame, {
    pak: config.pak,
    pakSequence: true,
    websocket: true,
    menuPorts: joinMenuPorts,
  });

  // Before connect: the seed restarts per connection, and signon is delayed too
  cbufAddText('name "' + config.name + '"\n');
  if (config.impair === "cvars") {
    cbufAddText(
      "net_fakeseed " + config.seed + "\n" +
        "net_fakelag " + lag + "\n" +
        "net_fakejitter " + jitter + "\n" +
        "net_fakeloss " + loss + "\n",
    );
  }
  await headlessConnect(config.url);
  if (config.fps > 0) frametime = 1 / config.fps;
  // The next client joins after this: get out of its way
  if (config.join.length > 0) {
    await play(config.join, Math.max(...config.join.map((m) => m.at)) + 0.2);
  }
  report({ type: "ready" });

  // Stay connected while the others sign on
  if (await headlessRun(600, () => orders.go, frametime) === false) {
    throw new Error("no go from the harness");
  }
  await headlessRun(config.settle, undefined, frametime);
  report({ type: "result", result: await measure(config) });

  // Stay in the game until every client has measured: it sees the others
  await headlessRun(60, () => orders.quit, frametime);
  cbufAddText("disconnect\n");
  await headlessRun((lag + jitter) / 1000 + 0.2); // let it get there
  Deno.exit(0);
}

if (import.meta.main) {
  main().catch((error) => {
    report({ type: "error", message: String(error?.stack ?? error) });
    Deno.exit(1);
  });
}
