// Builds small progs.dat files from a description, as
// tools/formats/synthetic_bsp.ts writes maps: CI has no QuakeC compiler, and no
// .dat is committed. Not a test; no test-only imports.

import {
  MAX_PARMS,
  OFS_PARM0,
  PROG_EXTENDEDVERSION,
  PROG_SECONDARYVERSION16,
  PROG_SECONDARYVERSION32,
  PROG_VERSION,
} from "../../src/vm/opcodes.ts";

/** The first global slot past the system globals (progdefs.h globalvars_t) */
const FIRST_FREE_GLOBAL = 128;

/** A statement; an operand left out is 0 */
export type Statement = readonly [
  op: number,
  a?: number,
  b?: number,
  c?: number,
];

/** A globaldef or fielddef; `name` is an offset in the string table */
interface Def {
  type: number;
  ofs: number;
  name: number;
}

/** A global slot's initial value */
type GlobalValue = { ofs: number; float: number } | {
  ofs: number;
  int: number;
};

interface FunctionRecord {
  /** its first statement, or minus a builtin's number */
  first: number;
  parmStart: number;
  locals: number;
  /** an offset in the string table */
  name: number;
  /** each parm's size in slots */
  parms: number[];
}

export interface BuildOptions {
  crc: number;
  version?: number;
  entityfields?: number;
  bits?: 0 | 16 | 32;
  secondary?: number;
  compressed?: number;
}

export class ProgsWriter {
  strings = "\0";
  readonly stringOffsets = new Map([["", 0]]);
  readonly globals: GlobalValue[] = [];
  numglobals = FIRST_FREE_GLOBAL;
  readonly globaldefs: Def[] = [{ type: 0, ofs: 0, name: 0 }];
  readonly fielddefs: Def[] = [{ type: 0, ofs: 0, name: 0 }];
  // statement 0 and function 0 are empty
  readonly statements: Required<Statement>[] = [[0, 0, 0, 0]];
  readonly functions: FunctionRecord[] = [{
    first: 0,
    parmStart: 0,
    locals: 0,
    name: 0,
    parms: [],
  }];

  /** The offset of s in the string table */
  string(s: string): number {
    let ofs = this.stringOffsets.get(s);
    if (ofs === undefined) {
      ofs = this.strings.length;
      this.strings += s + "\0";
      this.stringOffsets.set(s, ofs);
    }
    return ofs;
  }

  /**
   * Reserves size global slots, named by a globaldef if name is not null, and
   * returns the first one's offset
   */
  global(name: string | null = null, type = 0, size = 1): number {
    const ofs = this.numglobals;
    this.numglobals += size;
    if (name !== null) {
      this.globaldefs.push({ type, ofs, name: this.string(name) });
    }
    return ofs;
  }

  /** A global holding the float v */
  float(v: number): number {
    const ofs = this.global();
    this.globals.push({ ofs, float: v });
    return ofs;
  }

  /** A global holding the int v */
  int(v: number): number {
    const ofs = this.global();
    this.globals.push({ ofs, int: v });
    return ofs;
  }

  /** A string constant: a global holding s's offset */
  stringConstant(s: string): number {
    return this.int(this.string(s));
  }

  field(name: string, type: number, ofs: number): void {
    this.fielddefs.push({ type, ofs, name: this.string(name) });
  }

  /** A builtin function; returns a global holding its function number */
  builtin(name: string, number: number): number {
    this.functions.push({
      first: -number,
      parmStart: 0,
      locals: 0,
      name: this.string(name),
      parms: [],
    });
    return this.int(this.functions.length - 1);
  }

  /**
   * A QuakeC function. parms is the number of one-slot parms, which are its
   * first locals. body is given the locals' offsets and returns its statements
   * as [ op, a, b, c ]; end it with OP_DONE or OP_RETURN. Returns a global
   * holding the function number, and the number.
   */
  function(
    name: string,
    { parms = 0, locals = parms }: { parms?: number; locals?: number },
    body: (slots: number[]) => readonly Statement[],
  ): { global: number; number: number } {
    if (parms > MAX_PARMS || parms > locals) {
      throw new Error("ProgsWriter: bad parms");
    }
    const parmStart = this.global(null, 0, locals);
    const slots = Array.from({ length: locals }, (_, i) => parmStart + i);
    const first = this.statements.length;
    for (const [op, a = 0, b = 0, c = 0] of body(slots)) {
      this.statements.push([op, a, b, c]);
    }
    this.functions.push({
      first,
      parmStart,
      locals,
      name: this.string(name),
      parms: new Array(parms).fill(1),
    });
    const number = this.functions.length - 1;
    return { global: this.int(number), number };
  }

