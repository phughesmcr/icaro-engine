// Origin: Icaro
// The server Worker of a developer session: the agent's entry, plus the dev
// functions that read or write the server's state and a session's serverEval.
// The client build leaves it out; remote.ts, view.ts and tools/dev call it.

import "../agent/server_worker_entry.ts";
import { serverProbeRegister } from "../../../src/host/server_probes.ts";
import * as edicts from "./edicts.ts";
import * as guard from "./guard.ts";
import * as view_server from "./view_server.ts";

const modules: Readonly<Record<string, object>> = {
  edicts,
  guard,
  view_server,
};

// args: [module, function, its arguments]
serverProbeRegister("dev", (args) => {
  const [module, fn, rest] = args as [string, string, unknown[]];
  const functions = Object.hasOwn(modules, module) ? modules[module] : null;
  if (functions === null || Object.hasOwn(functions, fn) === false) {
    throw new Error("dev: the server has no " + module + "." + fn);
  }
  const call = (functions as Record<string, unknown>)[fn];
  return (call as (...args: unknown[]) => unknown)(...rest);
});

// not new URL("../../../", import.meta.url): Vite takes that for an asset
const ROOT = new URL(
  import.meta.url.replace(/apps\/headless\/dev\/[^/]*$/, ""),
);

/** An engine module by its path from the repository root, as eval's load */
function load(path: string): Promise<unknown> {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) === true) {
    throw new Error("load takes a path in the repository, not a URL");
  }
  const url = new URL(path, ROOT);
  if (url.href.startsWith(ROOT.href) !== true) {
    throw new Error("load: " + path + " is outside the repository");
  }
  return import(/* @vite-ignore */ url.href);
}

// A probe of its own, not a dev module: dev() reaches every export of one, and
// the MCP dev tool runs no code. args: [the function's source, its argument]
// deno-lint-ignore icaro/unhandled-async -- server_worker.ts catches it
serverProbeRegister("eval", async (args) => {
  guard.devCheckWrite("eval");
  const [source, ...rest] = args as [string, ...unknown[]];
  const fn = (0, eval)("(" + source + "\n)");
  if (typeof fn !== "function") throw new Error("eval takes a function");
  return await fn(load, ...rest);
});
