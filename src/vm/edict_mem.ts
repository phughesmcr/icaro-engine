/**
 * Edicts: the Edict class, the word blocks a program's edicts are rows of, the
 * numbering between an edict, its number and its pointer in the program
 * (NUM_FOR_EDICT, EDICT_TO_PROG, PROG_TO_EDICT), and progs.h's E_FLOAT and
 * E_INT as functions (prEdictFloat). The edicts belong to the active VM
 * (progs.ts).
 *
 * Origin: WinQuake/progs.h; QuakeSpasm Quake/progs.h; Ironwail Quake/progs.h; WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/progs.h
 *
 * @module
 */

import { Link } from "../sim/link.ts";
import { EntityState } from "../sim/entity_types.ts";
import { OFS_RETURN } from "./opcodes.ts";
import { EntVars } from "./entvars.ts";
import {
  EdictFieldAccessor,
  type EdictTable,
  prHostError,
  qcvm,
  svServer,
} from "./progs.ts";

export const MAX_ENT_LEAFS = 16;

// Edict - entity dictionary entry
/** @see WinQuake/progs.h edict_t */
export class Edict {
  // The fields here and in EdictFieldAccessor (progs.ts) are `declare`d: emitted class
  // fields start as undefined, which widens V8's field representations, and
  // the server reads these on every frame.
  /** entity number (replaces pointer arithmetic) */
  declare index: number;
  declare free: boolean;
  /** linked to a division node or leaf */
  declare area: Link;
  /** @see WinQuake/progs.h edict_t.num_leafs */
  declare numLeafs: number;
  declare leafnums: Int32Array;
  declare baseline: EntityState;
  /** sv.time when the object was freed */
  declare freetime: number;
  /** johnfitz -- ENTALPHA_* byte, from the "alpha" key or field */
  declare alpha: number;
  /**
   * A map's traileffect and emiteffect, when the progs declares no
   * .traileffectnum or .emiteffectnum to hold them (QSS adds the fields)
   * @see Quakespasm-Spiked Quake/pr_edict.c ED_ParseEdict
   */
  declare traileffectnum: number;
  declare emiteffectnum: number;
  /**
   * Ironwail progs.h: mod overrides waterlevel (physics.ts
   * SV_Physics_Client). As in the C, ED_ClearEdict leaves it and
   * sendforcewater alone; each svSpawnServer makes new edicts.
   */
  declare forcewater: boolean;
  /** Ironwail: forcewater has changed and needs to be sent to the client */
  declare sendforcewater: boolean;
  /** johnfitz -- send time until nextthink to client for better lerp timing */
  declare sendinterval: boolean;
  /**
   * Not in C: a MOVETYPE_PUSH entity that has been seen moving by its velocity
   * since it was spawned, which the client tells from one moved by setorigin
   * (svPushStopWire, pusher_stop.ts)
   */
  declare pushSeen: boolean;
  /** The pusher's stop moment last sent, in ms, 0 for none (svPushStopWire) */
  declare pushMoment: number;
  /** v.frame and the think time before the last think (physics.ts) */
  declare oldframe: number;
  declare oldthinktime: number;
  declare _fieldBuffer: ArrayBuffer;
  declare _fieldAccessor: EdictFieldAccessor;
  /** the accessor's views, for the interpreter's field opcodes */
  declare _intView: Int32Array;
  declare _floatView: Float32Array;
  /** C exported fields from progs (entvars_t) */
  declare v: EntVars;
  /** slots of field data, for clearing and edGrowEdicts */
  declare _entityfields: number;

  /**
   * @param block - the table's word block, whose row `index` this edict's
   * fields view; without one the edict has a buffer of its own
   */
  constructor(
    index: number,
    entityfields: number,
    block: WordBlock | null = null,
  ) {
    this.index = index;
    this.free = false;

    this.area = new Link();

    this.numLeafs = 0;
    // Deliberate deviation (Ironwail edict_t): int leaf numbers, since
    // BSP2 maps may have more than 32767 leafs. The C holds shorts.
    this.leafnums = new Int32Array(MAX_ENT_LEAFS);

    this.baseline = new EntityState();

    this.freetime = 0.0;

    this.alpha = 0; // Ironwail edict_t
    this.traileffectnum = 0;
    this.emiteffectnum = 0;
    this.forcewater = false; // Ironwail edict_t
    this.sendforcewater = false;
    this.sendinterval = false; // QuakeSpasm progs.h edict_t
    this.pushSeen = false;
    this.pushMoment = 0;
    this.oldframe = 0.0;
    this.oldthinktime = 0.0;

    // The field data: entityfields int/float slots, the v (entvars) fields
    // and then the progs' own. In a table they are the edict's row of the
    // block, as C's sv.edicts is one allocation.
    this._fieldBuffer = block !== null ?
      block.ints.buffer as ArrayBuffer :
      new ArrayBuffer(entityfields * 4);
    this._fieldAccessor = new EdictFieldAccessor(
      this._fieldBuffer,
      block !== null ? index * block.words * 4 : 0,
      entityfields,
    );
    this._intView = this._fieldAccessor._intView;
    this._floatView = this._fieldAccessor._floatView;

    this.v = new EntVars(this._fieldAccessor);

    this._entityfields = entityfields;
  }

