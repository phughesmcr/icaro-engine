// Summarizes perf.js reports from PERF_SERVERS runs (realms.js): per
// configuration (profile or phone, paced or uncapped, backend, path, map) and
// server, the median over rounds of each run's figures, the round trip pooled
// over all samples, the spread between rounds of the same server (the A/A
// noise), and stage 4's latency bar (docs/design/stage-4-separate-realms.md,
// decision 14): the Worker's p95 round trip at most the in-thread one plus one
// page frame (the Worker's median page frame during its round-trip passes)
// plus 2 ms, and its p95 frame time no higher. Each margin is printed with the
// A/A spread (the larger of the two servers' spreads between rounds); a margin
// no larger than that is "within noise". Uncapped desktop runs (no
// PERF_PACED) are labelled: their page frame is about 1 ms, so there the bar
// is a different test from a player's paced frames. Prints Markdown. See
// README.md, "Server in thread against the Worker".
//
// Usage: deno run -A tools/browser/perf_compare.js report.json [more.json ...]

import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: perf_compare.js report.json [more.json ...]");
  process.exit(2);
}

const round = (x, places = 1) => {
  if (x === null || x === undefined || Number.isNaN(x)) return null;
  const k = 10 ** places;
  return Math.round(x * k) / k;
};
const sorted = (xs) =>
  xs.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
const quantile = (xs, q) => {
  const s = sorted(xs);
  if (s.length === 0) return null;
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
};
const median = (xs) => quantile(xs, 0.5);
const spread = (xs) => {
  const s = sorted(xs);
  return s.length < 2 ? null : s[s.length - 1] - s[0];
};
const show = (x, places = 1) => {
  const r = round(x, places);
  return r === null ? "-" : String(r);
};

// configuration -> server label -> runs
const configs = new Map();
for (const file of files) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  const where = report.device?.model ?? null;
  // reports from before PERF_PACED: a phone is paced, a desktop wasn't
  const paced = report.paced ?? where !== null;
  for (const r of report.results) {
    if (r.server === undefined) continue;
    const config = [
      where ?? r.profile,
      paced ? "paced" : "uncapped",
      r.renderer,
      r.path,
      r.map,
      // reports from before PERF_RTT_SETTLE started each jump 10 frames on
      ...(r.rtt != null && r.rtt.settle !== "spread" ? ["frames-settle"] : []),
    ].join(" ");
    // an A/A run names the same server twice: keep the two apart
    const twice = new Set(
      report.results.filter((x) => x.server === r.server).map((x) => x.slot),
    ).size > 1;
    const label = twice ? `${r.server}#${r.slot}` : r.server;
    if (!configs.has(config)) configs.set(config, new Map());
    const byServer = configs.get(config);
    if (!byServer.has(label)) byServer.set(label, []);
    byServer.get(label).push(r);
  }
}

