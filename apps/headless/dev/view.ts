// Origin: Icaro
// Web-only developer tool: an exact view and a frozen
// picture, so that one build captured twice gives the same pixels (Phase 8 step
// 8.3, docs/design/agent-tools-design-2026-12.md). A dev session calls these as
// dev("view", "set", { origin, angles, fov }), dev("view", "freeze",
// { time: 5 }), dev("view", "draw") and dev("view", "thaw"); a browser
// session's shot draws through draw. Nothing the game or the room server loads
// may import apps/headless/dev/.
//
// set, freeze and a frozen draw pass guard.ts's write check. set and a freeze
// with a time need lockstep, as a dev session is (tools/dev/).
//
// freeze makes the picture independent of the wall clock and of how many
// random numbers the level's load drew: it seeds sysRandom and swaps
// Math.random for a seeded one (a new stream at each freeze), removes the particles, puts every entity's
// animation phase (syncbase) at 0 and then runs the game to a given cl.time.
// Frozen draws hold the clocks: realtime is cl.time, so the underwater warp
// stops with the game, and no time passes between frames (hostFrametime 0).
// Nothing but a frozen draw sees the substituted clocks. three.js keeps a
// clock of its own (NodeFrame), which only its time and deltaTime nodes read;
// the engine uses neither.

import {
  cl,
  clEntities,
  clStaticEntities,
} from "../../../src/client/session.ts";
import { clState } from "../../../src/client/client_state.ts";
import { scrUpdateScreen } from "../../../src/ui/screen/screen.ts";
import { cvarFindVar, cvarSetValue } from "../../../src/console/cvar.ts";
import { hostState } from "../../../src/host/host_state.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { rRefdef } from "../../../src/render/frontend/refdef.ts";
import { sv, svs } from "../../../src/server/state.ts";
import {
  FL_ONGROUND,
  MOVETYPE_NOCLIP,
} from "../../../src/sim/edict_constants.ts";
import { svLinkEdict, svPointContents } from "../../../src/server/world.ts";
import { agentLockstep, agentStep } from "../agent/api.ts";
import { sysSetRandomSeed } from "../../../src/platform/sys.ts";
import { devCheckWrite } from "./guard.ts";

interface DevView {
  /** The player's origin, as setpos takes it; the eye is viewheight above */
  origin?: number[];
  /** [pitch, yaw, roll] in degrees */
  angles?: number[];
  fov?: number;
}

export interface DevViewResult {
  origin: number[];
  angles: number[];
  fov: number;
  eye: number[];
  /** The map contents at the eye (bspfile.ts CONTENTS_*): -3 is water */
  contents: number;
}

interface DevFreeze {
  /** Run the game until cl.time is this (seconds); left out, hold it here */
  time?: number;
  seed?: number;
  /** Hide the view weapon, notify lines and FPS counter (default true) */
  hide?: boolean;
}

const TIC = 1 / 72;
// agentStep's own limit
const MAX_TICS = 72 * 60;
// enough for the server's move to reach the client and its two last origins
// to agree, so nothing lerps between the old place and the new
const SET_TICS = 8;
// protocol 15 sends coordinates in eighths
const ORIGIN_SLACK = 0.2;
const ANGLE_SLACK = 0.01;

// pinned while a frozen frame is drawn: without gl_clear a pixel the world
// doesn't cover keeps (and blends with) the frames before
const FROZEN_CVARS: [string, number][] = [["gl_clear", 1]];
const HIDDEN_CVARS: [string, number][] = [
  ["r_drawviewmodel", 0],
  ["con_notifytime", 0],
  ["scr_showfps", 0],
];

let frozen: { hide: boolean } | null = null;
// freezes in this page, never reset: three.js makes its UUIDs, which key its
// caches, from Math.random, so a stream must not start over
let freezes = 0;
let realRandom: (() => number) | null = null; // Math.random while swapped

