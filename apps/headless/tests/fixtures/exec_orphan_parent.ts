// A stand-in for the agent-mcp server (exec_test.js): it starts exec's real
// runner on a loop that never reads stdin, prints the runner's pid, and waits
// to be killed. With the argument "starting" it prints the pid at once, before
// the runner is ready; otherwise as soon as it has sent the code. Run with
// --allow-run=deno and --allow-read.

import { fileURLToPath } from "node:url";
import { EXEC_FLAGS } from "../../mcp/exec.ts";

const proc = new Deno.Command("deno", {
  args: [
    ...EXEC_FLAGS,
    fileURLToPath(new URL("../../mcp/exec_runner.js", import.meta.url)),
  ],
  cwd: "/",
  clearEnv: true,
  env: { DENO_DIR: "/dev/null/deno" },
  stdin: "piped",
  stdout: "piped",
  stderr: "null",
}).spawn();
if (Deno.args[0] === "starting") console.log(proc.pid);
// the runner's first line: it is ready for the code
await proc.stdout.getReader().read();
const writer = proc.stdin.getWriter();
await writer.write(
  new TextEncoder().encode(
    JSON.stringify({ code: "for (;;) {}", seed: 1, api: [] }) + "\n",
  ),
);
if (Deno.args[0] !== "starting") console.log(proc.pid);
await new Promise(() => {}); // until killed; stdin stays open