function summary(runs) {
  const pick = (f) => runs.map(f);
  const rtt = runs.flatMap((r) => r.rtt?.samplesMs ?? []);
  const fromTick = runs.flatMap((r) =>
    (r.rtt?.tickToReplyMs ?? []).filter((x) => x !== null)
  );
  const hide = runs.map((r) => r.autosave?.hide).filter((x) => x != null);
  const close = runs.map((r) => r.autosave?.close).filter((x) => x != null);
  const battery = sorted(pick((r) => r.thermals?.batteryLevel));
  return {
    runs: runs.length,
    frameMedian: median(pick((r) => r.medianMs)),
    frameP95: median(pick((r) => r.p95Ms)),
    frameP99: median(pick((r) => r.p99Ms)),
    slow: median(pick((r) => r.slowFrames)),
    taskMs: median(pick((r) => r.main.taskMs)),
    uncappedMs: median(pick((r) => r.uncapped?.meanMs)),
    uncappedTaskMs: median(pick((r) => r.uncapped?.taskMs)),
    rttSamples: rtt.length,
    rttMedian: median(rtt),
    rttP95: quantile(rtt, 0.95),
    tickToReplyMedian: median(fromTick),
    tickToReplyP95: quantile(fromTick, 0.95),
    rttMisses: runs.reduce((a, r) => a + (r.rtt?.misses ?? 0), 0),
    rttSpurious: runs.reduce((a, r) => a + (r.rtt?.spurious ?? 0), 0),
    rttFrameMs: median(pick((r) => r.rtt?.pageFrameMedianMs)),
    toTick: median(pick((r) => r.rtt?.split?.toTick.medianMs)),
    turnaround: median(pick((r) => r.rtt?.split?.turnaround.medianMs)),
    turnaroundP95: median(pick((r) => r.rtt?.split?.turnaround.p95Ms)),
    toRead: median(pick((r) => r.rtt?.split?.toRead.medianMs)),
    lateTicks: runs.reduce((a, r) => a + (r.rtt?.ticks?.late ?? 0), 0),
    ticks: runs.reduce((a, r) => a + (r.rtt?.ticks?.count ?? 0), 0),
    pageHeapLoad: median(pick((r) => r.heap.afterLoadGcMB)),
    pageHeapRun: median(pick((r) => r.heap.afterRunGcMB)),
    workerHeapLoad: median(pick((r) => r.workerHeap?.afterLoadGcMB)),
    workerHeapRun: median(pick((r) => r.workerHeap?.afterRunGcMB)),
    pageBacking: median(pick((r) => r.pageHeap?.afterRun?.backingStorageMB)),
    workerBacking: median(
      pick((r) => r.workerHeap?.afterRun?.backingStorageMB),
    ),
    hideLanded: `${hide.filter((h) => h.landed).length}/${hide.length}`,
    hideMetaMs: median(hide.map((h) => h.metaMs)),
    hideInEventMs: median(hide.map((h) => h.inEventMs)),
    closeLanded: `${close.filter((c) => c.landed).length}/${close.length}`,
    closeInEventMs: median(close.map((c) => c.inEventMs)),
    thermal: Math.max(...runs.map((r) => r.thermals?.status ?? 0)),
    battery: battery.length > 0 ?
      `${battery[0]}-${battery[battery.length - 1]}` :
      "-",
    // spread between rounds of this server
    aa: {
      frameMedian: spread(pick((r) => r.medianMs)),
      frameP95: spread(pick((r) => r.p95Ms)),
      taskMs: spread(pick((r) => r.main.taskMs)),
      uncappedMs: spread(pick((r) => r.uncapped?.meanMs)),
      rttP95: spread(pick((r) => r.rtt?.p95Ms)),
    },
  };
}

const verdict = (margin, noise) => {
  const word = margin >= 0 ? "meets" : "misses";
  return Math.abs(margin) <= noise ? `${word} (within noise)` : word;
};

