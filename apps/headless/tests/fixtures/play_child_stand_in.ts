// A stand-in for apps/headless/mcp/session_child.ts, run with its flags
// (sessions.ts PLAY_BACKENDS) by agent_mcp_test.js. Its argument picks what it
// does:
//   probe: tries the network, a write, a spawn of echo and one of deno, and
//     prints how each failed
//   die-in-open: dies on its first request, with a stack trace on stderr
//   die-after-open: answers open, then dies on the next request the same way
//   silent: never answers
//   hang-after-open: answers open, then nothing
//   answer-all: answers every request as done, as a child that checks
//     nothing would (dev_tools_test.js)

import { TextLineStream } from "@std/streams/text-line-stream";

const mode = Deno.args[0];

// How an attempt failed: the error's name, or "allowed"
async function attempt(f: () => Promise<unknown>): Promise<string> {
  try {
    await f();
    return "allowed";
  } catch (err) {
    return err instanceof Error ? err.name : String(err);
  }
}

if (mode === "probe") {
  const file = "play_child_stand_in.written";
  const result = {
    net: await attempt(async () => {
      (await Deno.connect({ hostname: "127.0.0.1", port: 9 })).close();
    }),
    write: await attempt(async () => {
      await Deno.writeTextFile(file, "x");
      await Deno.remove(file);
    }),
    run: await attempt(() =>
      new Deno.Command("echo", { args: ["x"] }).output()
    ),
    // play's child runs it, for exec's process
    deno: await attempt(() =>
      new Deno.Command("deno", { args: ["--version"] }).output()
    ),
  };
  console.log(JSON.stringify(result));
  Deno.exit(0);
}

const lines = Deno.stdin.readable.pipeThrough(new TextDecoderStream())
  .pipeThrough(new TextLineStream());
let answered = 0;
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (mode === "silent") continue;
  if (mode === "answer-all") {
    const result = {
      text: JSON.stringify("ran " + op),
      tic: 0,
      hash: "",
      protocol: 2,
    };
    console.log(JSON.stringify({ id, ok: true, result }));
    continue;
  }
  if (mode === "hang-after-open") {
    if (answered++ === 0) {
      console.log(JSON.stringify({ id, ok: true, result: { protocol: 2 } }));
    }
    continue;
  }
  if (mode === "die-after-open" && answered === 0) {
    console.log(JSON.stringify({ id, ok: true, result: { protocol: 2 } }));
    answered++;
    continue;
  }
  // uncaught: Deno prints the stack, with this file's path, and exits 1
  throw new Error("the stand-in dies");
}
