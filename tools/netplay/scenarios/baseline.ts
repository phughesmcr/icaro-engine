// Web-only developer tool, no Quake equivalent: the netplay baseline, a broad
// measurement of prediction and smoothness on LibreQuake. A matrix of cells,
// each a harness run description run several times; every finished run is
// appended to a JSON-lines file at once, and a rerun does what is missing.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     --allow-sys=loadavg tools/netplay/scenarios/baseline.ts <results.jsonl>
//     [--only=<regexp of cell ids>] [--report] [--list]
//
// About three and a half hours for all of it (--only runs part). --report
// prints the tables of what the file holds instead of running anything.

import type {
  netplay_client_result_t,
  netplay_impair_t,
  netplay_move_command_t,
  netplay_profile_t,
} from "../client_child.ts";
import type { netplay_drawn_t, netplay_steps_t } from "../metrics.ts";
import type { netplay_room_stats_t } from "../room_preload.ts";
import {
  type netplay_client_t,
  netplay_run,
  type netplay_script_t,
} from "../run.ts";
import { patchedPak, spawnOnLift } from "./map_patch.ts";

const LAGS = [0, 50, 100, 200];
const TICRATES = [0.05, 0.0139];
const PROFILES = {
  clean: {},
  bad: { jitter: 20, loss: 5 },
  jitter: { jitter: 20 },
  loss: { loss: 5 },
} satisfies Record<string, netplay_profile_t>;
const MAP = "lqdm7"; // 12 deathmatch spawns, no doors, lifts or hurt triggers
const PROBE_EVERY = 1; // above the longest round trip plus a server frame
const SEED = 1000; // run r uses SEED + 100 r; client i adds i

const tap = (
  from: number,
  to: number,
  cmd: string,
): netplay_move_command_t[] => [
  { at: from, cmd: "+" + cmd },
  { at: to, cmd: "-" + cmd },
];

/** Starts, stops, turns, strafes and jumps in a small patch around the spawn */
function pacing(seconds: number): netplay_move_command_t[] {
  const moves: netplay_move_command_t[] = [];
  for (let t = 0; t + 3.2 <= seconds; t += 3.2) {
    moves.push(
      ...tap(t, t + 0.6, "forward"),
      ...tap(t + 0.4, t + 0.5, "jump 32"),
      ...tap(t + 0.8, t + 1.2, "left"),
      ...tap(t + 1.0, t + 1.6, "back"),
      ...tap(t + 1.8, t + 2.4, "moveleft"),
      ...tap(t + 2.6, t + 3.1, "moveright"),
      ...tap(t + 2.6, t + 3.0, "right"),
    );
  }
  return moves;
}

interface CellFields {
  map?: string;
  /** How many clients */
  count: number;
  lag: number;
  profile?: keyof typeof PROFILES;
  ticrate: number;
  impair?: netplay_impair_t;
  seconds?: number;
  /** The clients' rate cvar */
  rate?: number;
  runs?: number;
  /** The kind reported, if it isn't the kind of cell */
  tag?: CellTag;
}

type CellTag =
  | "cvars"
  | "rate"
  | "reference-start"
  | "reference-middle"
  | "reference-end"
  | "tick";

/** What a cell is reported by. Only a lift cell has a lift speed */
type CellAbout =
  & Omit<CellFields, "seconds" | "tag">
  & { id: string; map: string; runs: number }
  & (
    | { kind: "lift"; lift_speed: number }
    | { kind: "input" | "move" | CellTag; lift_speed?: undefined }
  );
type CellKind = CellAbout["kind"];

/** One cell of the matrix, and the run it makes */
type Cell = CellAbout & { script: netplay_script_t };

/** One line of the results file */
type BaselineRecord =
  & CellAbout
  & {
    run: number;
    seed: number;
    seconds: number;
    /** When it started, and the machine's load average then */
    at: string;
    load: number;
  }
  & Outcome;

type Outcome = Finished | { error: string };

interface Finished {
  error?: undefined;
  room: netplay_room_stats_t;
  clients: netplay_client_result_t[];
}

