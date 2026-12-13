// Origin: Icaro
// Icaro Engine: agent interface, observe and step

import { cl, clEntities } from "../../../src/client/session.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { sv } from "../../../src/host/server_defs.ts";
import { qcvm } from "../../../src/vm/progs_state.ts";
import {
  type AgentAction,
  type AgentEntities,
  agentEvents,
  type AgentObservation,
  type AgentObserveOpts,
  agentPushEvent,
  type AgentStepOpts,
  agentStore,
  EVENT_MAX,
} from "./types.ts";
import {
  AGENT_TIC,
  agentApplyLook,
  agentAttach,
  agentLoading,
  agentParseButtons,
  agentReleaseButtons,
  agentRendering,
  agentSerial,
  agentSetButtons,
  agentSettle,
  agentStatEvents,
  agentTic,
} from "./clock.ts";
import {
  agentEdict,
  agentEntities,
  agentEntityLine,
  agentLevel,
  agentPlayer,
  agentState,
  agentStatusText,
  agentUI,
  agentUIText,
} from "./text.ts";
import { agentMap, agentMapText } from "./ascii_map.ts";
import { MAP_DEFAULT_SIZE } from "./limits.ts";

// OBSERVATIONS

/**
 * action: { buttons: 'forward,attack', yaw: deg (+ turns left), pitch: deg
 * (+ looks down), face: absolute yaw, impulse: n, hold }. The buttons are held
 * for `tics` tics (1/72 s each) and released after, or with hold left down
 * until a step names buttons: one that names none leaves them as they are,
 * and buttons '' releases them. Look changes apply at once. An impulse the
 * game hasn't acted on by the end of the step adds an event.
 * Returns the observation text (with the events since the last observation),
 * or with opts.format 'json' its object, whose moved says how far the player
 * got across the floor.
 */
export function agentStep(
  action: AgentAction | undefined,
  tics: number | undefined,
  opts: AgentStepOpts & { format: "json" },
): Promise<AgentObservation>;
export function agentStep(
  action?: AgentAction,
  tics?: number,
  opts?: AgentStepOpts & { format?: "text" },
): Promise<string>;
export function agentStep(
  action?: AgentAction,
  tics?: number,
  opts?: AgentStepOpts,
): Promise<string | AgentObservation>;
export function agentStep(
  action: AgentAction = {},
  tics = 1,
  opts: AgentStepOpts = {},
): Promise<string | AgentObservation> {
  return agentSerial(() =>
    agentRendering(opts.render, () => agentStepNow(action, tics, opts))
  );
}
async function agentStepNow(
  action: AgentAction,
  tics: number,
  opts: AgentObserveOpts,
) {
  if (agentStore.mode === "off") agentAttach("realtime");
  tics = Math.max(0, Math.min(72 * 60, Math.floor(Number(tics) || 0)));

  if (agentLoading()) await agentSettle();

  // A step that names no buttons leaves the held ones as they are: none, or
  // what a held step left down. buttons "" (or [] or null) releases them.
  const names = action.buttons === undefined ?
    null :
    agentParseButtons(action.buttons);
  agentApplyLook(action);
  const impulse = Number.isInteger(action.impulse) && action.impulse! > 0 && // isInteger rules out undefined
      action.impulse! < 256 ?
    action.impulse! :
    0;
  // id's CL_SendMove drops a level's first two moves (cl.movemessages), and
  // an impulse goes out in one move only: in lockstep it waits for the first
  // tic whose move is sent, so a step right after a map doesn't lose it
  let impulseDue = impulse;
  if (impulseDue !== 0 && agentStore.mode !== "lockstep") {
    cmdExecuteString("impulse " + impulseDue, srcCommand);
    impulseDue = 0;
  }
  if (names !== null) agentSetButtons(names);

  // where the player starts, for a json observation's moved
  const world = cl.worldmodel;
  const before = clEntities[cl.playerentity];
  const known = world !== null && before !== undefined && before !== null;
  const x0 = known ? before.origin[0] : 0;
  const y0 = known ? before.origin[1] : 0;

  if (agentStore.mode === "lockstep") {
    for (let i = 0; i < tics; i++) {
      if (impulseDue !== 0 && cl.movemessages >= 2) {
        cmdExecuteString("impulse " + impulseDue, srcCommand);
        impulseDue = 0;
      }
      agentTic();
      // A level change mid-step: finish loading before counting on
      if (agentLoading()) await agentSettle();
    }
  } else {
    const end = cl.time + tics * AGENT_TIC;
    const start = performance.now();
    while (
      cl.time < end && performance.now() - start < tics * 1000 / 72 + 1000
    ) {
      await new Promise((r) => setTimeout(r, 1000 / 72));
      agentStatEvents();
    }
  }

  // too few tics for a move to go out: it goes with the next one sent
  if (impulseDue !== 0) {
    cmdExecuteString("impulse " + impulseDue, srcCommand);
    agentPushEvent("impulse " + impulseDue + ": not sent yet, step on");
  }
  if (names !== null && action.hold !== true) agentReleaseButtons();
  // QuakeC clears an impulse once it acts on it (ImpulseCommands): one still
  // on the player's edict was queued and not acted on, as for a weapon the
  // player hasn't got, or while a shot is still cooling down
  if (impulse !== 0 && opts.truth !== false && sv.active === true) {
    const ed = agentEdict(cl.playerentity);
    if (ed !== null && ed.v.impulse === impulse) {
      agentPushEvent(
        "impulse " + impulse + ": still queued, the game hasn't acted on it",
      );
    }
  }
  const obs = agentObserve(opts);
  if (typeof obs !== "string" && known && cl.worldmodel === world) {
    const after = clEntities[cl.playerentity];
    if (after !== undefined && after !== null) {
      obs.moved = Math.hypot(after.origin[0] - x0, after.origin[1] - y0);
    }
  }
  return obs;
}