  // Clear entity variable fields (memset &e->v to 0)
  clearFields(): void {
    this._fieldAccessor.clearAll();
  }

  /**
   * Back to a new edict's state, as Ironwail zeroes a whole edict_t (and sets
   * baseline.scale to ENTSCALE_DEFAULT) when it takes one past num_edicts. A
   * load (hostLoadgameF) leaves edicts the map spawned there.
   * @see Ironwail Quake/pr_edict.c ED_Alloc
   */
  reset(): void {
    this.free = false;
    this.area.prev = this.area;
    this.area.next = this.area;
    this.numLeafs = 0;
    this.leafnums.fill(0);
    this.baseline.copyFrom(NEW_BASELINE);
    this.freetime = 0.0;
    this.alpha = 0;
    this.traileffectnum = 0;
    this.emiteffectnum = 0;
    this.forcewater = false;
    this.sendforcewater = false;
    this.sendinterval = false;
    this.pushSeen = false;
    this.pushMoment = 0;
    this.oldframe = 0.0;
    this.oldthinktime = 0.0;
    this.clearFields();
  }
}

/** A new edict's baseline, for Edict.reset; never written */
const NEW_BASELINE = new EntityState();

// typeSize[etype] - number of int/float slots per type
/**
 * Index 8 is ev_ext_integer: one slot, as QSS's pr_edict.c would have it (its
 * type_size has 8 entries, so reads past them) and FTEQW's qcc_cmdlib.c
 * type_size does. A def whose type has no entry is not saved or printed, as
 * Ironwail's ED_Write and ED_Print skip type >= NUM_TYPE_SIZES (QSS reads past
 * the table).
 * @see WinQuake/pr_edict.c type_size
 */
export const typeSize = [1, 1, 1, 3, 1, 1, 1, 1, 1];

// Edict number <-> pointer helpers
// In C these use byte pointer arithmetic on qcvm->edicts.
// In JS we use an array of Edict objects.

/**
 * The active VM's edicts (Ironwail's qcvm->edicts, num_edicts, max_edicts).
 * The server's are server/state.ts's Server, which core reaches through
 * progsDeps.
 */
export function prEdictTable(): EdictTable {
  const table = qcvm.edictTable;
  return table !== null ? table : svServer();
}

/** prEdictTable's edicts, for code that runs only once they are allocated */
export function prEdicts(): Edict[] {
  const edicts = prEdictTable().edicts;
  if (edicts === null) throw new Error("PR_Edicts: no map loaded");
  return edicts;
}

/** @see WinQuake/pr_edict.c EDICT_NUM */
export function prEdictNum(n: number): Edict {
  const sv = prEdictTable();
  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= sv.maxEdicts) {
    prHostError("prEdictNum: bad number " + n);
  }

  const edicts = prEdicts();
  if (n >= edicts.length) {
    edGrowEdicts(n + 1);
  }

  return edicts[n];
}

/**
 * Not in C, which allocates all sv.max_edicts edicts at map load. The field
 * data is allocated whole, as the table's word block (prAllocEdicts), but
 * the Edict records, each with its links, leafs and baseline, start smaller
 * (svSpawnServer) and grow here, up to sv.maxEdicts, each taking its row of
 * the block. edAlloc keeps one edict past sv.numEdicts, so prNextEdict
 * of the last edict is a free one, as with C's fixed array.
 */
export function edGrowEdicts(count: number): void {
  const maxEdicts = prEdictTable().maxEdicts;
  const edicts = prEdicts();
  if (count > maxEdicts) {
    count = maxEdicts;
  }
  const entityfields = edicts[0]._entityfields;
  const block = edBlock(edicts);
  // rows past the block (a test's table grown past its capacity) keep a
  // buffer of their own, as every edict did before the block
  const rows = block !== null ? block.capacity : 0;
  for (let i = edicts.length; i < count; i++) {
    edicts.push(new Edict(i, entityfields, i < rows ? block : null));
  }
}

