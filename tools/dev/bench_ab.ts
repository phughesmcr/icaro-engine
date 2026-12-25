/**
 * Bench A/B: `deno task bench-ab <bench> --ref <commit>` runs one tools/bench/
 * benchmark alternately on an export of a commit (checkout.ts) and on the
 * working tree, a fresh process each time, and reports each timing's median and
 * spread on both. It exits with 1 if a checksum differs or a run fails, and with
 * 2 for a bad command line. Each side runs its own tree's bench script.
 * Web-only: no C counterpart.
 */

import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Dev_Checkout, Dev_ResolveRef } from "./checkout.ts";
import { dev_temp_dir } from "./temp_dir.ts";

export type BenchAbSide = "base" | "tree";

export type BenchAbOutput = {
  /** by "<map> <field>", or the field alone for a bench without maps */
  timings: Map<string, number>;
  checksums: Map<string, string>;
  /** every other value: counts that a bench reports beside its times */
  others: Map<string, string>;
  /** the lines printed before the JSON, such as a skipped map */
  notes: string[];
};

export type BenchAbStat = { median: number; min: number; max: number };

export type BenchAbTiming = {
  name: string;
  /** null if no run on that side had it */
  base: BenchAbStat | null;
  tree: BenchAbStat | null;
};

export type BenchAbResult = {
  timings: BenchAbTiming[];
  /** how many checksums the runs reported */
  checksums: number;
  /** one line each; any of them fails the comparison */
  mismatches: string[];
  /** other values that differ, which don't fail it */
  differences: string[];
  notes: string[];
};

export type BenchAbOptions = {
  rounds?: number; // timed runs a side (default 5)
  /** Runs that precede the timed ones on each side, left out of the times */
  warmup?: number; // default 1
  progress?: (side: BenchAbSide, round: number) => void; // round 0: warm-up
};

const CHECKSUM = /(^|_)(checksum|check|hash)$/;
const TIME = /(^|_)(ms|us)(_|$)/;
const SIDES: BenchAbSide[] = ["base", "tree"];
const LABELS: Record<BenchAbSide, string> = {
  base: "base",
  tree: "working tree",
};

/**
 * Reads what `<bench>_bench -json` printed. render_bench's fields are names
 * of what it timed, all in microseconds; elsewhere a time says ms or us.
 */
export function bench_ab_parse(bench: string, stdout: string): BenchAbOutput {
  const lines = stdout.split("\n");
  const start = lines.findIndex((line) => line.startsWith("{"));
  if (start === -1) throw new Error(bench + ": no JSON in its output");

  const out: BenchAbOutput = {
    timings: new Map(),
    checksums: new Map(),
    others: new Map(),
    notes: lines.slice(0, start).filter((line) => line.trim() !== ""),
  };
  const read = (value: object, prefix: string) => {
    for (const [field, v] of Object.entries(value)) {
      const name = prefix + field;
      if (typeof v === "object" && v !== null) read(v, name + " ");
      else if (CHECKSUM.test(field)) out.checksums.set(name, String(v));
      else if (
        typeof v === "number" && (bench === "render" || TIME.test(field))
      ) out.timings.set(name, v);
      else out.others.set(name, String(v));
    }
  };
  read(JSON.parse(lines.slice(start).join("\n")), "");
  return out;
}

/** The median, lowest and highest of one or more values */
export function bench_ab_stat(values: number[]): BenchAbStat {
  const s = values.toSorted((a, b) => a - b);
  const mid = s.length >> 1;
  return {
    median: s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2,
    min: s[0],
    max: s[s.length - 1],
  };
}

type Runs = Record<BenchAbSide, BenchAbOutput[]>;

function names(runs: Runs, of: "timings" | "checksums" | "others"): string[] {
  const all = SIDES.flatMap((side) => runs[side]);
  return [...new Set(all.flatMap((run) => [...run[of].keys()]))];
}

