/**
 * Compare against a commit: `deno task dev-compare [--renderer name] --ref
 * <commit> <script>` runs one capture script on a commit and on the working
 * tree, on both renderers, and reports how far each shot differs. The script is
 * a local module whose default export gets { open, side, renderer }; open is
 * sessions.ts dev_open's, made a browser session of the side being captured,
 * and each shot it takes is a view of that name.
 *
 * The commit is captured twice: what its two runs differ by is the noise floor
 * that the working tree is held to. It exits with 0 if every view is within
 * it, 1 if one differs, and 2 for a bad command line or a run that failed. No
 * baseline images are kept. Web-only: no C counterpart.
 */

import { dirname, isAbsolute, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Png_Encode } from "../formats/png.js";
import { Dev_Checkout } from "./checkout.js";
import { Dev_DecodePng, Dev_DiffImages, Dev_WithinFloor } from "./diff.js";
import { dev_script_path } from "./run.ts";
import {
  dev_open,
  type DevOpenOptions,
  type DevSession,
} from "../../apps/headless/mcp/sessions.ts";

export type DevRenderer = "webgpu" | "webgl";

/** ref: the commit. again: it once more. tree: the working tree. */
export type DevSide = "ref" | "again" | "tree";

export type DevCompareArgs = {
  script: string;
  ref: string;
  renderers: DevRenderer[];
};

type Figures = Omit<ReturnType<typeof Dev_DiffImages>, "image">;

export type DevViewResult = {
  view: string;
  /** missing: one side didn't take it; size: the pictures differ in size */
  status: "same" | "differs" | "missing" | "size";
  /** the working tree against the commit */
  figures: Figures | null;
  /** the commit against itself */
  floor: Figures | null;
  /** the diff picture, written for a view that differs */
  diff: string | null;
};

/** A run's shots: each view's name and file */
export type DevShots = Map<string, string>;

const OUT = fileURLToPath(new URL("out/", import.meta.url));

/** The command line; throws if it is bad */
export function dev_compare_args(args: string[]): DevCompareArgs {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ref: { type: "string" }, renderer: { type: "string" } },
  });
  if (values.ref === undefined || values.ref === "") {
    throw new Error("--ref names the commit to compare against");
  }
  if (positionals.length !== 1) throw new Error("give one capture script");
  const { renderer } = values;
  if (
    renderer !== undefined && renderer !== "webgpu" && renderer !== "webgl"
  ) {
    throw new Error("--renderer is webgpu or webgl");
  }
  return {
    script: positionals[0],
    ref: values.ref,
    renderers: renderer === undefined ? ["webgpu", "webgl"] : [renderer],
  };
}

/**
 * The script's open options for one run. The compare chooses the backend, the
 * renderer and what is served, so a script that names one of them throws.
 */
export function dev_compare_options(
  options: DevOpenOptions,
  renderer: DevRenderer,
  checkout: string | null,
): DevOpenOptions {
  if (options.backend !== undefined && options.backend !== "browser") {
    throw new Error("dev-compare: a capture script's sessions are browsers");
  }
  for (const key of ["renderer", "ref", "checkout"] as const) {
    if (options[key] !== undefined) {
      throw new Error("dev-compare chooses " + key + "; leave it out of open");
    }
  }
  return {
    ...options,
    backend: "browser",
    renderer,
    ...(checkout === null ? {} : { checkout }),
  };
}

/** A view's name: the relative .png the script gave shot, kept in its folder */
export function dev_compare_view(file: string): string {
  const name = normalize(file).replaceAll("\\", "/");
  if (
    isAbsolute(file) === true || name === ".." ||
    name.startsWith("../") === true || /\.png$/i.test(name) === false
  ) {
    throw new Error(
      "dev-compare: shot takes a relative .png name, not " +
        JSON.stringify(file),
    );
  }
  return name;
}

/** Runs the script once and resolves with the shots it took, under dir */
async function capture(
  script: (api: unknown) => unknown,
  side: DevSide,
  renderer: DevRenderer,
  checkout: string | null,
  dir: string,
): Promise<DevShots> {
  const shots: DevShots = new Map();
  const sessions: Promise<DevSession>[] = [];
  const open = (options: DevOpenOptions = {}) => {
    const session = dev_open(dev_compare_options(options, renderer, checkout))
      .then((s) => {
        const shot = s.shot.bind(s);
        const stats = s.stats.bind(s);
        s.shot = async (file: string) => {
          const view = dev_compare_view(file);
          if (shots.has(view) === true) {
            throw new Error("dev-compare: two shots are named " + view);
          }
          const path = join(dir, view);
          const written = await shot(path);
          shots.set(view, path);
          return written;
        };
        // by the name it gave shot, too
        s.stats = (file: string) =>
          stats(shots.get(normalize(file).replaceAll("\\", "/")) ?? file);
        return s;
      });
    sessions.push(session);
    return session;
  };
  try {
    await script({ open, side, renderer });
  } finally {
    await Promise.all(
      sessions.map((s) => s.then((session) => session.close(), () => {})),
    );
  }
  return shots;
}