/** A table's field data, one row an edict: `index * words + ofs` */
export interface WordBlock {
  readonly ints: Int32Array;
  readonly floats: Float32Array;
  /** the row stride */
  readonly words: number;
  /** how many rows */
  readonly capacity: number;
}

/** prAllocEdicts' edicts: the records, with the block their fields view */
export interface EdictRows extends Array<Edict> {
  block: WordBlock;
}

/** The block a table's edicts view, or null for one built by hand */
export function edBlock(edicts: Edict[]): WordBlock | null {
  const block = (edicts as Partial<EdictRows>).block;
  return block !== undefined ? block : null;
}

/** @see WinQuake/pr_edict.c NUM_FOR_EDICT */
export function prNumForEdict(e: Edict): number {
  const n = e.index;

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= prEdictTable().numEdicts) {
    prHostError("prNumForEdict: bad pointer");
  }

  return n;
}

/** @see WinQuake/progs.h NEXT_EDICT */
export function prNextEdict(e: Edict): Edict {
  return prEdicts()[e.index + 1];
}

/** @see WinQuake/progs.h EDICT_TO_PROG */
export function prEdictToProg(e: Edict): number {
  return e.index;
}

/**
 * C's PROG_TO_EDICT is pointer arithmetic into an array of sv.max_edicts
 * edicts, all zeroed at map load. sv.edicts grows on demand here (see
 * edGrowEdicts), so an edict number past the allocated ones but below
 * sv.maxEdicts grows the array, as prEdictNum does, and reads a zeroed edict.
 * Numbers outside [0, sv.maxEdicts) still return undefined: C reads past the
 * array there. prExecuteProgram turns the TypeError of an edict opcode, and
 * a builtin's PRBadEdictError, into a prRunError.
 * @see WinQuake/progs.h PROG_TO_EDICT
 */
export function prProgToEdict(e: number): Edict {
  const edicts = prEdicts();
  const ed = edicts[e];
  if (
    ed !== undefined || e < edicts.length ||
    e >= prEdictTable().maxEdicts ||
    // not in C: a client program's table grows at spawn only (edAlloc), so a
    // stray number can't allocate edicts
    qcvm.edictTable !== null
  ) {
    return ed;
  }

  edGrowEdicts(e + 1);
  return edicts[e];
}

// Edict field access helpers (match C macros)
// E_FLOAT, E_INT, E_VECTOR, E_STRING (prEdictFloat, prEdictInt, ...)

/** @see WinQuake/progs.h E_FLOAT */
export function prEdictFloat(e: Edict, o: number): number {
  return e._fieldAccessor.getFloat(o);
}

/** @see WinQuake/progs.h E_FLOAT */
export function prSetEdictFloat(e: Edict, o: number, v: number): void {
  e._fieldAccessor.setFloat(o, v);
}

/** @see WinQuake/progs.h E_INT */
export function prEdictInt(e: Edict, o: number): number {
  return e._fieldAccessor.getInt32(o);
}

/** @see WinQuake/progs.h E_INT */
export function prSetEdictInt(e: Edict, o: number, v: number): void {
  e._fieldAccessor.setInt32(o, v);
}

/** @see WinQuake/progs.h E_VECTOR */
export function prEdictVector(e: Edict, o: number): Float32Array {
  return e._fieldAccessor.getVector(o);
}

/**
 * A builtin's edict argument or global that names no edict. prExecuteProgram makes it
 * a prRunError, which this module can't call: exec.ts imports it.
 */
export class PRBadEdictError extends Error {
  constructor(readonly num: number) {
    super("bad edict number " + num);
  }
}

/**
 * PROG_TO_EDICT for a builtin or an FTE opcode, which reads the number from a global (self,
 * msg_entity, an argument).
 */
export function prBuiltinEdict(n: number): Edict {
  const ed = prProgToEdict(n);
  // Not in C, which reads past the edicts (FTEQW reads the world instead):
  // a builtin given an edict there is none of is a run error
  if (ed === undefined) {
    throw new PRBadEdictError(n);
  }
  return ed;
}

/** @see WinQuake/progs.h G_EDICT */
export function prGlobalEdict(o: number): Edict {
  return prBuiltinEdict(qcvm.prGlobalsInt[o]);
}

/** @see WinQuake/progs.h G_EDICTNUM */
export function prGlobalEdictNum(o: number): number {
  return prNumForEdict(prGlobalEdict(o));
}

/** @see WinQuake/pr_cmds.c RETURN_EDICT */
export function prReturnEdict(e: Edict): void {
  qcvm.prGlobalsInt[OFS_RETURN] = prEdictToProg(e);
}
