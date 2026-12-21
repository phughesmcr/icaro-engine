/**
 * The scenario runner: `deno task dev-run [--backend name] [--renderer name]
 * <script>`. The script is a local module whose default export gets { open }
 * (apps/headless/mcp/sessions.ts dev_open). The flags are what open takes where the script names
 * no option of its own. What it returns is printed, a string as it is and
 * anything else as JSON, and every session it opened is closed. Web-only: no C
 * counterpart.
 */

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  dev_open,
  type DevOpenOptions,
  type DevSession,
} from "../../apps/headless/mcp/sessions.ts";

/**
 * The absolute path of a script given on the command line, relative to cwd. A
 * script runs with the runner's permissions, so only a local file will do: a
 * URL (of two or more letters, so a Windows drive passes) or a network share
 * throws.
 */
export function dev_script_path(script: string, cwd: string): string {
  if (/^([a-z][a-z0-9+.-]+:|[\\/]{2})/i.test(script) === true) {
    throw new Error("dev-run runs a local script, not " + script);
  }
  const path = resolve(cwd, script);
  if (Deno.statSync(path).isFile !== true) {
    throw new Error("dev-run: " + path + " is not a file");
  }
  return path;
}

/** The runner's flags and the script from its command line; null if bad */
export function dev_args(
  args: string[],
): { script: string; defaults: DevOpenOptions } | null {
  const defaults: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = /^--(backend|renderer)(?:=(.*))?$/.exec(args[i]);
    if (flag !== null) {
      const value = flag[2] ?? args[++i];
      if (value === undefined || value === "") return null;
      defaults[flag[1]] = value;
    } else if (args[i].startsWith("-") === true) {
      return null;
    } else {
      rest.push(args[i]);
    }
  }
  if (rest.length !== 1) return null;
  return { script: rest[0], defaults: defaults as DevOpenOptions };
}

/** options over the runner's defaults; renderer is a browser's alone */
export function dev_options(
  options: DevOpenOptions,
  defaults: DevOpenOptions,
): DevOpenOptions {
  const { renderer, ...common } = defaults;
  const merged: DevOpenOptions = { ...common, ...options };
  if (
    merged.backend === "browser" && merged.renderer === undefined &&
    renderer !== undefined
  ) {
    merged.renderer = renderer;
  }
  return merged;
}

/** Runs a script and resolves with what its default export returned */
export async function dev_run(
  script: string,
  cwd: string,
  defaults: DevOpenOptions = {},
): Promise<unknown> {
  const path = dev_script_path(script, cwd);
  const module = await import(pathToFileURL(path).href);
  if (typeof module.default !== "function") {
    throw new Error("dev-run: " + path + " has no default export function");
  }

  const sessions: Promise<DevSession>[] = [];
  const open = (options: DevOpenOptions = {}) => {
    const session = dev_open(dev_options(options, defaults));
    sessions.push(session);
    return session;
  };
  try {
    return await module.default({ open });
  } finally {
    // one that failed to open has closed itself
    await Promise.all(
      sessions.map((s) => s.then((session) => session.close(), () => {})),
    );
  }
}

if (import.meta.main) {
  const parsed = dev_args(Deno.args);
  if (parsed === null) {
    console.error(
      "usage: deno task dev-run [--backend headless|browser] " +
        "[--renderer webgpu|webgl] <script.js>",
    );
    Deno.exit(2);
  }
  try {
    // deno task runs from the repository root; INIT_CWD is where it was typed
    const result = await dev_run(
      parsed.script,
      Deno.env.get("INIT_CWD") ?? Deno.cwd(),
      parsed.defaults,
    );
    if (result !== undefined) {
      console.log(
        typeof result === "string" ? result : JSON.stringify(result, null, 2),
      );
    }
  } catch (err) {
    console.error(err);
    Deno.exit(1);
  }
}