export function agentEventsSince(seq: number): string[] {
  const out = [];
  for (
    let i = Math.max(seq, agentStore.eventSeq - EVENT_MAX);
    i < agentStore.eventSeq;
    i++
  ) {
    out.push(agentEvents[i % EVENT_MAX]);
  }
  return out;
}

/**
 * opts: { ents: max entities (default 10, 0 for none), events: true,
 * truth: true, map: false | true | cells across (agentMap; true is 21),
 * format: 'text' | 'json' }. Text is the compact default; json returns the
 * same facts as fields for programs (AgentObservation), the player's not rounded.
 */
export function agentObserve(
  opts: AgentObserveOpts & { format: "json" },
): AgentObservation;
export function agentObserve(
  opts?: AgentObserveOpts & { format?: "text" },
): string;
export function agentObserve(
  opts?: AgentObserveOpts,
): string | AgentObservation;
export function agentObserve(
  opts: AgentObserveOpts = {},
): string | AgentObservation {
  agentStatEvents();
  const max = opts.ents ?? 10;
  const ents: AgentEntities = max > 0 ?
    agentEntities(max, opts.truth !== false) :
    [];
  const events = opts.events === false ?
    [] :
    agentEventsSince(agentStore.eventRead);
  if (opts.events !== false) agentStore.eventRead = agentStore.eventSeq;
  const wantMap = opts.map === true ||
    (typeof opts.map === "number" && opts.map > 0);
  const map = wantMap ?
    agentMap(
      typeof opts.map === "number" ? opts.map : MAP_DEFAULT_SIZE,
      opts.truth !== false,
    ) :
    null;

  if (opts.format === "json") {
    return {
      state: agentState(),
      ui: agentUI(),
      mode: agentStore.mode,
      tics: agentStore.tics,
      level: agentLevel(),
      player: agentPlayer(opts.truth !== false),
      moved: null,
      entities: ents,
      more: ents.more ?? 0,
      events,
      map,
    };
  }

  const status = agentStatusText();
  const ui = agentUIText();
  let s = status;
  if (ui !== "ui=game") s += "\n" + ui;
  if (map !== null) s += "\n" + agentMapText(map);
  for (const e of ents) s += "\n" + agentEntityLine(e);
  if ((ents.more ?? 0) > 0) s += "\n(+" + ents.more + " farther)";
  for (const ev of events) s += "\n" + ev;
  return s;
}
const fnv = (h: number, x: number) => Math.imul(h ^ x, 16777619) >>> 0;
const hashTime = new Float64Array(1);
const hashTimeBits = new Int32Array(hashTime.buffer);

/**
 * FNV-1a over the local server's gameplay state (sv.time, the QuakeC globals
 * and every field of every edict) and the client's stats, as 8 hex digits.
 * Two runs from the same seed and actions give the same hash. '' without a
 * local server.
 */
export function agentStateHash(): string {
  if (sv.active !== true) return "";
  hashTime[0] = sv.time;
  let h = fnv(fnv(0x811c9dc5, hashTimeBits[0]), hashTimeBits[1]);
  for (let i = 0; i < qcvm.prGlobalsInt.length; i++) { // loaded with the server
    h = fnv(h, qcvm.prGlobalsInt[i]);
  }
  for (let e = 0; e < sv.numEdicts; e++) {
    const ent = sv.edicts![e]; // sv.active
    h = fnv(h, ent.free === true ? 1 : 0);
    if (ent.free === true) continue;
    const fields = ent._intView;
    for (let i = 0; i < fields.length; i++) {
      h = fnv(h, fields[i]);
    }
  }

  for (let i = 0; i < 32; i++) {
    h = fnv(h, cl.stats[i]);
  }
  return h.toString(16).padStart(8, "0");
}