function cell(
  ...[kind, fields]:
    | ["input" | "move", CellFields]
    | ["lift", Omit<CellFields, "tag"> & { lift_speed: number }]
): Cell {
  const {
    map = MAP,
    count,
    lag,
    profile = "clean",
    ticrate,
    impair = "socket",
    seconds = kind === "input" ? 24 : 9.6,
    rate,
    runs = kind === "input" ? 2 : 3,
  } = fields;
  const reported = kind === "lift" ?
    { kind, lift_speed: fields.lift_speed } :
    { kind: fields.tag ?? kind };
  const id = [
    reported.kind + (kind === "lift" ? "-" + fields.lift_speed : "") +
    (rate === undefined ? "" : "-" + rate),
    map,
    count + "c",
    "lag" + lag,
    profile,
    // 1/60 as t0.0167; the older cells keep their ids
    "t" + Number(ticrate.toFixed(4)),
  ].join("/");
  const client: netplay_client_t = {
    profile: { lag, ...PROFILES[profile] },
    ...(kind === "input" ? { probe: { every: PROBE_EVERY } } : {}),
    ...(kind === "move" ? { moves: pacing(seconds) } : {}),
    ...(rate === undefined ? {} : { join: [{ at: 0, cmd: "rate " + rate }] }),
  };
  return {
    id,
    ...reported,
    map,
    count,
    lag,
    profile,
    ticrate,
    impair,
    runs,
    rate,
    script: {
      map,
      ticrate,
      impair,
      seconds,
      // a lift ride starts at the spawn: don't settle through it
      ...(kind === "lift" ? { settle: 0 } : {}),
      clients: Array.from({ length: count }, () => client),
    },
  };
}

/** Every cell, in the order it runs */
function matrix(): Cell[] {
  const cells: Cell[] = [];
  const reference = (tag: CellTag) =>
    cell("move", { count: 4, lag: 0, ticrate: 0.05, tag });
  cells.push(reference("reference-start"));
  for (const ticrate of TICRATES) {
    for (const count of [2, 4, 8]) {
      for (const lag of LAGS) {
        for (const profile of ["clean", "bad"] as const) {
          cells.push(cell("move", { count, lag, profile, ticrate }));
        }
      }
    }
  }
  cells.push(reference("reference-middle"));
  // Jitter and loss apart, also at the room's own 60 Hz tick
  for (const ticrate of [...TICRATES, 1 / 60]) {
    for (const lag of LAGS) {
      for (const profile of ["jitter", "loss"] as const) {
        cells.push(cell("move", { count: 4, lag, profile, ticrate }));
      }
    }
  }
  // The input cells, by player count and lag
  for (const count of [2, 4, 8]) {
    for (const lag of LAGS) {
      for (const profile of ["clean", "bad"] as const) {
        cells.push(cell("input", { count, lag, profile, ticrate: 0.05 }));
      }
    }
  }
  for (const lag of LAGS) {
    cells.push(
      cell("input", { count: 4, lag, profile: "loss", ticrate: 0.05 }),
    );
    for (const profile of ["clean", "loss"] as const) {
      cells.push(cell("input", { count: 4, lag, profile, ticrate: 0.0139 }));
    }
  }
  // A second map
  for (const ticrate of TICRATES) {
    for (const lag of [0, 100]) {
      for (const profile of ["clean", "bad"] as const) {
        cells.push(
          cell("move", { map: "lqdm2", count: 4, lag, profile, ticrate }),
        );
      }
    }
  }
  // The engine's fake-lag cvars against the socket
  for (const ticrate of TICRATES) {
    for (const lag of [0, 100, 200]) {
      cells.push(
        cell("move", { count: 4, lag, ticrate, impair: "cvars", tag: "cvars" }),
      );
    }
  }
  // One player riding a lift, and nothing else. The map's own speed is 400;
  // slower rides last long enough for more samples
  for (const [lift_speed, seconds] of [[100, 2.5], [150, 1.5], [400, 0.6]]) {
    for (const ticrate of TICRATES) {
      for (const lag of lift_speed === 400 ? [0] : [0, 100]) {
        cells.push(
          cell("lift", {
            map: "lqdm11",
            count: 1,
            lag,
            ticrate,
            lift_speed,
            seconds,
            runs: 5,
          }),
        );
      }
    }
  }
  // The dedicated server's fixed tick: its old 20 Hz against 60 Hz
  for (const ticrate of [0.05, 1 / 60]) {
    for (const lag of [0, 100]) {
      for (const profile of ["clean", "bad"] as const) {
        cells.push(
          cell("move", {
            count: 4,
            lag,
            profile,
            ticrate,
            runs: 8,
            tag: "tick",
          }),
        );
      }
    }
  }
  // ...and 60 Hz with a rate that chokes about every other snapshot: what
  // sending every second tick would give
  for (const lag of [0, 100]) {
    cells.push(
      cell("move", {
        count: 4,
        lag,
        ticrate: 1 / 60,
        rate: 3500,
        runs: 8,
        tag: "tick",
      }),
    );
  }
  // A client's rate below what its snapshots take, so some are choked
  for (const rate of [2000, 5000, 10000]) {
    for (const ticrate of TICRATES) {
      for (const lag of [0, 100]) {
        cells.push(
          cell("move", { count: 8, lag, ticrate, rate, tag: "rate" }),
        );
      }
    }
  }
  cells.push(reference("reference-end"));
  return cells;
}

