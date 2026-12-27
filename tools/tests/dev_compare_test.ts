// dev-compare (tools/dev/compare.ts, diff.ts): the figures, the floor and the
// command line. The browser runs themselves need a browser: see
// tools/dev/README.md.

import { Png_Encode, Png_EncodeStored } from "../formats/png.ts";
import {
  dev_compare_args,
  dev_compare_line,
  dev_compare_options,
  dev_compare_shots,
  dev_compare_view,
} from "../dev/compare.ts";
import {
  Dev_DecodePng,
  Dev_DiffImages,
  Dev_WithinFloor,
  type DevPicture,
} from "../dev/diff.ts";
import {
  assert,
  assertJson,
  assertRejects,
  assertThrows,
} from "../../tests/support/assert.ts";
import { required } from "../../tests/support/required.ts";
import type { DevOpenOptions } from "../../apps/headless/mcp/sessions.ts";

const picture = (
  width: number,
  height: number,
  rgb: Iterable<number>,
): DevPicture => ({
  width,
  height,
  rgb: new Uint8Array(rgb),
});

Deno.test("compare figures count, measure and box the pixels that differ", () => {
  // 3 x 2: pixel 1 differs by 2 levels, pixel 5 by 10 in one channel
  const a = picture(3, 2, new Array(18).fill(100));
  const b = picture(3, 2, new Array(18).fill(100));
  b.rgb.set([102, 99, 100], 3);
  b.rgb.set([100, 100, 90], 15);

  const all = Dev_DiffImages(a, b);
  assertJson(all.any, 100 * 2 / 6, "check 1");
  assertJson(all.over, 100 * 2 / 6, "check 2");
  assertJson(all.mean, (2 + 1 + 10) / 18, "check 3");
  assertJson(all.max, 10, "check 4");
  assertJson(all.box, [1, 0, 2, 1], "check 5");

  const over2 = Dev_DiffImages(a, b, 2);
  assertJson(over2.any, all.any, "check 6");
  assertJson(over2.over, 100 / 6, "check 7");
  assertJson(over2.box, [2, 1, 2, 1], "check 8");
  // grey where the same, yellow within the threshold, magenta over it
  assertJson(Array.from(over2.image.subarray(0, 3)), [25, 25, 25], "check 9");
  assertJson(Array.from(over2.image.subarray(3, 6)), [255, 255, 0], "check 10");
  assertJson(
    Array.from(over2.image.subarray(15, 18)),
    [255, 0, 255],
    "check 11",
  );

  const same = Dev_DiffImages(a, a);
  assertJson(
    [same.any, same.over, same.mean, same.max],
    [0, 0, 0, 0],
    "check 12",
  );
  assertJson(same.box, null, "check 13");
  assertThrows(
    () => Dev_DiffImages(a, picture(2, 3, a.rgb)),
    /the pictures differ in size/,
    "different sizes",
  );
});

Deno.test("compare holds a view to every figure of the floor", () => {
  const floor = { any: 1, mean: 0.5, max: 4 };
  assert(Dev_WithinFloor(floor, floor), "the floor itself");
  for (const key of ["any", "mean", "max"] as const) {
    assert(
      Dev_WithinFloor({ ...floor, [key]: floor[key] + 0.1 }, floor) === false,
      key,
    );
  }
});

Deno.test("compare decodes the PNG writers' pictures", async () => {
  const rgb = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const decoded = await Dev_DecodePng(await Png_Encode(2, 2, rgb));
  assertJson([decoded.width, decoded.height], [2, 2], "check 14");
  assertJson(Array.from(decoded.rgb), Array.from(rgb), "check 15");

  const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 0]);
  const opaque = await Dev_DecodePng(Png_EncodeStored(2, 1, rgba));
  assertJson(Array.from(opaque.rgb), [1, 2, 3, 4, 5, 6], "check 16");

  await assertRejects(() => Dev_DecodePng(new Uint8Array(16)), /not a PNG/);
});

Deno.test("compare undoes each PNG row filter, as screenshots use", async () => {
  // 2 x 5 RGB, a row for each filter, 0 to 4
  const rows = [
    [0, 10, 20, 30, 40, 50, 60],
    [1, 10, 20, 30, 5, 5, 5], // left
    [2, 1, 1, 1, 1, 1, 1], // up
    [3, 10, 10, 10, 10, 10, 10], // (left + up) / 2
    [4, 1, 1, 1, 1, 1, 1], // Paeth
  ];
  // the writers only write unfiltered rows, so the chunks are built here
  const stream = new Blob([new Uint8Array(rows.flat())]).stream()
    .pipeThrough(new CompressionStream("deflate"));
  const idat = new Uint8Array(await new Response(stream).arrayBuffer());
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length); // the CRC isn't read
    new DataView(out.buffer).setUint32(0, data.length);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(data, 8);
    return out;
  };
  const header = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 5, 8, 2, 0, 0, 0]);
  const png = new Uint8Array(
    await new Blob([
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", idat),
      chunk("IEND", new Uint8Array(0)),
    ]).arrayBuffer(),
  );

  const { rgb } = await Dev_DecodePng(png);
  assertJson(Array.from(rgb), [
    ...[10, 20, 30, 40, 50, 60],
    ...[10, 20, 30, 15, 25, 35],
    ...[11, 21, 31, 16, 26, 36],
    ...[15, 20, 25, 25, 33, 40],
    ...[16, 21, 26, 26, 34, 41],
  ], "check 17");
});

