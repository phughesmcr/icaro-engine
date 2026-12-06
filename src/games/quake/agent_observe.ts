// Icaro Engine: agent interface, observe and step
// Web-only, no C counterpart.

import { cl } from "../../core/client/client.ts";
import { Cmd_ExecuteString, src_command } from "../../core/cmd.ts";
import { sv } from "../../core/server/server.ts";
import { qcvm } from "../../core/progs_state.ts";
import {
  agent_events,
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
  Agent_Entities,
  Agent_EntityLine,
  Agent_StatusText,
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
 * (+ looks down), face: absolute yaw, impulse: n }. The buttons are held for
 * `tics` tics (1/72 s each) and released after. Look changes apply at once.
 * Returns the observation text (with the events since the last observation).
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

  const names = Agent_ParseButtons(action.buttons);
  Agent_ApplyLook(action);
  if (
    Number.isInteger(action.impulse) && action.impulse! > 0 && // isInteger rules out undefined
    action.impulse! < 256
  ) {
    Cmd_ExecuteString("impulse " + action.impulse, src_command);
  }
  Agent_SetButtons(names);

  if (agent_mode === "lockstep") {
    for (let i = 0; i < tics; i++) {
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

  if (action.hold !== true) Agent_ReleaseButtons();
  return Agent_Observe(opts);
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
 * format: 'text' | 'json' }. Text is the compact default; json returns an
 * object for programs.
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
  const status = Agent_StatusText();
  const ui = Agent_UIText();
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
      status,
      ui,
      mode: agent_mode,
      tics: agent_tics,
      entities: ents,
      more: ents.more ?? 0,
      events,
      map,
    };
  }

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
