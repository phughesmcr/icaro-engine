// Bench A/B (tools/dev/bench_ab.ts, deno task bench-ab): the order of the runs,
// the medians and the checksum verdict, on synthetic bench output.

import {
  assert,
  assertJson,
  assertThrows,
} from "../../tests/support/assert.ts";
import {
  bench_ab,
  bench_ab_args,
  bench_ab_format,
  bench_ab_parse,
  bench_ab_stat,
  type BenchAbSide,
} from "../dev/bench_ab.ts";

const output = (ms: number, checksum: number): string =>
  JSON.stringify({ start: { load_ms: ms, checksum } }, null, "\t");

/** A runner that takes each side's outputs in turn */
function scripted(base: string[], tree: string[]) {
  const left = { base: [...base], tree: [...tree] };
  return (side: BenchAbSide): Promise<string> => {
    const output = left[side].shift();
    if (output === undefined) throw new Error("no run left for the " + side);
    return Promise.resolve(output);
  };
}

Deno.test("bench-ab: runs the two trees alternately, one at a time", async () => {
  const order: BenchAbSide[] = [];
  let running = 0;
  const progress: number[] = [];
  await bench_ab("server", async (side) => {
    assert(++running === 1, "two runs at once");
    order.push(side);
    await new Promise((done) => setTimeout(done, 0));
    running--;
    return output(1, 7);
  }, { rounds: 3, progress: (_side, round) => progress.push(round) });

  assertJson(order, [
    "base",
    "tree", // the warm-up
    "base",
    "tree",
    "base",
    "tree",
    "base",
    "tree",
  ], "order");
  assertJson(progress, [0, 0, 1, 1, 2, 2, 3, 3], "rounds");
});

Deno.test("bench-ab: reports each side's median and spread without the warm-up", async () => {
  const runs = (...times: number[]) => times.map((ms) => output(ms, 7));
  const run = scripted(runs(900, 10, 30, 20), runs(900, 33, 11, 22));
  const result = await bench_ab("server", run, { rounds: 3 });

  assertJson(result.timings, [{
    name: "start load_ms",
    base: { median: 20, min: 10, max: 30 },
    tree: { median: 22, min: 11, max: 33 },
  }], "timings");
  assertJson(bench_ab_stat([4, 1, 3, 2]).median, 2.5, "an even count");

  const text = bench_ab_format(result);
  assert(text.includes("20 [10..30]"), text);
  assert(text.includes("+10.0%"), text);
  assert(text.includes("all 1 match"), text);
});

Deno.test("bench-ab: a checksum that differs between the trees fails", async () => {
  const run = scripted(
    [output(1, 7), output(1, 7)],
    [output(1, 8), output(1, 8)],
  );
  const result = await bench_ab("server", run, { rounds: 1 });

  assertJson(
    result.mismatches,
    ["start checksum: base 7, working tree 8"],
    "mismatch",
  );
  const text = bench_ab_format(result);
  assert(text.includes("CHECKSUM MISMATCH"), text);
  assert(!/all \d+ match/.test(text), text);
});

Deno.test("bench-ab: a checksum that changes within a tree or is missing fails", async () => {
  const unsteady = scripted(
    [output(1, 7), output(1, 7)],
    [output(1, 9), output(1, 7)], // only the warm-up differs
  );
  assertJson(
    (await bench_ab("server", unsteady, { rounds: 1 })).mismatches,
    ["start checksum: base 7, working tree 9 and 7"],
    "within a tree",
  );

  const skipped = scripted(
    Array(2).fill(
      JSON.stringify({ start: { load_ms: 1, hash: "ab" }, e1: { hash: "cd" } }),
    ),
    Array(2).fill(
      "skip e1 (not found)\n" +
        JSON.stringify({ start: { load_ms: 1, hash: "ab" } }),
    ),
  );
  const result = await bench_ab("build", skipped, { rounds: 1 });
  assertJson(
    result.mismatches,
    ["e1 hash: base cd, working tree none"],
    "missing",
  );
  assertJson(result.notes, ["working tree: skip e1 (not found)"], "notes");
});

Deno.test("bench-ab: tells times from checksums and counts", () => {
  const net = bench_ab_parse(
    "net",
    JSON.stringify({
      lqdm1: {
        parse_us_per_packet: 1.5,
        parse_check: "bf7c",
        predict_check: "-6.000",
        send_ms_per_frame: 0.2,
        send_us_per_client_frame: 27,
        checksum: "ef6d",
        ents: 16,
      },
    }),
  );
  assertJson([...net.timings.keys()], [
    "lqdm1 parse_us_per_packet",
    "lqdm1 send_ms_per_frame",
    "lqdm1 send_us_per_client_frame",
  ], "net times");
  assertJson(
    [...net.checksums.values()],
    ["bf7c", "-6.000", "ef6d"],
    "net checksums",
  );
  assertJson([...net.others], [["lqdm1 ents", "16"]], "net counts");

  const render = bench_ab_parse("render", '{"Draw_String 40 chars":2.5}');
  assertJson([...render.timings], [["Draw_String 40 chars", 2.5]], "render");
});

Deno.test("bench-ab: a bench without checksums is not reported as matching", async () => {
  const run = scripted(
    Array(2).fill('{"start":{"walk_us":3,"views":8}}'),
    Array(2).fill('{"start":{"walk_us":3,"views":9}}'),
  );
  const result = await bench_ab("world", run, { rounds: 1 });
  const text = bench_ab_format(result);

  assertJson(result.mismatches, [], "mismatches");
  assertJson(
    result.differences,
    ["start views: base 8, working tree 9"],
    "counts",
  );
  assert(text.includes("nothing was checked"), text);
});

Deno.test("bench-ab: reads its command line", () => {
  const known = ["net", "server"];
  assertJson(
    bench_ab_args(
      ["server", "--ref", "HEAD~1", "--", "-maps", "start"],
      known,
    ),
    { bench: "server", ref: "HEAD~1", rounds: 5, flags: ["-maps", "start"] },
    "flags after --",
  );
  const refused: [string[], RegExp][] = [
    [["--ref", "HEAD"], /bench/],
    [["../server", "--ref", "HEAD"], /bench/],
    [["server"], /--ref/],
    [["server", "net", "--ref", "HEAD"], /bench/],
    [["server", "--ref", "HEAD", "--rounds", "0"], /--rounds/],
    [["server", "--ref", "HEAD", "-maps", "start"], /'-m'/],
  ];
  for (const [argv, refusal] of refused) {
    assertThrows(
      () => bench_ab_args(argv, known),
      refusal,
      "accepted " + argv.join(" "),
    );
  }
});