const main = [];
const noise = [];
const splits = [];
const bars = [];
for (const [config, byServer] of configs) {
  const sums = new Map();
  for (const [label, runs] of byServer) {
    const s = summary(runs);
    sums.set(label, s);
    const rttNote = (s.rttMisses > 0 ? `, ${s.rttMisses} missed` : "") +
      (s.rttSpurious > 0 ? `, ${s.rttSpurious} spurious` : "");
    main.push(
      [
        config,
        label,
        s.runs,
        `${show(s.frameMedian, 2)} / ${show(s.frameP95, 2)} / ` +
        show(s.frameP99, 2),
        show(s.slow, 0),
        show(s.taskMs, 2),
        `${show(s.uncappedMs, 2)} (${show(s.uncappedTaskMs, 2)})`,
        `${show(s.rttMedian)} / ${show(s.rttP95)} (${s.rttSamples}${rttNote})`,
        `${show(s.tickToReplyMedian)} / ${show(s.tickToReplyP95)}`,
        `${show(s.pageHeapLoad)} / ${show(s.pageHeapRun)}`,
        `${show(s.workerHeapLoad)} / ${show(s.workerHeapRun)}`,
        `${s.hideLanded}, ` +
        `${show(s.hideMetaMs)} (${show(s.hideInEventMs)})`,
        `${s.closeLanded} (${show(s.closeInEventMs)})`,
      ],
    );
    noise.push([
      config,
      label,
      s.runs,
      show(s.aa.frameMedian, 2),
      show(s.aa.frameP95, 2),
      show(s.aa.taskMs, 2),
      show(s.aa.uncappedMs, 2),
      show(s.aa.rttP95),
      s.thermal,
      s.battery,
    ]);
    if (s.ticks > 0) {
      splits.push([
        config,
        label,
        show(s.toTick),
        show(s.turnaround),
        show(s.turnaroundP95),
        show(s.toRead),
        `${s.lateTicks}/${s.ticks}`,
        `${show(s.pageBacking)} / ${show(s.workerBacking)}`,
      ]);
    }
  }
  const thread = sums.get("thread");
  const worker = sums.get("worker");
  if (thread !== undefined && worker !== undefined) {
    const frame = worker.rttFrameMs ?? worker.frameMedian;
    const limit = thread.rttP95 + frame + 2;
    const rttMargin = limit - worker.rttP95;
    const rttNoise = Math.max(thread.aa.rttP95 ?? 0, worker.aa.rttP95 ?? 0);
    const frameMargin = thread.frameP95 - worker.frameP95;
    const frameNoise = Math.max(
      thread.aa.frameP95 ?? 0,
      worker.aa.frameP95 ?? 0,
    );
    bars.push([
      config,
      show(thread.rttP95),
      show(frame, 2),
      show(limit),
      show(worker.rttP95),
      `${show(rttMargin)} (${show(rttNoise)})`,
      verdict(rttMargin, rttNoise),
      show(thread.frameP95, 2),
      show(worker.frameP95, 2),
      `${show(frameMargin, 2)} (${show(frameNoise, 2)})`,
      verdict(frameMargin, frameNoise),
    ]);
  }
}

function table(head, rows) {
  console.log(`| ${head.join(" | ")} |`);
  console.log(`| ${head.map(() => "---").join(" | ")} |`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
}

table([
  "Configuration",
  "Server",
  "Runs",
  "Frame median / p95 / p99 ms",
  "Slow",
  "Task ms",
  "Unpaced ms (task)",
  "Round trip median / p95 ms (n)",
  "Tick to reply median / p95 ms",
  "Page heap load / run MB",
  "Worker heap load / run MB",
  "Hide autosave: landed, ms (in event)",
  "Close: landed (in event ms)",
], main);
console.log(
  "\nSpread between rounds of one server (max - min of the runs' figures):\n",
);
table([
  "Configuration",
  "Server",
  "Runs",
  "Frame median ms",
  "Frame p95 ms",
  "Task ms",
  "Unpaced ms",
  "Round-trip p95 ms",
  "Worst thermal status",
  "Battery %",
], noise);
if (splits.length > 0) {
  console.log(
    "\nThe Worker's round trip, split (medians over runs; ms), and backing " +
      "stores (page / Worker MB):\n",
  );
  table([
    "Configuration",
    "Server",
    "Move to tick posted",
    "Tick to tock",
    "Tick to tock p95",
    "Tock to frame end",
    "Late ticks",
    "Backing stores",
  ], splits);
}
if (bars.length > 0) {
  console.log(
    "\nDecision 14's bar (margin, with the A/A spread in brackets; ms):\n",
  );
  table([
    "Configuration",
    "Thread round-trip p95",
    "Worker page frame",
    "Limit",
    "Worker round-trip p95",
    "Margin (A/A)",
    "Round trip",
    "Thread frame p95",
    "Worker frame p95",
    "Margin (A/A)",
    "Frame",
  ], bars);
}