// mulberry32
function seeded(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = a + 0x6d2b79f5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function vector(value: unknown, name: string): number[] {
  if (
    Array.isArray(value) === false || value.length !== 3 ||
    value.every((n) => Number.isFinite(n)) === false
  ) {
    throw new Error("view set: " + name + " wants three numbers");
  }
  return value;
}

function needLockstep(what: string): void {
  if (agentLockstep() !== true) {
    throw new Error(what + " needs lockstep, as a dev session has");
  }
}

/**
 * Puts the player in noclip at an origin, with exact angles and fov, and steps
 * the game until the client has it. Returns where the view ended up; throws if
 * that isn't what was asked.
 */
export async function set(view: DevView): Promise<DevViewResult> {
  devCheckWrite("view set");
  needLockstep("view set");
  if (
    view === null || typeof view !== "object" ||
    (view.origin === undefined && view.angles === undefined &&
      view.fov === undefined)
  ) {
    throw new Error("view set wants { origin, angles, fov }, one at least");
  }
  const origin = view.origin === undefined ?
    null :
    vector(view.origin, "origin");
  const angles = view.angles === undefined ?
    null :
    vector(view.angles, "angles");
  const fov = view.fov ?? null;
  if (
    fov !== null && (Number.isFinite(fov) !== true || fov < 10 || fov > 170)
  ) {
    throw new Error("view set: fov is from 10 to 170");
  }

  // every active client is the loopback one (devCheckWrite)
  const client = svs.clients?.find((c) => c.active === true) ?? null;
  if (client === null || client.edict === null) {
    throw new Error("view set: no player (load a map)");
  }

  // as setpos does (server/commands/cheats.ts), and nothing left to move or shake the view
  const edict = client.edict;
  const v = edict.v;
  hostState.noclipAnglehack = true;
  v.movetype = MOVETYPE_NOCLIP;
  v.flags = v.flags & ~FL_ONGROUND;
  for (let i = 0; i < 3; i++) {
    v.velocity[i] = 0;
    v.punchangle[i] = 0;
    if (origin !== null) v.origin[i] = origin[i];
    if (angles !== null) {
      v.angles[i] = angles[i];
      v.v_angle[i] = angles[i];
    }
  }
  if (angles !== null) v.fixangle = 1;
  svLinkEdict(sv.world, edict, false);
  if (fov !== null) cvarSetValue("fov", fov);

  // buttons "": a held step's buttons would walk the player off the spot
  await agentStep({ buttons: "" }, SET_TICS);
  if (angles !== null) {
    // svc_setangle rounds to the protocol's angle steps
    for (let i = 0; i < 3; i++) cl.viewangles[i] = angles[i];
    await agentStep({ buttons: "" }, 2);
  }

  const at = Array.from(clEntities[cl.playerentity].origin);
  const facing = Array.from(cl.viewangles);
  if (
    origin !== null &&
    origin.some((n, i) => Math.abs(at[i] - n) > ORIGIN_SLACK)
  ) {
    throw new Error("view set: the player is at " + at.join(" "));
  }
  if (
    angles !== null &&
    angles.some((n, i) => Math.abs(facing[i] - n) > ANGLE_SLACK)
  ) {
    throw new Error("view set: the view faces " + facing.join(" "));
  }

  const eye = [at[0], at[1], at[2] + cl.viewheight];
  return {
    origin: at,
    angles: facing,
    fov: cvarFindVar("fov")?.value ?? 0,
    eye,
    contents: svPointContents(sv.world, new Float32Array(eye)),
  };
}

/**
 * Seeds the random numbers, runs the game to `time` and holds the picture's
 * clocks for the draws that follow, until thaw. Returns cl.time. Give a time
 * to compare two sessions: it lands on the same tic however long the level
 * took to load. Monsters keep what they did while it loaded, so compare with
 * sv_freezenonclients or nomonsters where they are in view.
 */
export async function freeze(
  options: DevFreeze = {},
): Promise<{ time: number }> {
  devCheckWrite("view freeze");
  const { time, seed = 1, hide = true } = options;
  if (Number.isInteger(seed) !== true) {
    throw new Error("view freeze: seed is a whole number");
  }
  let tics = 0;
  if (time !== undefined) {
    needLockstep("view freeze");
    tics = Math.round((time - cl.time) / TIC);
    if (Number.isFinite(time) !== true || tics < 0 || tics > MAX_TICS) {
      throw new Error(
        "view freeze: time is from cl.time (" + cl.time.toFixed(3) +
          ") to a minute after it",
      );
    }
  }

  // a level's warm-up holds the view back, and with it the particles' run
  const renderer = clState.clRenderer;
  if (renderer !== null) {
    const warmup = await import("../../../src/render/warmup.ts");
    while (warmup.rWarmupPending() === true) {
      await new Promise((done) => setTimeout(done, 20));
    }
  }

  sysSetRandomSeed(seed);
  realRandom ??= Math.random;
  Math.random = seeded(Math.imul(++freezes, 0x9e3779b9) ^ seed);
  clState.clParticleSink?.clear();
  for (const entities of [clEntities, clStaticEntities]) {
    for (const entity of entities) entity.syncbase = 0;
  }
  frozen = { hide };

  if (tics > 0) await agentStep({ buttons: "" }, tics);
  if (time !== undefined && Math.abs(cl.time - time) > TIC) {
    throw new Error(
      "view freeze: the game is at " + cl.time.toFixed(3) +
        " (did the level change?)",
    );
  }
  return { time: cl.time };
}

/** Releases the clocks and random numbers; the view stays where set put it */
export function thaw(): void {
  frozen = null;
  sysSetRandomSeed(null);
  if (realRandom !== null) Math.random = realRandom;
  realRandom = null;
}

// Draws with the clocks held at cl.time, then puts everything back
function drawFrozen(hide: boolean): void {
  const cvars = hide === true ?
    [...FROZEN_CVARS, ...HIDDEN_CVARS] :
    FROZEN_CVARS;
  const restore: (() => void)[] = [];
  // the field, not cvarSet, which would save an archived cvar
  for (const [name, value] of cvars) {
    const cvar = cvarFindVar(name);
    if (cvar === null) continue;
    const old = cvar.value;
    cvar.value = value;
    restore.push(() => cvar.value = old);
  }

  const realtime = hostTiming.realtime;
  const frametime = hostTiming.hostFrametime;
  const oldtime = cl.oldtime;
  const received = cl.lastReceivedMessage;
  try {
    hostTiming.realtime = cl.time;
    hostTiming.hostFrametime = 0;
    cl.oldtime = cl.time;
    cl.lastReceivedMessage = cl.time; // or the "net" icon shows
    scrUpdateScreen();
  } finally {
    hostTiming.realtime = realtime;
    hostTiming.hostFrametime = frametime;
    cl.oldtime = oldtime;
    cl.lastReceivedMessage = received;
    for (const undo of restore) undo();
  }
}

/**
 * Draws the screen without a tic, frozen if freeze was called. Returns whether
 * anything drew, and the view it drew; headless, drawn is false and the view
 * null.
 */
export function draw(): {
  drawn: boolean;
  vieworg: number[] | null;
  viewangles: number[] | null;
} {
  if (frozen === null) {
    scrUpdateScreen();
  } else {
    devCheckWrite("view draw");
    drawFrozen(frozen.hide);
  }
  if (clState.clRenderer === null) {
    return { drawn: false, vieworg: null, viewangles: null };
  }
  return {
    drawn: true,
    vieworg: Array.from(rRefdef.vieworg),
    viewangles: Array.from(rRefdef.viewangles),
  };
}
