// Run by tools/tests/dev_browser_test.ts, under deno run -A: what a browser
// dev session leaves behind when it ends during open. It opens one, waits
// until its child has started Vite, then ends it as its argument says (abort:
// the open's signal, as a cancelled MCP open; kill: SIGKILL to the child, as
// a crash), and looks for the child's processes and its folder. Prints JSON:
// { skip } when there is no Chromium, else { open, left, folder }: how the
// open ended, the processes of the child's still running, and whether the
// session's folder is.

import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { dev_open_with } from "../../../apps/headless/mcp/sessions.ts";
import { required } from "../../../tests/support/required.ts";

/** What the probe prints, but for { skip } */
export interface BrowserEndProbe {
  /** how the open ended: "opened", or "failed: " and why */
  open: string;
  /** the child's processes still running; null if Vite never ran */
  left: string[] | null;
  /** whether the session's folder is there; absent if Vite never ran */
  folder?: boolean;
}

interface ProcessInfo {
  pid: number;
  ppid: number;
  command: string;
}

const print = (result: BrowserEndProbe) => console.log(JSON.stringify(result));

if (existsSync(chromium.executablePath()) === false) {
  console.log(JSON.stringify({ skip: "no Chromium (npx playwright install)" }));
  Deno.exit(0);
}

const mode = Deno.args[0];
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// Every process: pid, parent and command line
async function processes(): Promise<ProcessInfo[]> {
  const out = await new Deno.Command("ps", {
    args: ["-Ao", "pid=,ppid=,command="],
  }).output();
  return new TextDecoder().decode(out.stdout).split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m === null ? [] : [{ pid: +m[1], ppid: +m[2], command: m[3] }];
  });
}

function descendants(all: ProcessInfo[], pid: number): ProcessInfo[] {
  const found: ProcessInfo[] = [];
  for (const p of all) {
    if (p.ppid === pid) found.push(p, ...descendants(all, p.pid));
  }
  return found;
}

const abort = new AbortController();
const opening = dev_open_with({
  backend: "browser",
  base: "icaro",
  signal: abort.signal,
  timeout: 120_000,
}).then(
  async ({ session }) => {
    await session.close();
    return "opened";
  },
  (err: Error) => "failed: " + err.message.split("\n")[0],
);

// the child, once Vite runs under it
let child: ProcessInfo | null = null;
let mine: ProcessInfo[] = [];
for (let i = 0; i < 600 && child === null; i++) {
  await sleep(100);
  const all = await processes();
  const c = all.find((p) =>
    p.ppid === Deno.pid && p.command.includes("browser_backend.ts")
  );
  if (c === undefined) continue;
  const under = descendants(all, c.pid);
  if (under.some((p) => p.command.includes("vite"))) {
    child = c;
    mine = [c, ...under];
  }
}
if (child === null) {
  print({ open: await opening, left: null });
  Deno.exit(0);
}
const folder = required(
  /browser_backend\.ts\s+(\S+)/.exec(child.command),
  "the child's folder in its command line",
)[1];

if (mode === "abort") abort.abort();
else Deno.kill(child.pid, "SIGKILL");
const open = await opening;

let left = mine;
for (let i = 0; i < 100 && left.length > 0; i++) {
  await sleep(100);
  const pids = new Set((await processes()).map((p) => p.pid));
  left = left.filter((p) => pids.has(p.pid));
}
print({
  open,
  left: left.map((p) => p.command.slice(0, 120)),
  folder: existsSync(folder),
});
Deno.exit(0);
