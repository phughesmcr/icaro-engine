// Icaro Engine: agent interface, observe and step
// Web-only, no C counterpart.

import { cl, cl_entities } from "../../../core/client/client.ts";
import { Cmd_ExecuteString, src_command } from "../../../core/cmd.ts";
import { sv } from "../../../core/server/server.ts";
import { qcvm } from "../../../core/progs/progs_state.ts";
import {
  agent_events,
  Agent_PushEvent,
  type AgentAction,
  type AgentEntities,
  type AgentObservation,
  type AgentObserveOpts,
  type AgentStepOpts,
  EVENT_MAX,
  event_seq,
} from "./agent_core.ts";
import {
  Agent_ApplyLook,
  Agent_Attach,
  Agent_Loading,
  agent_mode,
  Agent_ParseButtons,
  Agent_ReleaseButtons,
  Agent_Rendering,
  Agent_Serial,
  Agent_SetButtons,
  Agent_Settle,
  Agent_StatEvents,
  AGENT_TIC,
  Agent_Tic,
  agent_tics,
} from "./agent_clock.ts";
import {
  Agent_Edict,
  Agent_Entities,
  Agent_EntityLine,
  Agent_Level,
  Agent_Player,
  Agent_State,
  Agent_StatusText,
  Agent_UI,
  Agent_UIText,
} from "./agent_text.ts";
import { Agent_Map, Agent_MapText } from "./agent_map.ts";
import { MAP_DEFAULT_SIZE } from "./agent_limits.ts";

// OBSERVATIONS

export let event_read = 0; // first event not yet returned by Agent_Observe

export function set_event_read(value: number) {
  event_read = value;
}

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
export function Agent_Step(
  action: AgentAction | undefined,
  tics: number | undefined,
  opts: AgentStepOpts & { format: "json" },
): Promise<AgentObservation>;
export function Agent_Step(
  action?: AgentAction,
  tics?: number,
  opts?: AgentStepOpts & { format?: "text" },
): Promise<string>;
export function Agent_Step(
  action?: AgentAction,
  tics?: number,
  opts?: AgentStepOpts,
): Promise<string | AgentObservation>;
export function Agent_Step(
  action: AgentAction = {},
  tics = 1,
  opts: AgentStepOpts = {},
): Promise<string | AgentObservation> {
  return Agent_Serial(() =>
    Agent_Rendering(opts.render, () => Agent_StepNow(action, tics, opts))
  );
}
async function Agent_StepNow(
  action: AgentAction,
  tics: number,
  opts: AgentObserveOpts,
) {
  if (agent_mode === "off") Agent_Attach("realtime");
  tics = Math.max(0, Math.min(72 * 60, Math.floor(Number(tics) || 0)));

  if (Agent_Loading()) await Agent_Settle();

  // A step that names no buttons leaves the held ones as they are: none, or
  // what a held step left down. buttons "" (or [] or null) releases them.
  const names = action.buttons === undefined ?
    null :
    Agent_ParseButtons(action.buttons);
  Agent_ApplyLook(action);
  const impulse = Number.isInteger(action.impulse) && action.impulse! > 0 && // isInteger rules out undefined
      action.impulse! < 256 ?
    action.impulse! :
    0;
  // id's CL_SendMove drops a level's first two moves (cl.movemessages), and
  // an impulse goes out in one move only: in lockstep it waits for the first
  // tic whose move is sent, so a step right after a map doesn't lose it
  let impulse_due = impulse;
  if (impulse_due !== 0 && agent_mode !== "lockstep") {
    Cmd_ExecuteString("impulse " + impulse_due, src_command);
    impulse_due = 0;
  }
  if (names !== null) Agent_SetButtons(names);

  // where the player starts, for a json observation's moved
  const world = cl.worldmodel;
  const before = cl_entities[cl.viewentity];
  const known = world !== null && before !== undefined && before !== null;
  const x0 = known ? before.origin[0] : 0;
  const y0 = known ? before.origin[1] : 0;

  if (agent_mode === "lockstep") {
    for (let i = 0; i < tics; i++) {
      if (impulse_due !== 0 && cl.movemessages >= 2) {
        Cmd_ExecuteString("impulse " + impulse_due, src_command);
        impulse_due = 0;
      }
      Agent_Tic();
      // A level change mid-step: finish loading before counting on
      if (Agent_Loading()) await Agent_Settle();
    }
  } else {
    const end = cl.time + tics * AGENT_TIC;
    const start = performance.now();
    while (
      cl.time < end && performance.now() - start < tics * 1000 / 72 + 1000
    ) {
      await new Promise((r) => setTimeout(r, 1000 / 72));
      Agent_StatEvents();
    }
  }

  // too few tics for a move to go out: it goes with the next one sent
  if (impulse_due !== 0) {
    Cmd_ExecuteString("impulse " + impulse_due, src_command);
    Agent_PushEvent("impulse " + impulse_due + ": not sent yet, step on");
  }
  if (names !== null && action.hold !== true) Agent_ReleaseButtons();
  // QuakeC clears an impulse once it acts on it (ImpulseCommands): one still
  // on the player's edict was queued and not acted on, as for a weapon the
  // player hasn't got, or while a shot is still cooling down
  if (impulse !== 0 && opts.truth !== false && sv.active === true) {
    const ed = Agent_Edict(cl.viewentity);
    if (ed !== null && ed.v.impulse === impulse) {
      Agent_PushEvent(
        "impulse " + impulse + ": still queued, the game hasn't acted on it",
      );
    }
  }
  const obs = Agent_Observe(opts);
  if (typeof obs !== "string" && known && cl.worldmodel === world) {
    const after = cl_entities[cl.viewentity];
    if (after !== undefined && after !== null) {
      obs.moved = Math.hypot(after.origin[0] - x0, after.origin[1] - y0);
    }
  }
  return obs;
}

