// Origin: Icaro
// The agent's server truth: plain records of the server's edicts and the
// reads that need its world. It runs where the server does (with a Worker, as
// probes), so both modes read the same records. No client imports.

import { sv } from "../../../src/server/state.ts";
import { svMoveInto } from "../../../src/sim/world.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { MOVE_NORMAL, Trace } from "../../../src/sim/trace.ts";
import { vec3Origin } from "../../../src/sim/mathlib.ts";

/** An edict as the harness reads it, in QuakeC's names */
export interface AgentServerEdict {
  v: {
    classname: string;
    model: string;
    origin: Float32Array;
    absmin: Float32Array;
    absmax: Float32Array;
    velocity: Float32Array;
    health: number;
    flags: number;
    frame: number;
    impulse: number;
    movetype: number;
    solid: number;
    takedamage: number;
    /** its next think (a mover's by its own clock, ltime), 0 or less for none */
    nextthink: number;
  };
  /** a renamed secret door keeps its use function (doors.qc) */
  secretDoor: boolean;
}

/** The record of edict `num`, or null for none, a free one or no server */
export function agentServerEdict(num: number): AgentServerEdict | null {
  if (sv.active !== true || num >= sv.numEdicts) return null;
  const ed = sv.edicts![num]; // an active server has its edicts
  if (ed === undefined || ed === null || ed.free === true) return null;
  const v = ed.v;
  const classname = prGetString(v.classname);
  let secretDoor = false;
  if (classname === "door" && v.use !== 0) {
    const use = qcvm.prFunctions[v.use]; // loaded with the server
    secretDoor = prGetString(use.sName) === "fd_secret_use";
  }
  return {
    v: {
      classname,
      model: prGetString(v.model),
      origin: Float32Array.from(v.origin),
      absmin: Float32Array.from(v.absmin),
      absmax: Float32Array.from(v.absmax),
      velocity: Float32Array.from(v.velocity),
      health: v.health,
      flags: v.flags,
      frame: v.frame,
      impulse: v.impulse,
      movetype: v.movetype,
      solid: v.solid,
      takedamage: v.takedamage,
      nextthink: v.nextthink,
    },
    secretDoor,
  };
}

/** Every edict's record by number, [] without a server */
export function agentServerEdicts(): (AgentServerEdict | null)[] {
  if (sv.active !== true) return [];
  const list: (AgentServerEdict | null)[] = [];
  for (let i = 0; i < sv.numEdicts; i++) list.push(agentServerEdict(i));
  return list;
}

/** What a line from the player's eye hits: the edict's number, or -1 */
export interface AgentUseTrace {
  ent: number;
  endpos: Float32Array;
}

const useTrace = new Trace();
const useEye = new Float32Array(3);
const useAt = new Float32Array(3);

/** A MOVE_NORMAL line from `eye` to `at`, past the player (edict 1) */
export function agentServerUseTrace(
  eye: ArrayLike<number>,
  at: ArrayLike<number>,
): AgentUseTrace {
  useEye.set(eye);
  useAt.set(at);
  const player = sv.edicts![1]; // a local game has its player
  svMoveInto(
    sv.world,
    useEye,
    vec3Origin,
    vec3Origin,
    useAt,
    MOVE_NORMAL,
    player,
    useTrace,
  );
  return {
    ent: useTrace.ent === null ? -1 : sv.edicts!.indexOf(useTrace.ent),
    endpos: Float32Array.from(useTrace.endpos),
  };
}
