// Origin: Icaro
//
// The dev functions a dev session's dev_read and dev_write may call: the one
// table that writes those tools' descriptions (mcp/dev_tools.ts) and that the
// dev children check each call against (tools/dev/headless_child.ts,
// tools/dev/browser_backend.ts) before they import anything. Any other module
// or export of the dev modules is refused, however it is named. Web-only: no
// C counterpart.
//
// A leaf: it imports nothing, so the play server can list it without
// reaching the dev modules. apps/headless/tests/mcp/dev_tools_test.js checks
// it against the modules' exports.

/** What a session may read, by dev module: name(arguments) */
export const DEV_READS: Readonly<Record<string, readonly string[]>> = {
  cvars: ["get(name)", "find(pattern)"],
  commands: ["get(name)", "find(pattern)"],
  files: ["find(name)", "searchPath()", "maps()"],
  edicts: ["get(num, fields?)", "find({ classname?, field?, value?, limit? })"],
  netplay: ["read(next?)"],
};

/** What a session may write, by dev module */
export const DEV_WRITES: Readonly<Record<string, readonly string[]>> = {
  edicts: ["set(num, { field: value })"],
  view: [
    "set({ origin?, angles?, fov? })",
    "freeze({ time?, seed?, hide? })",
    "thaw()",
    "draw()",
  ],
};

/** dev_read's table, or dev_write's */
export type DevCallKind = "read" | "write";

const TABLES: Record<DevCallKind, Readonly<Record<string, readonly string[]>>> =
  { read: DEV_READS, write: DEV_WRITES };

// "get(num, fields?)" -> "get"
const fn_name = (signature: string) =>
  signature.slice(0, signature.indexOf("("));

/** A table as a description: "cvars get(name), find(pattern); ..." */
export function dev_call_list(kind: DevCallKind): string {
  return Object.entries(TABLES[kind]).map(([module, fns]) =>
    module + " " + fns.join(", ")
  ).join("; ");
}

/**
 * A call's module, function and arguments, once the table lists them; else
 * an error that names only what the caller sent and the names there are (a
 * dev module's import error would name its absolute path).
 */
export function dev_call_check(
  kind: DevCallKind,
  call: { module?: unknown; fn?: unknown; args?: unknown },
): { module: string; fn: string; args: unknown[] } {
  const tool = "dev_" + kind;
  const table = TABLES[kind];
  const { module, fn, args = [] } = call;
  if (typeof module !== "string" || Object.hasOwn(table, module) === false) {
    throw new Error(
      tool + ": no module " + JSON.stringify(module) + " (modules: " +
        Object.keys(table).join(", ") + ")",
    );
  }
  const names = table[module].map(fn_name);
  if (typeof fn !== "string" || names.includes(fn) === false) {
    throw new Error(
      tool + ": " + module + " has no function " + JSON.stringify(fn) +
        " (functions: " + names.join(", ") + ")",
    );
  }
  if (Array.isArray(args) === false) {
    throw new Error(tool + ": args is a list");
  }
  return { module, fn, args };
}