/**
 * The result of each view of the three runs, writing a diff picture under
 * diff_dir for each one that differs. The commit's two runs must have taken
 * the same views at the same sizes.
 */
export async function dev_compare_shots(
  ref: DevShots,
  again: DevShots,
  tree: DevShots,
  diff_dir: string,
): Promise<DevViewResult[]> {
  const unstable = [...new Set([...ref.keys(), ...again.keys()])].filter((v) =>
    ref.has(v) === false || again.has(v) === false
  );
  if (unstable.length > 0) {
    throw new Error(
      "dev-compare: two runs of the ref took different shots: " +
        unstable.join(", "),
    );
  }
  const views = [...new Set([...ref.keys(), ...tree.keys()])];
  if (views.length === 0) throw new Error("dev-compare: the script took none");

  const read = async (path: string) =>
    await Dev_DecodePng(await Deno.readFile(path));
  const results: DevViewResult[] = [];
  for (const view of views) {
    const result: DevViewResult = {
      view,
      status: "missing",
      figures: null,
      floor: null,
      diff: null,
    };
    results.push(result);
    const from = ref.get(view);
    const to = tree.get(view);
    if (from === undefined || to === undefined) continue;

    const a = await read(from);
    const twice = await read(again.get(view)!);
    if (a.width !== twice.width || a.height !== twice.height) {
      throw new Error("dev-compare: " + view + " changes size on the ref");
    }
    const { image: _, ...floor } = Dev_DiffImages(a, twice);
    result.floor = floor;

    const b = await read(to);
    if (a.width !== b.width || a.height !== b.height) {
      result.status = "size";
      continue;
    }
    const { image, ...figures } = Dev_DiffImages(a, b, floor.max);
    result.figures = figures;
    if (Dev_WithinFloor(figures, floor) === true) {
      result.status = "same";
      continue;
    }
    result.status = "differs";
    result.diff = join(diff_dir, view);
    await Deno.mkdir(dirname(result.diff), { recursive: true });
    await Deno.writeFile(
      result.diff,
      await Png_Encode(a.width, a.height, image),
    );
  }
  return results;
}

/** A result as the task prints it */
export function dev_compare_line(
  renderer: DevRenderer,
  r: DevViewResult,
): string {
  const numbers = (f: Figures) =>
    "any " + f.any.toFixed(3) + "%  mean " + f.mean.toFixed(3) + "  max " +
    f.max;
  let line = r.status.padEnd(9) + renderer.padEnd(8) + r.view;
  if (r.figures !== null && r.floor !== null) {
    line += "  over " + r.figures.over.toFixed(3) + "%  " +
      numbers(r.figures) + "  (floor " + numbers(r.floor) + ")";
  }
  if (r.figures !== null && r.figures.box !== null && r.status === "differs") {
    line += "\n         box " + r.figures.box.join(",");
  }
  if (r.diff !== null) line += "\n         " + r.diff;
  return line;
}

/**
 * Compares the working tree against args.ref, reporting each view as it is
 * known. Resolves with whether every view was within the floor.
 */
export async function dev_compare(
  args: DevCompareArgs,
  cwd: string,
  report: (line: string) => void,
): Promise<boolean> {
  const path = dev_script_path(args.script, cwd);
  const module = await import(pathToFileURL(path).href);
  if (typeof module.default !== "function") {
    throw new Error(
      "dev-compare: " + path + " has no default export function",
    );
  }

  // one export for every run, beside the working tree
  const temp = await Deno.makeTempDir({ prefix: "icaro-compare-" });
  let same = true;
  try {
    const checkout = join(temp, "checkout");
    const sha = await Dev_Checkout(args.ref, checkout);
    await Deno.mkdir(OUT, { recursive: true });
    const out = await Deno.makeTempDir({ dir: OUT, prefix: "compare-" });
    report("against " + args.ref + " (" + sha.slice(0, 9) + "), in " + out);

    for (const renderer of args.renderers) {
      const run = (side: DevSide) =>
        capture(
          module.default,
          side,
          renderer,
          side === "tree" ? null : checkout,
          join(out, renderer, side),
        );
      const ref = await run("ref");
      const again = await run("again");
      const tree = await run("tree");
      const results = await dev_compare_shots(
        ref,
        again,
        tree,
        join(out, renderer, "diff"),
      );
      for (const result of results) {
        report(dev_compare_line(renderer, result));
        if (result.status !== "same") same = false;
      }
    }
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
  return same;
}

if (import.meta.main) {
  let args: DevCompareArgs;
  try {
    args = dev_compare_args(Deno.args);
  } catch (err) {
    console.error((err as Error).message);
    console.error(
      "usage: deno task dev-compare [--renderer webgpu|webgl] " +
        "--ref <commit> <script.js>",
    );
    Deno.exit(2);
  }
  try {
    // deno task runs from the repository root; INIT_CWD is where it was typed
    const same = await dev_compare(
      args,
      Deno.env.get("INIT_CWD") ?? Deno.cwd(),
      (line) => console.log(line),
    );
    console.log(same === true ? "within the floor" : "differs");
    if (same === false) Deno.exit(1);
  } catch (err) {
    console.error(err);
    Deno.exit(2);
  }
}
