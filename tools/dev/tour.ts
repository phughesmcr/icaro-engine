/**
 * The map tour: `deno task dev-tour [flags] [maps]` loads each map of any base
 * or game in a developer-tool session (session.ts), runs it for a moment and
 * reports its errors, warnings and load time, then changes level from the first
 * map to the second. It exits with 1 if any had an error. Web-only: no C
 * counterpart.
 *
 * Without maps it tours every map the content lists: with --game, the ones
 * that aren't only in id1's paks (the `maps` command's), else all of them. A
 * headless session lists them for both backends: a browser can't list the
 * loose files it hasn't loaded, such as LibreQuake's deathmatch maps.
 */

import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  dev_open,
  type DevLogEntry,
  type DevOpenOptions,
  type DevSession,
} from "./session.ts";

export type DevTourOptions = {
  base?: string; // as open's; default "librequake"
  game?: string[];
  maps?: string[]; // default: every map of the content
  backend?: DevOpenOptions["backend"]; // as open's; default "headless"
  renderer?: "webgpu" | "webgl"; // a browser's
  tics?: number; // lockstep tics a map runs, 1/72 s each (default 72)
  timeout?: number; // ms a request may take
  serverWorker?: boolean; // as open's; default true
};

export type DevTourHooks = {
  /** Runs on each map once it has loaded, before its tics */
  each?: (session: DevSession, map: string) => Promise<unknown>;
  /** Gets each result as soon as it is known */
  report?: (result: DevTourResult) => void;
};

export type DevTourResult = {
  /** null for what was logged while the session opened */
  map: string | null;
  load_ms: number | null;
  errors: string[];
  warnings: string[];
  /** failed requests that don't count against the map */
  notes: string[];
};

export type DevTourVerdict = "error" | "warning" | "note" | null;

const LIT_404 = /\/maps\/[^/]+\.lit$/;

/**
 * What a log entry means for a tour. Errors fail it: console.error and uncaught
 * errors, WebGPU validation errors and warnings, a hostError the engine
 * printed, and a failed request. strict is for LibreQuake and Icaro's base,
 * whose expected 404s the backend already leaves out (tools/browser/lib.js
 * ALLOWED_404), but for a loose map's missing .lit, which is optional. Other
 * content has optional files nobody has listed, so there a 404 is only noted.
 */
export function dev_tour_judge(
  entry: Pick<DevLogEntry, "kind" | "text">,
  strict: boolean,
): DevTourVerdict {
  const { kind, text } = entry;
  if (kind === "error" || kind === "gpu") return "error";
  if (kind === "warn") return "warning";
  if (kind === "http") {
    if (text.startsWith("HTTP 404: ") === false) return "error";
    return strict === false || LIT_404.test(text) === true ? "note" : "error";
  }
  if (text.startsWith("Host_Error:") === true) return "error";
  return /^warning\b/i.test(text) === true ? "warning" : null;
}

/** A result fails the tour if it has an error */
export function dev_tour_failed(results: DevTourResult[]): boolean {
  return results.some((r) => r.errors.length > 0);
}

/** Every map of the content, as a headless session lists them */
async function dev_tour_maps(base: string, game: string[]): Promise<string[]> {
  const session = await dev_open({
    base,
    ...(game.length === 0 ? {} : { game }),
  });
  try {
    const found: { name: string; base: boolean }[] = await session.dev(
      "files",
      "maps",
    );
    const maps = found.filter((m) => game.length === 0 || m.base === false)
      .map((m) => m.name);
    if (maps.length === 0) throw new Error("dev-tour: no maps found");
    return maps;
  } finally {
    await session.close();
  }
}