Deno.test("compare reports same, differing, missing and resized views", async () => {
  const dir = await Deno.makeTempDir({ prefix: "icaro-compare-test-" });
  try {
    const shot = async (name: string, width: number, levels: number[]) => {
      const path = dir + "/" + name;
      const rgb = new Uint8Array(levels.flatMap((v) => [v, v, v]));
      await Deno.writeFile(
        path,
        await Png_Encode(width, levels.length / width, rgb),
      );
      return path;
    };
    const one = await shot("one.png", 2, [10, 20]);
    const noisy = await shot("noisy.png", 2, [10, 23]);
    const near = await shot("near.png", 2, [10, 22]);
    const far = await shot("far.png", 2, [10, 40]);
    const tall = await shot("tall.png", 1, [10, 20]);

    const shots = (entries: Record<string, string>) =>
      new Map(Object.entries(entries));
    const results = await dev_compare_shots(
      shots({ a: one, b: one, c: one, d: one, e: one }),
      shots({ a: one, b: noisy, c: one, d: one, e: one }),
      shots({ a: one, b: near, c: far, d: tall, f: one }),
      dir + "/diff",
    );
    assertJson(
      results.map((r) => [r.view, r.status]),
      [
        ["a", "same"],
        ["b", "same"], // within what the ref itself differs by
        ["c", "differs"],
        ["d", "size"],
        ["e", "missing"],
        ["f", "missing"],
      ],
      "check 18",
    );
    assertJson(required(results[1].floor).max, 3, "check 19");
    assertJson(required(results[2].figures).max, 20, "check 20");
    assertJson(required(results[2].figures).box, [1, 0, 1, 0], "check 21");
    assertJson(
      (await Dev_DecodePng(await Deno.readFile(required(results[2].diff))))
        .width,
      2,
      "check 22",
    );
    assert(
      dev_compare_line("webgl", results[2]).includes("over 50.000%"),
      "the line",
    );

    await assertRejects(
      () => dev_compare_shots(shots({ a: one }), shots({}), shots({}), dir),
      /took different shots/,
    );
    await assertRejects(
      () => dev_compare_shots(shots({}), shots({}), shots({}), dir),
      /took none/,
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("compare's command line wants a ref and one script", () => {
  assertJson(dev_compare_args(["--ref", "HEAD", "a.js"]), {
    script: "a.js",
    ref: "HEAD",
    renderers: ["webgpu", "webgl"],
  }, "check 23");
  assertJson(
    dev_compare_args(["a.js", "--ref=dev", "--renderer", "webgl"]).renderers,
    ["webgl"],
    "check 24",
  );
  for (
    const bad of [
      ["a.js"],
      ["--ref", "HEAD"],
      ["--ref", "HEAD", "a.js", "b.js"],
      ["--ref", "HEAD", "--renderer", "canvas", "a.js"],
      ["--ref", "HEAD", "--nope", "a.js"],
    ]
  ) {
    assertThrows(
      () => dev_compare_args(bad),
      /--ref names|--renderer is|Unknown option|give one capture script/,
      `args ${bad.join(" ")}`,
    );
  }
});

Deno.test("compare chooses each session's browser, renderer and checkout", () => {
  assertJson(dev_compare_options({ base: "icaro" }, "webgl", "/c"), {
    base: "icaro",
    backend: "browser",
    renderer: "webgl",
    checkout: "/c",
  }, "check 25");
  assertJson(dev_compare_options({}, "webgpu", null), {
    backend: "browser",
    renderer: "webgpu",
  }, "check 26");
  const chosen: DevOpenOptions[] = [
    { backend: "headless" },
    { renderer: "webgpu" },
    { ref: "HEAD" },
    { checkout: "/x" },
  ];
  for (const options of chosen) {
    assertThrows(
      () => dev_compare_options(options, "webgpu", null),
      /^dev-compare/,
      `options ${JSON.stringify(options)}`,
    );
  }
});

Deno.test("compare keeps a view's name inside its folder", () => {
  assertJson(dev_compare_view("./water/a.png"), "water/a.png", "check 27");
  for (const bad of ["/tmp/a.png", "../a.png", "a/../../b.png", "a.jpg"]) {
    assertThrows(
      () => dev_compare_view(bad),
      /shot takes a relative \.png name/,
      `view ${bad}`,
    );
  }
});
