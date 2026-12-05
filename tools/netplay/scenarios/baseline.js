// Web-only developer tool, no Quake equivalent: Phase 9 step 9.5's netplay
// baseline (docs/netplay-baseline-2026-12.md) on LibreQuake. A matrix of cells,
// each a harness run description run several times; every finished run is
// appended to a JSON-lines file at once, and a rerun does what is missing.
//
//   deno run --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write \
//     --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno \
//     --allow-sys=loadavg tools/netplay/scenarios/baseline.js <results.jsonl>
//     [--only=<regexp of cell ids>] [--report] [--list]
//
// About two hours for all of it. --report prints the tables of what the file
// holds instead of running anything.

import { netplay_run } from "../run.ts";

const LAGS = [0, 50, 100, 200];
const TICRATES = [0.05, 0.0139];
const PROFILES = {
  clean: {},
  bad: { jitter: 20, loss: 5 },
  jitter: { jitter: 20 },
  loss: { loss: 5 },
};
const MAP = "lqdm7"; // 12 deathmatch spawns, no doors, lifts or hurt triggers
const PROBE_EVERY = 1; // above the longest round trip plus a server frame
const SEED = 1000; // run r uses SEED + 100 r; client i adds i

const tap = (from, to, cmd) => [
  { at: from, cmd: "+" + cmd },
  { at: to, cmd: "-" + cmd },
];