/** A line for a value that isn't the same in every run of both sides */
function differing(runs: Runs, of: "checksums" | "others"): string[] {
  const lines: string[] = [];
  for (const name of names(runs, of)) {
    const seen = SIDES.map((side) => [
      ...new Set(runs[side].map((run) => run[of].get(name) ?? "none")),
    ]);
    if (new Set(seen.flat()).size === 1) continue;
    lines.push(
      name + ": " +
        SIDES.map((side, i) => LABELS[side] + " " + seen[i].join(" and "))
          .join(", "),
    );
  }
  return lines;
}

/**
 * Runs base, tree, base, tree and so on, one at a time, and compares what they
 * printed. run resolves with one run's stdout. A checksum has to be the same in
 * every run, warm-ups included, on both sides.
 */
export async function bench_ab(
  bench: string,
  run: (side: BenchAbSide) => Promise<string>,
  { rounds = 5, warmup = 1, progress }: BenchAbOptions = {},
): Promise<BenchAbResult> {
  const all: Runs = { base: [], tree: [] };
  const timed: Runs = { base: [], tree: [] };
  for (let i = 1 - warmup; i <= rounds; i++) {
    for (const side of SIDES) {
      progress?.(side, Math.max(i, 0));
      const out = bench_ab_parse(bench, await run(side));
      all[side].push(out);
      if (i > 0) timed[side].push(out);
    }
  }

  const stat = (side: BenchAbSide, name: string) => {
    const values = timed[side].map((out) => out.timings.get(name))
      .filter((v) => v !== undefined);
    return values.length > 0 ? bench_ab_stat(values) : null;
  };
  const timings = names(timed, "timings").map((name) => ({
    name,
    base: stat("base", name),
    tree: stat("tree", name),
  }));
  if (timings.length === 0) throw new Error(bench + ": no timings");

  const notes = SIDES.flatMap((side) =>
    all[side].flatMap((out) => out.notes.map((n) => LABELS[side] + ": " + n))
  );
  return {
    timings,
    checksums: names(all, "checksums").length,
    mismatches: differing(all, "checksums"),
    differences: differing(all, "others"),
    notes: [...new Set(notes)],
  };
}

const short = (v: number) => String(+v.toPrecision(4));

function cell(stat: BenchAbStat | null): string {
  if (stat === null) return "-";
  return `${short(stat.median)} [${short(stat.min)}..${short(stat.max)}]`;
}

/** The tree's median against the base's, in per cent */
function delta({ base, tree }: BenchAbTiming): string {
  if (base === null || tree === null || base.median === 0) return "-";
  const d = (tree.median / base.median - 1) * 100;
  return (d >= 0 ? "+" : "") + d.toFixed(1) + "%";
}

/** The result as the table and checksum verdict the task prints */
export function bench_ab_format(result: BenchAbResult): string {
  const rows = [
    ["median [min..max]", "base", "working tree", "delta"],
    ...result.timings.map((t) => [
      t.name,
      cell(t.base),
      cell(t.tree),
      delta(t),
    ]),
  ];
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((row) => row[i].length))
  );
  const lines = rows.map((row) =>
    row.map((v, i) => i === 0 ? v.padEnd(widths[i]) : v.padStart(widths[i]))
      .join("  ")
  );
  const list = (title: string, items: string[]) => {
    if (items.length > 0) lines.push(title, ...items.map((s) => "  " + s));
  };
  list("notes:", result.notes);
  list("other values that differ:", result.differences);
  if (result.mismatches.length > 0) {
    list("CHECKSUM MISMATCH:", result.mismatches);
  } else if (result.checksums === 0) {
    lines.push("checksums: this bench has none, so nothing was checked");
  } else {
    lines.push(`checksums: all ${result.checksums} match`);
  }
  return lines.join("\n");
}

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const decoder = new TextDecoder();

function benches(): string[] {
  const found: string[] = [];
  for (const entry of Deno.readDirSync(join(ROOT, "tools", "bench"))) {
    const m = /^(\w+)_bench\.[jt]s$/.exec(entry.name);
    if (m !== null) found.push(m[1]);
  }
  return found.sort();
}

