// Origin: Icaro
// Icaro Engine: agent interface, observe and step

import { cl, clEntities } from "../../../src/client/session.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import {
  agentEdict,
  agentServerActive,
  agentServerWorker,
  agentTruthRefresh,
} from "./server_link.ts";
import {
  type AgentAction,
  type AgentEntities,
  agentEvents,
  type AgentFacts,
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
  agentCheckCancel,
  agentCheckRemote,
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
  agentEntities,
  agentEntityFacts,
  agentEntityLine,
  agentLevel,
  agentPlayer,
  agentState,
  agentStatus,
  agentStatusText,
  agentUI,
  agentUIFacts,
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
// What the last step hadn't done when it stopped: its look, and the impulse it
// hadn't sent
const stepLeft = { look: false, impulse: 0 };

/**
 * What the last step did not do before it was cancelled or failed: look is
 * whether its yaw, pitch and face went unapplied, impulse the one it hadn't
 * sent (0 for none). A step that goes on asks for them again. It is valid
 * until the next step starts.
 */
export function agentStepLeft(): Readonly<{ look: boolean; impulse: number }> {
  return stepLeft;
}

async function agentStepNow(
  action: AgentAction,
  tics: number,
  opts: AgentObserveOpts,
) {
  if (agentStore.mode === "off") agentAttach("realtime");
  if (agentStore.mode === "lockstep") agentCheckRemote();
  tics = Math.max(0, Math.min(72 * 60, Math.floor(Number(tics) || 0)));

  const impulse = Number.isInteger(action.impulse) && action.impulse! > 0 && // isInteger rules out undefined
      action.impulse! < 256 ?
    action.impulse! :
    0;
  stepLeft.look = true;
  stepLeft.impulse = impulse;
  if (agentLoading()) await agentSettle();

  // A step that names no buttons leaves the held ones as they are: none, or
  // what a held step left down. buttons "" (or [] or null) releases them.
  const names = action.buttons === undefined ?
    null :
    agentParseButtons(action.buttons);
  agentApplyLook(action);
  stepLeft.look = false;
  // id's CL_SendMove drops a level's first two moves (cl.movemessages), and
  // an impulse goes out in one move only: in lockstep it waits for the first
  // tic whose move is sent, so a step right after a map doesn't lose it
  let impulseDue = impulse;
  if (impulseDue !== 0 && agentStore.mode !== "lockstep") {
    cmdExecuteString("impulse " + impulseDue, srcCommand);
    impulseDue = 0;
    stepLeft.impulse = 0;
  }
  if (names !== null) agentSetButtons(names);

  // where the player starts, for a json observation's moved
  const world = cl.worldmodel;
  const before = clEntities[cl.playerentity];
  const known = world !== null && before !== undefined && before !== null;
  const x0 = known ? before.origin[0] : 0;
  const y0 = known ? before.origin[1] : 0;

  try {
    if (agentStore.mode === "lockstep") {
      for (let i = 0; i < tics; i++) {
        if (impulseDue !== 0 && cl.movemessages >= 2) {
          cmdExecuteString("impulse " + impulseDue, srcCommand);
          impulseDue = 0;
          stepLeft.impulse = 0;
        }
        await agentTic();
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
        agentCheckCancel();
        agentStatEvents();
      }
    }
  } catch (err) {
    // cancelled (agentCancel) or failed mid-step: let go as a finished step would
    stepLeft.impulse = impulseDue;
    if (names !== null && action.hold !== true) agentReleaseButtons();
    throw err;
  }

  // too few tics for a move to go out: it goes with the next one sent
  stepLeft.impulse = 0;
  if (impulseDue !== 0) {
    cmdExecuteString("impulse " + impulseDue, srcCommand);
    agentPushEvent("impulse " + impulseDue + ": not sent yet, step on");
  }
  if (names !== null && action.hold !== true) agentReleaseButtons();
  // QuakeC clears an impulse once it acts on it (ImpulseCommands): one still
  // on the player's edict was queued and not acted on, as for a weapon the
  // player hasn't got, or while a shot is still cooling down
  if (impulse !== 0 && opts.truth !== false && agentServerActive()) {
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
 * truth: true, seen: false, map: false | true | cells across (agentMap; true is 21),
 * since: a cursor or 'unread', to leave the events unread, report: an object to
 * fill with the text's facts, format: 'text' | 'json' }. Text is the compact
 * default; json returns the same facts as fields for programs
 * (AgentObservation), the player's not rounded.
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
  // No tic is awaited in realtime: with a Worker this reads the records of the
  // last refresh and asks for the next one's
  if (agentStore.mode === "realtime" && agentServerWorker() !== null) {
    agentTruthRefresh().catch(() => {}); // the Worker stopped
  }
  const max = opts.ents ?? 10;
  const ents: AgentEntities = max > 0 ?
    agentEntities(max, opts.truth !== false, opts.seen === true) :
    [];
  const next = agentStore.eventSeq;
  const { since = "unread" } = opts;
  const from = since === "unread" ? agentStore.eventRead : since;
  if (from > next) {
    throw new Error(
      "observe: since " + from + " is past the last event (next is " + next +
        ")",
    );
  }
  const events = opts.events === false ? [] : agentEventsSince(from);
  const missed = opts.events === false ?
    0 :
    Math.max(0, next - EVENT_MAX - from);
  if (opts.events !== false && opts.since === undefined) {
    agentStore.eventRead = next;
  }
  const wantMap = opts.map === true ||
    (typeof opts.map === "number" && opts.map > 0);
  const map = wantMap ?
    agentMap(
      typeof opts.map === "number" ? opts.map : MAP_DEFAULT_SIZE,
      opts.truth !== false,
    ) :
    null;

  if (opts.report !== undefined) {
    const facts: AgentFacts = {
      state: agentState(),
      status: agentStatus(opts.truth !== false),
      ui: agentUIFacts(),
      map,
      entities: ents.map(agentEntityFacts),
      more: ents.more ?? 0,
      missed,
      events,
      next,
    };
    Object.assign(opts.report, facts);
  }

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

  const status = agentStatusText(opts.truth !== false);
  const ui = agentUIText();
  let s = status;
  if (ui !== "ui=game") s += "\n" + ui;
  if (map !== null) s += "\n" + agentMapText(map);
  for (const e of ents) s += "\n" + agentEntityLine(e);
  if ((ents.more ?? 0) > 0) s += "\n(+" + ents.more + " farther)";
  if (missed > 0) s += "\n(" + missed + " earlier events are gone)";
  for (const ev of events) s += "\n" + ev;
  return s;
}
/**
 * The state hash of the server's Worker (its probe runs state_hash.ts there)
 * with this client's stats. Two runs from the same seed and actions give the
 * same hash. '' without a local server.
 */
export async function agentStateHashNow(): Promise<string> {
  const worker = agentServerWorker();
  if (worker === null) return "";
  return await worker.probe("stateHash", cl.stats.slice()) as string;
}