/**
 * The records of a results file, none if there is no file. Throws if an older
 * baseline.ts wrote it, whose clients lack what the report reads.
 */
export async function readResults(path: string): Promise<BaselineRecord[]> {
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return [];
    throw error;
  }
  // only runMatrix writes it
  const records = text.split("\n").filter((line) => line !== "")
    .map((line): BaselineRecord => JSON.parse(line));
  for (const record of records) {
    if (record.error !== undefined) continue;
    for (const client of record.clients) {
      const { corrections, snapshots }: Partial<netplay_client_result_t> =
        client;
      if (corrections === undefined || snapshots === undefined) {
        throw new Error("results file is from an older version: " + path);
      }
    }
  }
  return records;
}

async function runMatrix(path: string, cells: Cell[]): Promise<void> {
  const done = new Set(
    (await readResults(path)).filter((r) => r.error === undefined)
      .map((r) => r.id + "#" + r.run),
  );
  const lifts = new Map<number, string>(); // speed to the pak made for it
  for (const [n, c] of cells.entries()) {
    for (let run = 0; run < c.runs; run++) {
      if (done.has(c.id + "#" + run)) continue;
      const { script, ...about } = c;
      const planned = {
        ...about,
        run,
        seed: SEED + 100 * run,
        seconds: script.seconds,
        at: new Date().toISOString(),
        load: Deno.loadavg()[0],
      };
      let outcome: Outcome;
      try {
        let pak: string | undefined;
        const { lift_speed } = c;
        if (lift_speed !== undefined) {
          pak = lifts.get(lift_speed) ??
            await patchedPak("lqdm11", (bsp) => spawnOnLift(bsp, lift_speed));
          lifts.set(lift_speed, pak);
        }
        const result = await netplay_run(
          { ...script, seed: planned.seed },
          { pak },
        );
        const { room, clients } = result.results[0];
        outcome = { room, clients };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outcome = { error: message.slice(0, 2000) };
      }
      const record: BaselineRecord = { ...planned, ...outcome };
      await Deno.writeTextFile(path, JSON.stringify(record) + "\n", {
        append: true,
      });
      console.log(
        `${n + 1}/${cells.length} ${c.id} run ${run}` +
          (record.error === undefined ? "" : " FAILED"),
      );
    }
  }
  for (const pak of lifts.values()) {
    await Deno.remove(pak.slice(0, pak.lastIndexOf("/")), { recursive: true });
  }
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => sum(values) / (values.length || 1);
const rank = (sorted: number[], q: number) =>
  sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
const fix = (value: number, digits = 1) => value.toFixed(digits);
const range = (values: number[], digits = 1) =>
  values.length === 0 ? "-" : fix(Math.min(...values), digits) + "–" +
    fix(Math.max(...values), digits);

/**
 * Why a client's prediction numbers don't count, or null if they do. A lift
 * window is short; a ride at 400 gives about a dozen acks at 20 Hz.
 */
function excluded(
  kind: CellKind,
  client: netplay_client_result_t,
): string | null {
  if (client.health <= 0) return "died";
  const { predictionError, remoteSteps } = client;
  if (predictionError.dropped > 0 || remoteSteps.dropped > 0) {
    return "records overwritten";
  }
  const least = kind === "lift" ? 5 : 20;
  return predictionError.count < least ? "few acks" : null;
}

const INPUT_KINDS = ["impulse", "tap", "hold"] as const;
type InputKind = typeof INPUT_KINDS[number];
/** What the probe sends, in its order (metrics.ts CYCLE) */
const INPUT_CYCLE: InputKind[] = ["impulse", "tap", "impulse", "hold"];

/** The inputs of one kind that a cell's living clients sent */
function summarizeInputs(kind: InputKind, runs: Finished[]) {
  const sent = runs.map((r) =>
    r.clients.flatMap((c) =>
      c.inputs !== null && c.health > 0 ? [c.inputs] : []
    )
  );
  const all = sent.flat();
  const ofKind = (i: number) => INPUT_CYCLE[i % INPUT_CYCLE.length] === kind;
  return {
    sent: sum(all.map((inputs) => inputs[kind].sent)),
    arrived: sum(all.map((inputs) => inputs[kind].arrived)),
    effects: all.flatMap((inputs) =>
      inputs.effects.filter((e, i) => e >= 0 && ofKind(i))
    ),
    /** The percentage that arrived in each run */
    runs: sent.map((inputs) =>
      100 * sum(inputs.map((i) => i[kind].arrived)) /
      (sum(inputs.map((i) => i[kind].sent)) || 1)
    ),
  };
}

/** One cell's runs, pooled over the clients that count */
function summarize(records: BaselineRecord[]) {
  const first = records[0];
  const runs = records.filter((r) => r.error === undefined);
  const all = runs.flatMap((r) => r.clients);
  const counts = (c: netplay_client_result_t) =>
    excluded(first.kind, c) === null;
  const clients = all.filter(counts);
  const reasons: Record<string, number> = {};
  for (const client of all) {
    const why = excluded(first.kind, client);
    if (why !== null) reasons[why] = (reasons[why] ?? 0) + 1;
  }
  const errors = clients.flatMap((c) => c.errors).sort((a, b) => a - b);
  const over = (limit: number) =>
    100 * errors.filter((e) => e > limit).length / (errors.length || 1);
  const corrections = clients.flatMap((c) => c.corrections)
    .sort((a, b) => a - b);
  const snapped = (limit: number) =>
    100 * corrections.filter((d) => d > limit).length /
    (corrections.length || 1);
  // before the view's smoothing
  const replays = clients.flatMap((c) => c.replays)
    .sort((a, b) => a - b);
  const replayed = (limit: number) =>
    100 * replays.filter((d) => d > limit).length / (replays.length || 1);
  const perRun = (pick: (counted: netplay_client_result_t[]) => number) =>
    runs.map((r) => pick(r.clients.filter(counts)));
  const seen = clients.filter((c) => c.drawn.extrapolated.count >= 30);
  const drawn = (mode: keyof netplay_drawn_t, field: keyof netplay_steps_t) =>
    seen.map((c) => c.drawn[mode][field]);
  return {
    ...first,
    runs: runs.length,
    failed: records.length - runs.length,
    valid: clients.length,
    total: all.length,
    reasons: Object.entries(reasons).map(([why, n]) => n + " " + why),
    ping: clients.map((c) => c.ping),
    mean: mean(errors),
    meanRuns: perRun((ok) => mean(ok.flatMap((c) => c.errors))),
    p50: rank(errors, 0.5),
    p95: rank(errors, 0.95),
    p95Runs: perRun((ok) =>
      rank(ok.flatMap((c) => c.errors).sort((a, b) => a - b), 0.95)
    ),
    p99: rank(errors, 0.99),
    max: rank(errors, 1),
    over1: over(1),
    over4: over(4),
    over16: over(16),
    travelled: mean(clients.map((c) => c.travelled)),
    snapFrames: corrections.length,
    snapP95: rank(corrections, 0.95),
    snapP99: rank(corrections, 0.99),
    snapMax: rank(corrections, 1),
    snapOver1: snapped(1),
    snapOver4: snapped(4),
    replayP95: rank(replays, 0.95),
    replayP99: rank(replays, 0.99),
    replayOver1: replayed(1),
    replayOver4: replayed(4),
    stepP50: mean(seen.map((c) => c.remoteSteps.p50)),
    seen: seen.length,
    frames: sum(drawn("extrapolated", "count")),
    ideal: mean(drawn("extrapolated", "ideal")),
    extP95: drawn("extrapolated", "p95"),
    extMax: drawn("extrapolated", "max"),
    extStall: 100 * mean(drawn("extrapolated", "stalled")),
    lerpP95: drawn("interpolated", "p95"),
    lerpStall: 100 * mean(drawn("interpolated", "stalled")),
    extRatio95: drawn("extrapolated", "ratioP95"),
    extRatio5: drawn("extrapolated", "ratioP5"),
    up: runs.map((r) => mean(r.clients.map((c) => c.bytes.up / c.seconds))),
    down: runs.map((r) => mean(r.clients.map((c) => c.bytes.down / c.seconds))),
    acks: mean(clients.map((c) => c.predictionError.count / c.seconds)),
    choked: mean(clients.map((c) => c.choked / c.seconds)),
    gaps: clients.map((c) => c.snapshots.maxGapMs),
    fps: mean(all.map((c) => c.frames / c.seconds)),
    cpu: runs.map((r) => r.room.cpuMs / r.room.seconds / 10),
    cpuTick: runs.map((r) => r.room.cpuMs / (r.room.ticks || 1)),
    tickP95: runs.map((r) => r.room.tickP95Ms),
    hz: mean(runs.map((r) => r.room.ticks / r.room.seconds)),
    loads: records.map((r) => r.load),
    inputs: {
      impulse: summarizeInputs("impulse", runs),
      tap: summarizeInputs("tap", runs),
      hold: summarizeInputs("hold", runs),
    },
  };
}

type Summary = ReturnType<typeof summarize>;

function table(
  title: string,
  head: string[],
  rows: (string | number | undefined)[][],
): void {
  if (rows.length === 0) return;
  console.log("\n### " + title + "\n");
  console.log("| " + head.join(" | ") + " |");
  console.log("|" + head.map(() => " --- ").join("|") + "|");
  for (const row of rows) console.log("| " + row.join(" | ") + " |");
}

async function report(path: string): Promise<void> {
  const byId = new Map<string, Map<number, BaselineRecord>>();
  const results = await readResults(path);
  for (const record of results) {
    const runs = byId.get(record.id) ?? new Map<number, BaselineRecord>();
    runs.set(record.run, record); // a retry replaces the failure
    byId.set(record.id, runs);
  }
  const cells = [...byId.values()].map((runs) => {
    const summary = summarize([...runs.values()]);
    // every failed attempt, not only those no retry replaced
    summary.failed = results.filter((r) =>
      r.id === summary.id && r.error !== undefined
    )
      .length;
    return summary;
  });
  const key = (c: Summary) => [
    c.map,
    c.count,
    c.lag,
    c.profile,
    String(Math.round(1 / c.ticrate)),
  ];
  const head = ["map", "clients", "lag", "profile", "Hz"];
  const of = (...kinds: CellKind[]) =>
    cells.filter((c) => kinds.includes(c.kind));
  const moves = of(
    "move",
    "cvars",
    "tick",
    "reference-start",
    "reference-middle",
    "reference-end",
  );
  const kindOf = (c: Summary) =>
    c.kind === "move" ?
      [] :
      [c.kind + (c.rate === undefined ? "" : " rate " + c.rate)];

  table(
    "Prediction error (units)",
    [
      ...head,
      "clients counted",
      "mean (runs)",
      "p50",
      "p95 (runs)",
      "p99",
      "max",
      ">1 %",
      ">4 %",
      ">16 %",
      "acks/s",
      "client ping ms",
      "note",
    ],
    moves.map((c) => [
      ...key(c),
      c.valid + "/" + c.total,
      fix(c.mean, 2) + " (" + range(c.meanRuns, 2) + ")",
      fix(c.p50),
      fix(c.p95) + " (" + range(c.p95Runs) + ")",
      fix(c.p99),
      fix(c.max, 0),
      fix(c.over1, 0),
      fix(c.over4),
      fix(c.over16),
      fix(c.acks, 0),
      range(c.ping, 0),
      [
        ...kindOf(c),
        ...c.reasons,
        ...(c.failed ? [c.failed + " failed attempts"] : []),
      ].join(", "),
    ]),
  );

  table(
    "Remote players on screen (units per client frame, while moving)",
    [
      ...head,
      "clients that saw",
      "frames",
      "per snapshot p50",
      "ideal",
      "today p95 (clients)",
      "today stalled %",
      "one behind p95 (clients)",
      "one behind stalled %",
      "per frame p95 (clients)",
      "per frame p5 (clients)",
    ],
    of("move", "tick").map((c) => [
      ...key(c),
      c.seen,
      c.frames,
      fix(c.stepP50),
      fix(c.ideal),
      fix(mean(c.extP95)) + " (" + range(c.extP95) + ")",
      fix(c.extStall, 0),
      fix(mean(c.lerpP95)) + " (" + range(c.lerpP95) + ")",
      fix(c.lerpStall, 0),
      c.extRatio95.length === 0 ? "" : fix(mean(c.extRatio95), 2) + " (" +
        range(c.extRatio95, 2) + ")",
      c.extRatio5.length === 0 ? "" : fix(mean(c.extRatio5), 2) + " (" +
        range(c.extRatio5, 2) + ")",
    ]),
  );

  table(
    "Cost",
    [
      ...head,
      "down B/s per client (runs)",
      "up B/s (runs)",
      "room CPU % of a core (runs)",
      "CPU ms/tick",
      "tick wall p95 ms",
      "ticks/s",
      "client frames/s",
      "load avg",
      "note",
    ],
    moves.map((c) => [
      ...key(c),
      range(c.down, 0),
      range(c.up, 0),
      range(c.cpu),
      range(c.cpuTick, 2),
      range(c.tickP95, 2),
      fix(c.hz),
      fix(c.fps),
      range(c.loads),
      kindOf(c).join(", "),
    ]),
  );

  const share = (i: Summary["inputs"][InputKind]) =>
    i.arrived + "/" + i.sent + " (" +
    fix(100 * i.arrived / (i.sent || 1), 0) + " %; runs " + range(i.runs, 0) +
    ")";
  const delay = (c: Summary) => {
    const all = INPUT_KINDS.flatMap((k) => c.inputs[k].effects)
      .sort((a, b) => a - b);
    return fix(1000 * rank(all, 0.5), 0) + " / " +
      fix(1000 * rank(all, 1), 0);
  };
  table(
    "Inputs that took effect",
    [
      ...head,
      "impulse",
      "jump tap, one frame",
      "jump held 100 ms",
      "to effect ms, p50 / max",
    ],
    of("input").map((c) => [
      ...key(c),
      share(c.inputs.impulse),
      share(c.inputs.tap),
      share(c.inputs.hold),
      delay(c),
    ]),
  );

  table(
    "Riding a lift",
    [
      ...head,
      "lift speed",
      "runs",
      "clients counted",
      "height travelled",
      "mean",
      "p95",
      "max",
      ">1 %",
      ">4 %",
    ],
    of("lift").map((c) => [
      ...key(c),
      c.lift_speed,
      c.runs,
      [c.valid + "/" + c.total, ...c.reasons].join(", "),
      fix(c.travelled, 0),
      fix(c.mean, 2),
      fix(c.p95),
      fix(c.max),
      fix(c.over1, 0),
      fix(c.over4),
    ]),
  );

  table(
    "Low rate",
    [
      "rate",
      ...head,
      "snapshots choked / s",
      "longest gap ms, mean/worst",
      "error mean",
      "p95",
      "view correction p95",
      "replay correction p95",
    ],
    of("rate").map((c) => [
      c.rate,
      ...key(c),
      fix(c.choked),
      fix(mean(c.gaps), 0) + "/" + fix(Math.max(0, ...c.gaps), 0),
      fix(c.mean, 2),
      fix(c.p95, 2),
      fix(c.snapP95, 2),
      fix(c.replayP95, 2),
    ]),
  );

  table(
    "View correction per frame",
    [...head, "frames", "p95", "p99", "max", ">1 %", ">4 %"],
    moves.map((c) => [
      ...key(c),
      c.snapFrames,
      fix(c.snapP95, 2),
      fix(c.snapP99, 2),
      fix(c.snapMax),
      fix(c.snapOver1),
      fix(c.snapOver4, 2),
    ]),
  );

  table(
    "Replay correction per frame, before smoothing",
    [...head, "p95", "p99", ">1 %", ">4 %"],
    moves.map((c) => [
      ...key(c),
      fix(c.replayP95, 2),
      fix(c.replayP99, 2),
      fix(c.replayOver1),
      fix(c.replayOver4, 2),
    ]),
  );

  const failures = results.filter((r) => r.error !== undefined);
  console.log("\nfailed runs in the file: " + failures.length);
  for (const f of failures.slice(0, 10)) {
    console.log(f.id + " #" + f.run + ": " + f.error.split("\n")[0]);
  }
}

if (import.meta.main) {
  const path = Deno.args.find((a) => a.startsWith("--") === false);
  const only = Deno.args.find((a) => a.startsWith("--only="))?.slice(7);
  const cells = matrix().filter((c) =>
    only === undefined || new RegExp(only).test(c.id)
  );
  if (Deno.args.includes("--list")) {
    for (const c of cells) console.log(c.id + " x" + c.runs);
    console.log(cells.length + " cells");
  } else if (path === undefined) {
    console.error("usage: baseline.ts <results.jsonl> [--only=] [--report]");
    Deno.exit(1);
  } else if (Deno.args.includes("--report")) await report(path);
  else await runMatrix(path, cells);
}