/** A tree's script for a bench: TypeScript, or JavaScript if it has none */
async function benchScript(dir: string, bench: string): Promise<string> {
  const name = `${bench}_bench`;
  for await (const entry of Deno.readDir(join(dir, "tools", "bench"))) {
    if (entry.name === name + ".ts") return `tools/bench/${name}.ts`;
  }
  return `tools/bench/${name}.js`;
}

async function benchRun(
  dir: string,
  script: string,
  flags: string[],
): Promise<string> {
  // a relative data folder would name a different one in each tree
  const data = Deno.env.get("ICARO_DATA");
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--no-prompt",
      "--allow-read",
      "--allow-env=ICARO_DATA,HOME,USERPROFILE",
      script,
      "-json",
      ...flags,
    ],
    cwd: dir,
    env: data !== undefined && data !== "" ? { ICARO_DATA: resolve(data) } : {},
  }).output();
  if (code !== 0) {
    throw new Error(
      `${script} failed (${code}) in ${dir}:\n` +
        decoder.decode(stderr).slice(-4000),
    );
  }
  return decoder.decode(stdout);
}

/** The command line; throws with what is wrong with it */
export function bench_ab_args(argv: string[], known: string[]) {
  const dashes = argv.indexOf("--");
  const { values, positionals } = parseArgs({
    args: dashes === -1 ? argv : argv.slice(0, dashes),
    allowPositionals: true,
    options: {
      ref: { type: "string" },
      rounds: { type: "string", default: "5" },
    },
  });
  const [bench] = positionals;
  if (positionals.length !== 1 || known.includes(bench) === false) {
    throw new Error("name one bench: " + known.join(", "));
  }
  if (values.ref === undefined) throw new Error("--ref <commit> is needed");
  const rounds = Number(values.rounds);
  if (Number.isInteger(rounds) === false || rounds < 1) {
    throw new Error("--rounds is a whole number from 1");
  }
  const flags = dashes === -1 ? [] : argv.slice(dashes + 1);
  return { bench, ref: values.ref, rounds, flags };
}

async function main(argv: string[]): Promise<number> {
  let args: ReturnType<typeof bench_ab_args>;
  let sha: string;
  try {
    args = bench_ab_args(argv, benches());
    sha = await Dev_ResolveRef(args.ref);
  } catch (error) {
    console.error((error as Error).message);
    console.error(
      "usage: deno task bench-ab <bench> --ref <commit> [--rounds n] " +
        "[-- bench flags]",
    );
    return 2;
  }

  const { bench, ref, rounds, flags } = args;
  await using temp = await dev_temp_dir("icaro-bench-ab-");
  try {
    const dirs: Record<BenchAbSide, string> = {
      base: join(temp.path, "base"),
      tree: ROOT,
    };
    await Dev_Checkout(sha, dirs.base);
    // a commit may hold a bench in the other language
    const scripts: Record<BenchAbSide, string> = {
      base: await benchScript(dirs.base, bench),
      tree: await benchScript(dirs.tree, bench),
    };
    const [before, after] = await Promise.all(
      SIDES.map((side) => Deno.readTextFile(join(dirs[side], scripts[side]))),
    );

    console.log(
      `bench-ab ${bench}: base ${sha.slice(0, 7)} (${ref}) and the working ` +
        `tree, ${rounds} rounds`,
    );
    if (before !== after) {
      console.log(`note: ${scripts.tree} differs between the two trees`);
    }
    const result = await bench_ab(
      bench,
      (side) => benchRun(dirs[side], scripts[side], flags),
      {
        rounds,
        progress: (side, round) =>
          console.error(
            (round === 0 ? "warm-up" : `round ${round}/${rounds}`) + " " +
              LABELS[side],
          ),
      },
    );
    console.log(bench_ab_format(result));
    return result.mismatches.length > 0 ? 1 : 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}

if (import.meta.main) Deno.exit(await main(Deno.args));
