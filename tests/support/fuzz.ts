// Seeded fuzzing of the message parsers (audit finding S10): random bytes and
// mutations of valid messages. A case depends only on its seed and the corpus.

import type { msgState } from "../../src/net/msg_read.ts";
import { SizeBuf } from "../../src/net/sizebuf.ts";

/** mulberry32: integer arithmetic only, so a seed repeats everywhere */
export function FZ_Rng(seed: number) {
  let a = seed | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const int = (n: number) => next() % n;
  return {
    int,
    byte: () => int(256),
    pick: <T>(list: ArrayLike<T>) => list[int(list.length)],
  };
}
type Rng = ReturnType<typeof FZ_Rng>;

/** The bytes `write` puts in a sizebuf with the MSG_Write functions */
export function FZ_Bytes(write: (sb: SizeBuf) => void): Uint8Array {
  const sb = new SizeBuf({ size: 4096 });
  write(sb);
  return sb.data.slice(0, sb.cursize);
}

export function FZ_Concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function randomBytes(rng: Rng, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = rng.byte();
  return out;
}

// the values that make bad lengths, counts and indices
const EDGE_BYTES = [0, 1, 0x7f, 0x80, 0xfe, 0xff];
const EDGE_SHORTS = [0, 0x7fff, 0x8000, 0xffff, 0x7d00, 4096];

function mutate(rng: Rng, message: Uint8Array): Uint8Array {
  let out = Array.from(message);
  const edits = 1 + rng.int(4);
  for (let i = 0; i < edits; i++) {
    const at = rng.int(out.length + 1);
    switch (rng.int(6)) {
      case 0:
        out[at] = rng.pick(EDGE_BYTES);
        break;
      case 1: {
        const value = rng.pick(EDGE_SHORTS);
        out[at] = value & 0xff;
        out[at + 1] = value >> 8;
        break;
      }
      case 2:
        out[at] = rng.byte();
        break;
      case 3:
        out.splice(at, 0, ...randomBytes(rng, 1 + rng.int(4)));
        break;
      case 4:
        out.splice(at, 1 + rng.int(4));
        break;
      default:
        out = out.slice(0, at);
    }
  }
  return Uint8Array.from(out, (b) => b ?? 0);
}

export interface FuzzCorpus {
  /** whole valid commands, whose bytes a parser must read exactly */
  commands: Uint8Array[];
  /** commands that must be refused (bad lengths, out-of-range indices) */
  bad: Uint8Array[];
  /** command bytes that must be refused */
  opcodes: ArrayLike<number>;
  /** whole messages as the engine wrote them, only to be mutated */
  captured: Uint8Array[];
}

export interface FuzzCase {
  kind: "random" | "valid" | "truncated" | "opcode" | "bad" | "mutated";
  bytes: Uint8Array;
  /** the parser has to refuse the message; the other cases may be valid */
  mustFail: boolean;
}

/** The case for `seed` */
export function FZ_Case(seed: number, corpus: FuzzCorpus): FuzzCase {
  const rng = FZ_Rng(seed);
  const some = () => {
    const list: Uint8Array[] = [];
    for (let i = rng.int(3); i > 0; i--) list.push(rng.pick(corpus.commands));
    return list;
  };
  const roll = rng.int(100);
  if (roll < 15) {
    const bytes = randomBytes(rng, rng.int(96));
    // half start as a real command, so the bytes reach its handler
    if (bytes.length > 0 && rng.int(2) === 0) {
      bytes[0] = rng.pick(corpus.commands)[0];
    }
    return { kind: "random", bytes, mustFail: false };
  }
  if (roll < 25) {
    const bytes = FZ_Concat([...some(), rng.pick(corpus.commands)]);
    return { kind: "valid", bytes, mustFail: false };
  }
  if (roll < 45) {
    let last = rng.pick(corpus.commands);
    while (last.length < 2) last = rng.pick(corpus.commands);
    const cut = last.subarray(0, 1 + rng.int(last.length - 1));
    return {
      kind: "truncated",
      bytes: FZ_Concat([...some(), cut]),
      mustFail: true,
    };
  }
  if (roll < 55) {
    const bytes = FZ_Concat([
      ...some(),
      Uint8Array.of(rng.pick(corpus.opcodes)),
      randomBytes(rng, rng.int(16)),
    ]);
    return { kind: "opcode", bytes, mustFail: true };
  }
  if (roll < 70) {
    const bytes = FZ_Concat([...some(), rng.pick(corpus.bad)]);
    return { kind: "bad", bytes, mustFail: true };
  }
  const whole = corpus.captured.length > 0 && rng.int(2) === 0 ?
    rng.pick(corpus.captured) :
    FZ_Concat([...some(), rng.pick(corpus.commands)]);
  return { kind: "mutated", bytes: mutate(rng, whole), mustFail: false };
}

const hex = (bytes: Uint8Array) =>
  Array.from(
    bytes.subarray(0, 200),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("") + (bytes.length > 200 ? "..." : "");

/**
 * Calls run(case, seed) for the seeds 1 to count. A failure is rethrown with
 * its seed, kind and bytes.
 */
export function FZ_Run(
  { count, corpus }: { count: number; corpus: FuzzCorpus },
  run: (c: FuzzCase, seed: number) => void,
): void {
  for (let seed = 1; seed <= count; seed++) {
    const c = FZ_Case(seed, corpus);
    try {
      run(c, seed);
    } catch (e) {
      throw new Error(
        `fuzz seed ${seed} (${c.kind}, ${c.bytes.length} bytes ` +
          `${hex(c.bytes)}): ${e instanceof Error ? e.stack : e}`,
      );
    }
  }
}

/**
 * The hang guard: a synchronous loop can't be timed out, but one that goes on
 * reading the message moves msgState.msgReadCount, or past its end sets
 * msgBadRead. Throws after `limit` such writes; call reset() before each case
 * and restore() at the end.
 */
export function FZ_BoundReads(
  state: Pick<typeof msgState, "msgReadCount" | "msgBadRead">,
  limit = 100000,
) {
  const keys = ["msgReadCount", "msgBadRead"] as const;
  const values = new Map<string, unknown>();
  let writes = 0;
  for (const key of keys) {
    values.set(key, state[key]);
    Object.defineProperty(state, key, {
      configurable: true,
      enumerable: true,
      get: () => values.get(key),
      set(v: unknown) {
        if (++writes > limit) {
          throw new Error("hang: over " + limit + " reads of one message");
        }
        values.set(key, v);
      },
    });
  }
  return {
    reset() {
      writes = 0;
    },
    restore() {
      for (const key of keys) {
        Object.defineProperty(state, key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: values.get(key),
        });
      }
    },
  };
}

/**
 * The hang guard for a trace: a vector whose components throw after `limit`
 * reads, so a loop that keeps rereading a trace's end fails instead of hanging.
 */
export function FZ_BoundVec(
  values: ArrayLike<number>,
  limit = 100000,
): number[] {
  let reads = 0;
  const vec: number[] = [];
  for (let i = 0; i < values.length; i++) {
    Object.defineProperty(vec, i, {
      enumerable: true,
      get() {
        if (++reads > limit) {
          throw new Error("hang: over " + limit + " reads of one vector");
        }
        return values[i];
      },
    });
  }
  return vec;
}

/** Silences the console, where every refused message prints; returns the undo */
export function FZ_Quiet(): () => void {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  return () => {
    Object.assign(console, saved);
  };
}