/** Tours the maps and resolves with a result per map */
export async function dev_tour(
  options: DevTourOptions = {},
  hooks: DevTourHooks = {},
): Promise<DevTourResult[]> {
  const {
    base = "librequake",
    game = [],
    backend = "headless",
    renderer,
    tics = 72,
    timeout,
    serverWorker,
  } = options;
  const strict = game.length === 0 &&
    (base === "librequake" || base === "icaro");
  const open = () =>
    dev_open({
      backend,
      base,
      ...(game.length === 0 ? {} : { game }),
      ...(renderer === undefined ? {} : { renderer }),
      ...(timeout === undefined ? {} : { timeout }),
      ...(serverWorker === undefined ? {} : { serverWorker }),
    });

  const results: DevTourResult[] = [];
  let session: DevSession | null = null;
  let seen = 0; // the log's position
  const shots = await Deno.makeTempDir({ prefix: "icaro-tour-" });

  const result = (map: string | null): DevTourResult => ({
    map,
    load_ms: null,
    errors: [],
    warnings: [],
    notes: [],
  });
  // Sorts what the session has logged since the last call into the result
  const collect = async (s: DevSession, into: DevTourResult) => {
    for (const entry of await s.log(seen)) {
      seen = entry.seq + 1;
      const verdict = dev_tour_judge(entry, strict);
      if (verdict === "error") into.errors.push(entry.text);
      else if (verdict === "warning") into.warnings.push(entry.text);
      else if (verdict === "note") into.notes.push(entry.text);
    }
  };
  const add = (r: DevTourResult) => {
    results.push(r);
    hooks.report?.(r);
  };
  // a new session, with what it logged while opening as a result of its own
  const start = async (): Promise<DevSession> => {
    session = await open();
    seen = 0;
    const opened = result(null);
    await collect(session, opened);
    if (opened.errors.length + opened.warnings.length > 0) add(opened);
    return session;
  };

  const run = async (s: DevSession, map: string, into: DevTourResult) => {
    const from = performance.now();
    await s.map(map);
    // in a browser a shot waits out the pipeline warm-up and draws the view
    const shot = join(shots, "view.png");
    if (backend === "browser") await s.shot(shot);
    into.load_ms = Math.round(performance.now() - from);
    await hooks.each?.(s, map);
    // a full turn in four steps, so more than the spawn's view is drawn
    for (let i = 0; i < 4; i++) {
      const n = Math.floor(tics * (i + 1) / 4) - Math.floor(tics * i / 4);
      await s.step(n, { yaw: 90 });
      if (backend === "browser") await s.shot(shot);
    }
  };

  // the server's own level change, which keeps the client connected
  const change = async (
    s: DevSession,
    from: string,
    to: string,
    into: DevTourResult,
  ) => {
    await s.map(from);
    await s.cmd("changelevel " + to);
    await s.step(tics);
    const on = await s.serverEval(async (load) =>
      (await load("src/server/state.ts")).sv.name
    );
    if (on !== to) into.errors.push("changelevel left the server on " + on);
  };

  try {
    const named = options.maps ?? [];
    const maps = named.length > 0 ? named : await dev_tour_maps(base, game);
    let s: DevSession = await start();

    // one map's result, or the level change's, in the session in hand
    const one = async (
      name: string,
      take: (s: DevSession, into: DevTourResult) => Promise<void>,
    ): Promise<boolean> => {
      const current = result(name);
      let broken = false;
      try {
        if (session === null) s = await start();
        await take(s, current);
      } catch (err) {
        current.errors.push(err instanceof Error ? err.message : String(err));
        broken = true;
      }
      if (session !== null) {
        // a session whose process ended has no log left to give
        await collect(session, current).catch(() => {});
      }
      add(current);
      // the next map gets a fresh engine
      if (broken === true && session !== null) {
        await (session as DevSession).close();
        session = null;
      }
      return current.errors.length === 0;
    };

    const clean: string[] = [];
    for (const map of maps) {
      if (await one(map, (s, into) => run(s, map, into))) clean.push(map);
    }
    // between two maps that load by themselves
    if (clean.length > 1) {
      const [from, to] = clean;
      await one(from + " -> " + to, (s, into) => change(s, from, to, into));
    }
  } finally {
    await (session as DevSession | null)?.close();
    await Deno.remove(shots, { recursive: true });
  }
  return results;
}

/** The options and maps of a command line; throws if it is bad */
export function dev_tour_args(args: string[]): DevTourOptions {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: "string" },
      game: { type: "string", multiple: true },
      browser: { type: "boolean" },
      renderer: { type: "string" },
      tics: { type: "string" },
      timeout: { type: "string" },
      "page-server": { type: "boolean" },
    },
  });
  const options: DevTourOptions = { maps: positionals };
  if (values.base !== undefined) options.base = values.base;
  if (values.game !== undefined) options.game = values.game;
  if (values.browser === true) options.backend = "browser";
  if (values["page-server"] === true) options.serverWorker = false;
  if (values.renderer !== undefined) {
    if (values.renderer !== "webgpu" && values.renderer !== "webgl") {
      throw new Error("--renderer is webgpu or webgl");
    }
    options.renderer = values.renderer;
    options.backend = "browser";
  }
  const number = (flag: string, value: string) => {
    const n = Number(value);
    if (Number.isInteger(n) === false || n < 0) {
      throw new Error(flag + " is a whole number");
    }
    return n;
  };
  if (values.tics !== undefined) options.tics = number("--tics", values.tics);
  if (values.timeout !== undefined) {
    options.timeout = number("--timeout", values.timeout) * 1000;
  }
  return options;
}

/** A result as the task prints it */
export function dev_tour_line(r: DevTourResult): string {
  const lines = [
    (r.errors.length > 0 ? "FAIL  " : "ok    ") +
    (r.map ?? "(opening)").padEnd(16) +
    (r.load_ms === null ? "" : " load " + r.load_ms + " ms") +
    "  errors " + r.errors.length + "  warnings " + r.warnings.length +
    (r.notes.length > 0 ? "  404s " + r.notes.length : ""),
  ];
  for (const error of r.errors) lines.push("      " + error);
  return lines.join("\n");
}

/** Each different line, with how often it came, the most frequent first */
function counted(lines: string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])
    .map(([line, n]) => "  " + n + "x " + line);
}

if (import.meta.main) {
  let options: DevTourOptions;
  try {
    options = dev_tour_args(Deno.args);
  } catch (err) {
    console.error((err as Error).message);
    console.error(
      "usage: deno task dev-tour [--base name] [--game dir] [--browser] " +
        "[--renderer webgpu|webgl] [--tics n] [--timeout seconds] " +
        "[--page-server] [maps]",
    );
    Deno.exit(2);
  }
  try {
    const results = await dev_tour(options, {
      report: (r) => console.log(dev_tour_line(r)),
    });
    const warnings = counted(results.flatMap((r) => r.warnings));
    if (warnings.length > 0) console.log("warnings:\n" + warnings.join("\n"));
    const notes = counted(results.flatMap((r) => r.notes));
    if (notes.length > 0) {
      console.log("404s, not failures:\n" + notes.join("\n"));
    }
    const maps = results.filter((r) => r.map !== null);
    const failed = maps.filter((r) => r.errors.length > 0).length;
    console.log(maps.length + " maps, " + failed + " failed");
    if (dev_tour_failed(results) === true) Deno.exit(1);
  } catch (err) {
    console.error(err);
    Deno.exit(1);
  }
}