export function Agent_EventsSince(seq: number): string[] {
  const out = [];
  for (let i = Math.max(seq, event_seq - EVENT_MAX); i < event_seq; i++) {
    out.push(agent_events[i % EVENT_MAX]);
  }
  return out;
}

/**
 * opts: { ents: max entities (default 10, 0 for none), events: true,
 * truth: true, map: false | true | cells across (Agent_Map; true is 21),
 * format: 'text' | 'json' }. Text is the compact default; json returns the
 * same facts as fields for programs (AgentObservation), the player's not rounded.
 */
export function Agent_Observe(
  opts: AgentObserveOpts & { format: "json" },
): AgentObservation;
export function Agent_Observe(
  opts?: AgentObserveOpts & { format?: "text" },
): string;
export function Agent_Observe(
  opts?: AgentObserveOpts,
): string | AgentObservation;
export function Agent_Observe(
  opts: AgentObserveOpts = {},
): string | AgentObservation {
  Agent_StatEvents();
  const max = opts.ents ?? 10;
  const ents: AgentEntities = max > 0 ?
    Agent_Entities(max, opts.truth !== false) :
    [];
  const events = opts.events === false ? [] : Agent_EventsSince(event_read);
  if (opts.events !== false) event_read = event_seq;
  const want_map = opts.map === true ||
    (typeof opts.map === "number" && opts.map > 0);
  const map = want_map ?
    Agent_Map(
      typeof opts.map === "number" ? opts.map : MAP_DEFAULT_SIZE,
      opts.truth !== false,
    ) :
    null;

  if (opts.format === "json") {
    return {
      state: Agent_State(),
      ui: Agent_UI(),
      mode: agent_mode,
      tics: agent_tics,
      level: Agent_Level(),
      player: Agent_Player(opts.truth !== false),
      moved: null,
      entities: ents,
      more: ents.more ?? 0,
      events,
      map,
    };
  }

  const status = Agent_StatusText();
  const ui = Agent_UIText();
  let s = status;
  if (ui !== "ui=game") s += "\n" + ui;
  if (map !== null) s += "\n" + Agent_MapText(map);
  for (const e of ents) s += "\n" + Agent_EntityLine(e);
  if ((ents.more ?? 0) > 0) s += "\n(+" + ents.more + " farther)";
  for (const ev of events) s += "\n" + ev;
  return s;
}
const fnv = (h: number, x: number) => Math.imul(h ^ x, 16777619) >>> 0;
const hash_time = new Float64Array(1);
const hash_time_bits = new Int32Array(hash_time.buffer);

/**
 * FNV-1a over the local server's gameplay state (sv.time, the QuakeC globals
 * and every field of every edict) and the client's stats, as 8 hex digits.
 * Two runs from the same seed and actions give the same hash. '' without a
 * local server.
 */
export function Agent_StateHash(): string {
  if (sv.active !== true) return "";
  hash_time[0] = sv.time;
  let h = fnv(fnv(0x811c9dc5, hash_time_bits[0]), hash_time_bits[1]);
  for (let i = 0; i < qcvm.pr_globals_int!.length; i++) { // loaded with the server
    h = fnv(h, qcvm.pr_globals_int![i]);
  }
  for (let e = 0; e < sv.num_edicts; e++) {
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
