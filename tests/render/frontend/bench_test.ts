import { assert, assertEquals, assertThrows } from "@std/assert";
import { cmdServerMayRun } from "../../../src/console/cmd.ts";
import {
  cvarRegisterVariable,
  cvarSet,
  cvarVariableValue,
  cvarWriteVariables,
} from "../../../src/console/cvar.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import { vidState } from "../../../src/platform/vid_state.ts";
import {
  benchCommand,
  benchFrame,
  benchStop,
} from "../../../src/render/frontend/bench.ts";

let printed = "";
conSetPrintFunctions(
  (fmt, ...args) => printed += sprintf(String(fmt), ...args),
  () => {},
);
for (const name of ["r_gputime", "bench_a", "bench_b", "bench_off"]) {
  const value = name === "bench_a" || name === "bench_b" ? 1 : 0;
  cvarRegisterVariable({ name, string: `${value}`, value, archive: true });
}
const settings = () =>
  ["r_gputime", "bench_a", "bench_b"].map(cvarVariableValue);

// a GPU timer as gpu_time.ts drives it: one read-back out at a time, which
// lands `latency` frames later with the cost of the frame it was issued in
function device(latency = 5, status = 1) {
  const gpu = { gpuStatus: status, gpuSamples: 0, gpuTotalMs: 0 };
  let now = 0;
  let pending: { ms: number; due: number } | null = null;
  const seen: string[] = [];
  return {
    seen,
    frame(n: number) {
      if (pending !== null && n >= pending.due) {
        gpu.gpuSamples++;
        gpu.gpuTotalMs += pending.ms;
        pending = null;
      }
      benchFrame(gpu, now);
      const ab = `${cvarVariableValue("bench_a")}${
        cvarVariableValue("bench_b")
      }`;
      if (seen.at(-1) !== ab) seen.push(ab);
      const ms = 5 + 2 * +ab[0] + +ab[1];
      if (pending === null && status === 1) {
        pending = { ms, due: n + latency };
      }
      now += ms / 1000;
    },
    run(frames = 2000) {
      for (let n = 0; n < frames; n++) this.frame(n);
    },
  };
}

const row = (label: string) =>
  printed.split(`\n${label}\n`)[1].split("\n").slice(0, 2)
    .map((line) => line.trim().split(/\s+/));

Deno.test("r_bench: interleaved rounds, late GPU times, settings put back", () => {
  printed = "";
  benchCommand(["100", "2", "bench_a", "bench_b", "bench_off"], true);
  assert(vidState.holdAdaptive);
  const gpu = device(45);
  gpu.run();

  const order = ["11", "01", "10", "00"];
  assertEquals(gpu.seen, [...order, ...order, "11"]);
  assertEquals(settings(), [0, 1, 1]);
  assert(!vidState.holdAdaptive);
  // every value is its own variant's, though each arrived 45 frames late
  assertEquals(row("as set"), [["frame", "8.00", "0.00"], [
    "gpu",
    "8.00",
    "0.00",
  ]]);
  assertEquals(row("bench_a 0")[1], ["gpu", "6.00", "-2.00", "0.00"]);
  assertEquals(row("all of them 0")[1], ["gpu", "5.00", "-3.00", "0.00"]);
  assert(printed.includes("bench_off is 0, left out"));
  for (const line of printed.split("\n")) assert(line.length <= 38, line);
});

Deno.test("r_bench: spread between rounds, one round, no GPU timer", () => {
  printed = "";
  benchCommand(["30", "2", "bench_a"], true);
  // the second round's frames are 1 ms slower: a device heating up
  const gpu = { gpuStatus: 2, gpuSamples: 0, gpuTotalMs: 0 };
  let now = 0;
  for (let n = 0; n < 4 * 61; n++) {
    benchFrame(gpu, now);
    now += n < 2 * 61 ? 0.01 : 0.011;
  }
  assertEquals(row("as set")[0], ["frame", "10.50", "1.00"]);
  assert(printed.includes("No GPU times"));

  printed = "";
  benchCommand(["30", "1", "bench_a"], true);
  device(1, 2).run();
  assertEquals(row("bench_a 0")[0], ["frame", "6.00", "-2.00", "-"]);
});

Deno.test("r_bench: stop, other writes, errors and saving restore", () => {
  const start = () => {
    benchCommand(["30", "1", "bench_a"], true);
    const gpu = device();
    for (let n = 0; n < 100; n++) gpu.frame(n); // into the second variant
    assertEquals(settings(), [1, 0, 1]);
    return gpu;
  };

  start();
  // what a page closing now would save
  assert(cvarWriteVariables().includes('bench_a "1"'));
  assert(cvarWriteVariables().includes('r_gputime "0"'));
  benchStop("stopped");
  assertEquals(settings(), [0, 1, 1]);

  // the player's own change wins and ends the run
  const gpu = start();
  cvarSet("bench_a", "2");
  gpu.frame(100);
  assertEquals(settings(), [0, 2, 1]);
  assert(printed.includes("a setting was changed"));
  cvarSet("bench_a", "1");

  benchCommand(["bench_a"], true);
  const broken = {
    gpuSamples: 0,
    gpuTotalMs: 0,
    get gpuStatus(): number {
      throw new Error("lost");
    },
  };
  assertThrows(() => {
    for (let n = 0; n < 100; n++) benchFrame(broken, n / 60);
  });
  assertEquals(settings(), [0, 1, 1]);
});

Deno.test("r_bench: refuses before starting; no server may run it", () => {
  for (const name of ["no_such_cvar", "r_gputime", "vid_dynres"]) {
    benchCommand(["bench_a", name], true);
    assert(printed.includes(`can't measure ${name}`));
  }
  benchCommand([], false);
  assertEquals(settings(), [0, 1, 1]);
  assert(!vidState.holdAdaptive);
  assertEquals(cmdServerMayRun("r_bench"), false);
});