/** Starts, stops, turns, strafes and jumps in a small patch around the spawn */
function pacing(seconds) {
  const moves = [];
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

function cell(kind, fields) {
  const {
    map = MAP,
    count,
    lag,
    profile = "clean",
    ticrate,
    impair = "socket",
    seconds = kind === "input" ? 24 : 9.6,
    lift_speed,
    rate,
    runs = kind === "input" ? 2 : 3,
    tag = "",
  } = fields;
  const id = [
    (tag || kind) + (lift_speed === undefined ? "" : "-" + lift_speed) +
    (rate === undefined ? "" : "-" + rate),
    map,
    count + "c",
    "lag" + lag,
    profile,
    "t" + ticrate,
  ].join("/");
  const client = {
    profile: { lag, ...PROFILES[profile] },
    ...(kind === "input" ? { probe: { every: PROBE_EVERY } } : {}),
    ...(kind === "move" ? { moves: pacing(seconds) } : {}),
    ...(rate === undefined ? {} : { join: [{ at: 0, cmd: "rate " + rate }] }),
  };
  return {
    id,
    kind: tag || kind,
    map,
    count,
    lag,
    profile,
    ticrate,
    impair,
    runs,
    lift_speed,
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
function matrix() {
  const cells = [];
  const reference = (tag) =>
    cell("move", { count: 4, lag: 0, ticrate: 0.05, tag });
  cells.push(reference("reference-start"));
  for (const ticrate of TICRATES) {
    for (const count of [2, 4, 8]) {
      for (const lag of LAGS) {
        for (const profile of ["clean", "bad"]) {
          cells.push(cell("move", { count, lag, profile, ticrate }));
        }
      }
    }
  }
  cells.push(reference("reference-middle"));
  // G4: jitter and loss apart
  for (const ticrate of TICRATES) {
    for (const lag of LAGS) {
      for (const profile of ["jitter", "loss"]) {
        cells.push(cell("move", { count: 4, lag, profile, ticrate }));
      }
    }
  }
  // G1
  for (const count of [2, 4, 8]) {
    for (const lag of LAGS) {
      for (const profile of ["clean", "bad"]) {
        cells.push(cell("input", { count, lag, profile, ticrate: 0.05 }));
      }
    }
  }
  for (const lag of LAGS) {
    cells.push(
      cell("input", { count: 4, lag, profile: "loss", ticrate: 0.05 }),
    );
    for (const profile of ["clean", "loss"]) {
      cells.push(cell("input", { count: 4, lag, profile, ticrate: 0.0139 }));
    }
  }
  // A second map
  for (const ticrate of TICRATES) {
    for (const lag of [0, 100]) {
      for (const profile of ["clean", "bad"]) {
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
  // G11: one player riding a lift, and nothing else. The map's own speed is
  // 400; slower rides last long enough for more samples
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
  // G10: a client's rate below what its snapshots take, so some are choked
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

const u32 = (bytes, at) =>
  new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true);

/** name to bytes, for every file of a pak */
function readPak(bytes) {
  const files = new Map();
  const dir = u32(bytes, 4);
  for (let at = dir; at < dir + u32(bytes, 8); at += 64) {
    const name = new TextDecoder().decode(bytes.subarray(at, at + 56))
      .split("\0")[0];
    const from = u32(bytes, at + 56);
    files.set(name, bytes.subarray(from, from + u32(bytes, at + 60)));
  }
  return files;
}

function writePak(name, data) {
  const out = new Uint8Array(12 + data.length + 64);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode("PACK"));
  view.setUint32(4, 12 + data.length, true);
  view.setUint32(8, 64, true);
  out.set(data, 12);
  out.set(new TextEncoder().encode(name), 12 + data.length);
  view.setUint32(12 + data.length + 56, 12, true);
  view.setUint32(12 + data.length + 60, data.length, true);
  return out;
}

/** The map's entities, each as its text block */
export function mapEntities(bsp) {
  const at = u32(bsp, 4);
  const text = new TextDecoder("latin1").decode(
    bsp.subarray(at, at + u32(bsp, 8)),
  ).replace(/\0+$/, "");
  return text.match(/\{[^}]*\}/g);
}

export const key = (entity, name) =>
  entity.match(new RegExp('"' + name + '"\\s+"([^"]*)"'))?.[1];

/** The bounds of brush model *model */
export function modelBounds(bsp, model) {
  const models = u32(bsp, 4 + 8 * 14);
  const view = new DataView(bsp.buffer, bsp.byteOffset + models + 64 * model);
  const f = (i) => view.getFloat32(4 * i, true);
  return { mins: [f(0), f(1), f(2)], maxs: [f(3), f(4), f(5)] };
}

/** Player starts at origin, facing yaw angle */
export const spawns = (origin, angle = 0) =>
  ["info_player_start", "info_player_deathmatch"].map((name) =>
    '{\n"classname" "' + name + '"\n"origin" "' + origin + '"\n"angle" "' +
    angle + '"\n}'
  );

/** The map with its entity lump replaced */
export function withEntities(bsp, entities) {
  const lumpText = new TextEncoder().encode(entities.join("\n") + "\n\0");
  const out = new Uint8Array(bsp.length + lumpText.length);
  out.set(bsp);
  out.set(lumpText, bsp.length);
  const header = new DataView(out.buffer);
  header.setUint32(4, bsp.length, true);
  header.setUint32(8, lumpText.length, true);
  return out;
}

/**
 * The map with its only spawn on its first func_plat, lowered as plats.qc
 * leaves one without a targetname, so the player rides it up from the spawn;
 * a plat holds a player at the top. Its speed is set to speed.
 */
export function spawnOnLift(bsp, speed) {
  const entities = mapEntities(bsp);
  const plat = entities.find((e) => key(e, "classname") === "func_plat");
  const model = Number(key(plat, "model").slice(1));
  const { mins, maxs } = modelBounds(bsp, model);
  const travel = Number(key(plat, "height") ?? maxs[2] - mins[2] - 8);
  const origin = [
    (mins[0] + maxs[0]) / 2,
    (mins[1] + maxs[1]) / 2,
    maxs[2] - travel + 26,
  ].map(Math.round).join(" ");

  const kept = entities.filter((e) =>
    key(e, "classname")?.startsWith("info_player") !== true
  ).map((e) =>
    e === plat ? e.replace(/"speed"\s+"[^"]*"/, '"speed" "' + speed + '"') : e
  );
  kept.push(...spawns(origin));
  return withEntities(bsp, kept);
}

/**
 * A temporary data folder: LibreQuake's paks and one holding map patched by
 * patch(bsp). Returns its pak0.pak.
 */
export async function patchedPak(map, patch) {
  const data = Deno.env.get("ICARO_DATA") ??
    (Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE")) + "/.quake";
  const from = data + "/librequake/id1/";
  const to = await Deno.makeTempDir({ prefix: "netplay-map-" });
  const name = "maps/" + map + ".bsp";
  let bsp = null;
  for (let i = 0;; i++) {
    let bytes;
    try {
      bytes = await Deno.readFile(from + "pak" + i + ".pak");
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        bsp ??= await Deno.readFile(from + name);
        await Deno.writeFile(
          to + "/pak" + i + ".pak",
          writePak(name, patch(bsp)),
        );
        return to + "/pak0.pak";
      }
      throw error;
    }
    bsp = readPak(bytes).get(name) ?? bsp;
    await Deno.writeFile(to + "/pak" + i + ".pak", bytes);
  }
}

async function readResults(path) {
  try {
    const text = await Deno.readTextFile(path);
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return [];
    throw error;
  }
}

async function runMatrix(path, cells) {
  const done = new Set(
    (await readResults(path)).filter((r) => r.error === undefined)
      .map((r) => r.id + "#" + r.run),
  );
  const lifts = new Map(); // speed to the pak made for it
  for (const [n, c] of cells.entries()) {
    for (let run = 0; run < c.runs; run++) {
      if (done.has(c.id + "#" + run)) continue;
      const { script, ...about } = c;
      const record = {
        ...about,
        run,
        seed: SEED + 100 * run,
        seconds: script.seconds,
        at: new Date().toISOString(),
        load: Deno.loadavg()[0],
      };
      try {
        let pak;
        if (c.kind === "lift") {
          pak = lifts.get(c.lift_speed) ??
            await patchedPak("lqdm11", (bsp) => spawnOnLift(bsp, c.lift_speed));
          lifts.set(c.lift_speed, pak);
        }
        const result = await netplay_run(
          { ...script, seed: record.seed },
          { pak },
        );
        record.room = result.results[0].room;
        record.clients = result.results[0].clients;
      } catch (error) {
        record.error = String(error?.message ?? error).slice(0, 2000);
      }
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

const sum = (values) => values.reduce((a, b) => a + b, 0);
const mean = (values) => sum(values) / (values.length || 1);
const rank = (sorted, q) =>
  sorted.length > 0 ? sorted[Math.ceil(q * sorted.length) - 1] : 0;
const fix = (value, digits = 1) => value.toFixed(digits);
const range = (values, digits = 1) =>
  values.length === 0 ? "-" : fix(Math.min(...values), digits) + "–" +
    fix(Math.max(...values), digits);

/**
 * Why a client's prediction numbers don't count, or null if they do. A lift
 * window is short; a ride at 400 gives about a dozen acks at 20 Hz.
 */
function excluded(kind, client) {
  if (client.health <= 0) return "died";
  const { predictionError, remoteSteps } = client;
  if (predictionError.dropped > 0 || remoteSteps.dropped > 0) {
    return "records overwritten";
  }
  const least = kind === "lift" ? 5 : 20;
  return predictionError.count < least ? "few acks" : null;
}

/** One cell's runs, pooled over the clients that count */
function summarize(records) {
  const first = records[0];
  const runs = records.filter((r) => r.error === undefined);
  const all = runs.flatMap((r) => r.clients);
  const counts = (c) => excluded(first.kind, c) === null;
  const clients = all.filter(counts);
  const reasons = {};
  for (const client of all) {
    const why = excluded(first.kind, client);
    if (why !== null) reasons[why] = (reasons[why] ?? 0) + 1;
  }
  const errors = clients.flatMap((c) => c.errors).sort((a, b) => a - b);
  const over = (limit) =>
    100 * errors.filter((e) => e > limit).length / (errors.length || 1);
  const corrections = clients.flatMap((c) => c.corrections ?? [])
    .sort((a, b) => a - b);
  const snapped = (limit) =>
    100 * corrections.filter((d) => d > limit).length /
    (corrections.length || 1);
  // before the view's smoothing; a record from before it has none
  const replays = clients.flatMap((c) => c.replays ?? [])
    .sort((a, b) => a - b);
  const replayed = (limit) =>
    100 * replays.filter((d) => d > limit).length / (replays.length || 1);
  const perRun = (pick) =>
    runs.map((r) => {
      const ok = r.clients.filter(counts);
      return pick(ok, r);
    });
  const seen = clients.filter((c) => c.drawn.extrapolated.count >= 30);
  const drawn = (mode, field) => seen.map((c) => c.drawn[mode][field]);
  const inputs = {};
  const slot = (i) => ["impulse", "tap", "impulse", "hold"][i % 4];
  for (const kind of ["impulse", "tap", "hold"]) {
    const counted = all.filter((c) => c.inputs !== null && c.health > 0);
    inputs[kind] = {
      sent: sum(counted.map((c) => c.inputs[kind].sent)),
      arrived: sum(counted.map((c) => c.inputs[kind].arrived)),
      effects: counted.flatMap((c) =>
        c.inputs.effects.filter((e, i) => e >= 0 && slot(i) === kind)
      ),
      missed: counted.flatMap((c) =>
        c.inputs.effects.flatMap((e, i) => e < 0 && slot(i) === kind ? [i] : [])
      ),
      runs: runs.map((r) => {
        const ok = r.clients.filter((c) => c.inputs !== null && c.health > 0);
        return 100 * sum(ok.map((c) => c.inputs[kind].arrived)) /
          (sum(ok.map((c) => c.inputs[kind].sent)) || 1);
      }),
    };
  }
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
    up: perRun((_, r) => mean(r.clients.map((c) => c.bytes.up / c.seconds))),
    down: perRun((_, r) =>
      mean(r.clients.map((c) => c.bytes.down / c.seconds))
    ),
    acks: mean(clients.map((c) => c.predictionError.count / c.seconds)),
    choked: mean(clients.map((c) => c.choked / c.seconds)),
    gaps: clients.map((c) => c.snapshots?.maxGapMs ?? 0),
    fps: mean(all.map((c) => c.frames / c.seconds)),
    cpu: runs.map((r) => r.room.cpuMs / r.room.seconds / 10),
    cpuTick: runs.map((r) => r.room.cpuMs / (r.room.ticks || 1)),
    tickP95: runs.map((r) => r.room.tickP95Ms),
    hz: mean(runs.map((r) => r.room.ticks / r.room.seconds)),
    loads: records.map((r) => r.load),
    inputs,
  };
}

function table(title, head, rows) {
  if (rows.length === 0) return;
  console.log("\n### " + title + "\n");
  console.log("| " + head.join(" | ") + " |");
  console.log("|" + head.map(() => " --- ").join("|") + "|");
  for (const row of rows) console.log("| " + row.join(" | ") + " |");
}

async function report(path) {
  const byId = new Map();
  const results = await readResults(path);
  for (const record of results) {
    const runs = byId.get(record.id) ?? new Map();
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
  const key = (c) => [
    c.map,
    c.count,
    c.lag,
    c.profile,
    c.ticrate === 0.05 ? "20" : "72",
  ];
  const head = ["map", "clients", "lag", "profile", "Hz"];
  const of = (...kinds) => cells.filter((c) => kinds.includes(c.kind));
  const moves = of(
    "move",
    "cvars",
    "reference-start",
    "reference-middle",
    "reference-end",
  );
  const kindOf = (c) => c.kind === "move" ? [] : [c.kind];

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
    ],
    of("move").map((c) => [
      ...key(c),
      c.seen,
      c.frames,
      fix(c.stepP50),
      fix(c.ideal),
      fix(mean(c.extP95)) + " (" + range(c.extP95) + ")",
      fix(c.extStall, 0),
      fix(mean(c.lerpP95)) + " (" + range(c.lerpP95) + ")",
      fix(c.lerpStall, 0),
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

  const share = (i) =>
    i.arrived + "/" + i.sent + " (" +
    fix(100 * i.arrived / (i.sent || 1), 0) + " %; runs " + range(i.runs, 0) +
    ")";
  const delay = (c) => {
    const all = ["impulse", "tap", "hold"].flatMap((k) => c.inputs[k].effects)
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

  const failures = results.filter((r) => r.error);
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
    console.error("usage: baseline.js <results.jsonl> [--only=] [--report]");
    Deno.exit(1);
  } else if (Deno.args.includes("--report")) await report(path);
  else await runMatrix(path, cells);
}