  /**
   * The progs.dat bytes, as an ArrayBuffer. `bits` 16 or 32 writes FTE's
   * version 7 with its 16- or 32-bit statements and defs (the 32-bit ones are
   * wider on disk, not in what they can say here); a bad `secondary` or
   * `compressed` writes the header of a file the VM must refuse.
   */
  build({
    crc,
    version = PROG_VERSION,
    entityfields = 128,
    bits = 0,
    secondary = bits === 32 ? PROG_SECONDARYVERSION32 : PROG_SECONDARYVERSION16,
    compressed = 0,
  }: BuildOptions): ArrayBuffer {
    if (bits !== 0) version = PROG_EXTENDEDVERSION;
    const strings = Uint8Array.from(this.strings, (c) => c.charCodeAt(0));
    const statementSize = bits === 32 ? 16 : 8;
    const defSize = bits === 32 ? 12 : 8;
    const lumps = [
      [this.statements.length, statementSize],
      [this.globaldefs.length, defSize],
      [this.fielddefs.length, defSize],
      [this.functions.length, 28 + MAX_PARMS],
      [strings.length, 1],
      [this.numglobals, 4],
    ];
    const header = (bits !== 0 ? 23 : 15) * 4;
    const offsets: number[] = [];
    let size = header;
    for (const [count, bytes] of lumps) {
      offsets.push(size);
      size += (count * bytes + 3) & ~3;
    }

    const out = new ArrayBuffer(size);
    const view = new DataView(out);
    view.setInt32(0, version, true);
    view.setInt32(4, crc, true);
    lumps.forEach(([count], i) => {
      view.setInt32(8 + i * 8, offsets[i], true);
      view.setInt32(12 + i * 8, count, true);
    });
    view.setInt32(56, entityfields, true);
    if (bits !== 0) {
      view.setInt32(84, compressed, true);
      view.setInt32(88, secondary, true);
    }

    this.statements.forEach(([op, a, b, c], i) => {
      const o = offsets[0] + i * statementSize;
      if (bits === 32) {
        view.setUint32(o, op, true);
        view.setInt32(o + 4, a, true);
        view.setInt32(o + 8, b, true);
        view.setInt32(o + 12, c, true);
        return;
      }
      view.setUint16(o, op, true);
      view.setInt16(o + 2, a, true);
      view.setInt16(o + 4, b, true);
      view.setInt16(o + 6, c, true);
    });

    for (
      const [defs, start] of [
        [this.globaldefs, offsets[1]],
        [this.fielddefs, offsets[2]],
      ] as const
    ) {
      defs.forEach((def, i) => {
        const o = start + i * defSize;
        if (bits === 32) {
          view.setUint32(o, def.type, true);
          view.setUint32(o + 4, def.ofs, true);
          view.setInt32(o + 8, def.name, true);
          return;
        }
        view.setUint16(o, def.type, true);
        view.setUint16(o + 2, def.ofs, true);
        view.setInt32(o + 4, def.name, true);
      });
    }

    this.functions.forEach((f, i) => {
      const o = offsets[3] + i * (28 + MAX_PARMS);
      view.setInt32(o, f.first, true);
      view.setInt32(o + 4, f.parmStart, true);
      view.setInt32(o + 8, f.locals, true);
      view.setInt32(o + 16, f.name, true);
      view.setInt32(o + 24, f.parms.length, true);
      f.parms.forEach((n, j) => view.setUint8(o + 28 + j, n));
    });

    new Uint8Array(out, offsets[4], strings.length).set(strings);

    for (const g of this.globals) {
      const o = offsets[5] + g.ofs * 4;
      if ("float" in g) view.setFloat32(o, g.float, true);
      else view.setInt32(o, g.int, true);
    }

    return out;
  }
}

/** The global slot of a function call's parm i */
export function parm(i: number): number {
  return OFS_PARM0 + i * 3;
}

/** qcvm.prCode for a test's statements, after those of `before` */
export function statementCode(
  statements: readonly { op: number; a: number; b: number; c: number }[],
  before: ArrayLike<number> = [],
): Int32Array<ArrayBuffer> {
  const added = statements.flatMap(({ op, a, b, c }) => [op, a, b, c]);
  const code = new Int32Array(before.length + added.length);
  code.set(before);
  code.set(added, before.length);
  return code;
}
