// Run by tools/tests/dev_browser_test.js, under deno run -A: what a browser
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

if (existsSync(chromium.executablePath()) === false) {
  console.log(JSON.stringify({ skip: "no Chromium (npx playwright install)" }));
  Deno.exit(0);
}

const mode = Deno.args[0];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Every process: pid, parent and command line
async function processes() {
  const out = await new Deno.Command("ps", {
    args: ["-Ao", "pid=,ppid=,command="],
  }).output();
  return new TextDecoder().decode(out.stdout).split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m === null ? [] : [{ pid: +m[1], ppid: +m[2], command: m[3] }];
  });
}

function descendants(all, pid) {
  const found = [];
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
  (err) => "failed: " + err.message.split("\n")[0],
);

// the child, once Vite runs under it
let child = null;
let mine = [];
for (let i = 0; i < 600 && child === null; i++) {
  await sleep(100);
  const all = await processes();
  const c = all.find((p) =>
    p.ppid === Deno.pid && p.command.includes("browser_backend.js")
  );
  if (c === undefined) continue;
  const under = descendants(all, c.pid);
  if (under.some((p) => p.command.includes("vite"))) {
    child = c;
    mine = [c, ...under];
  }
}
if (child === null) {
  console.log(JSON.stringify({ open: await opening, left: null }));
  Deno.exit(0);
}
const folder = /browser_backend\.js\s+(\S+)/.exec(child.command)[1];

if (mode === "abort") abort.abort();
else Deno.kill(child.pid, "SIGKILL");
const open = await opening;

let left = mine;
for (let i = 0; i < 100 && left.length > 0; i++) {
  await sleep(100);
  const pids = new Set((await processes()).map((p) => p.pid));
  left = left.filter((p) => pids.has(p.pid));
}
console.log(JSON.stringify({
  open,
  left: left.map((p) => p.command.slice(0, 120)),
  folder: existsSync(folder),
}));
Deno.exit(0);
