/** Command-line and statistics helpers shared by the benchmarks. */

/** The argument after name, else def */
export function arg(name: string, def: string): string {
  const i = Deno.args.indexOf(name);
  return i >= 0 && i + 1 < Deno.args.length ? Deno.args[i + 1] : def;
}

/** The middle value (the upper one of an even count); a is left as it is */
export function median(a: readonly number[]): number {
  const s = a.toSorted((x, y) => x - y);
  return s[s.length >> 1];
}

/** A deterministic PRNG, so that every run draws the same numbers */
export function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
