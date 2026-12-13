// Seeded fuzzing of the message parsers (audit finding S10): random bytes and
// mutations of valid messages. A case depends only on its seed and the corpus.
// @ts-nocheck: converted from JavaScript, not typed yet

/** mulberry32: integer arithmetic only, so a seed repeats everywhere */
export function FZ_Rng(seed) {
  let a = seed | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const int = (n) => next() % n;
  return { int, byte: () => int(256), pick: (list) => list[int(list.length)] };
}

/** The bytes `write` puts in a sizebuf with the MSG_Write functions */
export function FZ_Bytes(write) {
  const sb = {
    allowoverflow: false,
    overflowed: false,
    data: new Uint8Array(4096),
    maxsize: 4096,
    cursize: 0,
  };
  write(sb);
  return sb.data.slice(0, sb.cursize);
}

export function FZ_Concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function randomBytes(rng, length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = rng.byte();
  return out;
}

// the values that make bad lengths, counts and indices
const EDGE_BYTES = [0, 1, 0x7f, 0x80, 0xfe, 0xff];
const EDGE_SHORTS = [0, 0x7fff, 0x8000, 0xffff, 0x7d00, 4096];

function mutate(rng, message) {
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

/**
 * The case for `seed`. The corpus is:
 * - commands: whole valid commands, whose bytes a parser must read exactly
 * - bad: commands that must be refused (bad lengths, out-of-range indices)
 * - opcodes: command bytes that must be refused
 * - captured: whole messages as the engine wrote them, only to be mutated
 * `mustFail` is set when the parser has to refuse the message; the other
 * kinds may be valid.
 */
export function FZ_Case(seed, corpus) {
  const rng = FZ_Rng(seed);
  const some = () => {
    const list = [];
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

const hex = (bytes) =>
  Array.from(
    bytes.subarray(0, 200),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("") + (bytes.length > 200 ? "..." : "");

/**
 * Calls run(case, seed) for the seeds 1 to count. A failure is rethrown with
 * its seed, kind and bytes.
 */
export function FZ_Run({ count, corpus }, run) {
  for (let seed = 1; seed <= count; seed++) {
    const c = FZ_Case(seed, corpus);
    try {
      run(c, seed);
    } catch (e) {
      throw new Error(
        `fuzz seed ${seed} (${c.kind}, ${c.bytes.length} bytes ` +
          `${hex(c.bytes)}): ${e.stack ?? e}`,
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
export function FZ_BoundReads(msgState, limit = 100000) {
  const keys = ["msgReadCount", "msgBadRead"];
  const values = {};
  let writes = 0;
  for (const key of keys) {
    values[key] = msgState[key];
    Object.defineProperty(msgState, key, {
      configurable: true,
      enumerable: true,
      get: () => values[key],
      set(v) {
        if (++writes > limit) {
          throw new Error("hang: over " + limit + " reads of one message");
        }
        values[key] = v;
      },
    });
  }
  return {
    reset() {
      writes = 0;
    },
    restore() {
      for (const key of keys) {
        Object.defineProperty(msgState, key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: values[key],
        });
      }
    },
  };
}

/**
 * The hang guard for a trace: a vector whose components throw after `limit`
 * reads, so a loop that keeps rereading a trace's end fails instead of hanging.
 */
export function FZ_BoundVec(values, limit = 100000) {
  let reads = 0;
  const vec = { length: values.length };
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
export function FZ_Quiet() {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  return () => Object.assign(console, saved);
}
