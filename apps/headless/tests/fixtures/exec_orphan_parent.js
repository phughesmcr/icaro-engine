// A stand-in for the agent-mcp server (exec_test.js): it starts exec's real
// runner on a loop that never reads stdin, prints the runner's pid, and waits
// to be killed. Run with --allow-run=deno and --allow-read.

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
  stdout: "null",
  stderr: "null",
}).spawn();
const writer = proc.stdin.getWriter();
await writer.write(
  new TextEncoder().encode(
    JSON.stringify({ code: "for (;;) {}", seed: 1, api: [] }) + "\n",
  ),
);
console.log(proc.pid);
await new Promise(() => {}); // until killed; stdin stays open
