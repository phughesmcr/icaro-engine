/**
 * The scenario runner: `deno task dev-run <script>`. The script is a local
 * module whose default export gets { open } (session.ts dev_open). What it
 * returns is printed, a string as it is and anything else as JSON, and every
 * session it opened is closed. Web-only: no C counterpart.
 */

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { dev_open, type DevOpenOptions, type DevSession } from "./session.ts";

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

/** Runs a script and resolves with what its default export returned */
export async function dev_run(script: string, cwd: string): Promise<unknown> {
  const path = dev_script_path(script, cwd);
  const module = await import(pathToFileURL(path).href);
  if (typeof module.default !== "function") {
    throw new Error("dev-run: " + path + " has no default export function");
  }

  const sessions: Promise<DevSession>[] = [];
  const open = (options?: DevOpenOptions) => {
    const session = dev_open(options);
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
  if (Deno.args.length !== 1) {
    console.error("usage: deno task dev-run <script.js>");
    Deno.exit(2);
  }
  try {
    // deno task runs from the repository root; INIT_CWD is where it was typed
    const result = await dev_run(
      Deno.args[0],
      Deno.env.get("INIT_CWD") ?? Deno.cwd(),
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
