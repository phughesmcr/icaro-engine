// Run by tools/tests/dev_browser_test.ts, under deno run -A: that a browser
// session's step and observe ops check their arguments, and still take what
// means "left out" (null) and a map of the default size (true). Prints JSON:
// { skip } when there is no Chromium, else a list of OpArgsProbe.

import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { dev_open } from "../../../apps/headless/mcp/sessions.ts";

/** One call and its answer, "ok" or the error; the probe prints a list */
export interface OpArgsProbe {
  op: string;
  args: Record<string, unknown>;
  answer: string;
}

if (existsSync(chromium.executablePath()) === false) {
  console.log(JSON.stringify({ skip: "no Chromium (npx playwright install)" }));
  Deno.exit(0);
}

const left_out = {
  map: null,
  ents: null,
  yaw: null,
  pitch: null,
  face: null,
  impulse: null,
  hold: null,
};
const calls: [op: string, args: Record<string, unknown>][] = [
  ["step", { tics: 0, map: true }],
  ["step", { tics: 0, map: false }],
  ["step", { tics: 0, ...left_out }],
  ["observe", { map: true }],
  ["observe", { map: null, ents: null }],
  ["step", { tics: 0, yaw: "5" }],
  ["observe", { ents: "5" }],
  ["observe", { since: -1 }],
];

const answers: OpArgsProbe[] = [];
await using session = await dev_open({ backend: "browser", base: "icaro" });
await session.request("start");
for (const [op, args] of calls) {
  const answer = await session.request(op, args)
    .then(() => "ok", (err: Error) => err.message);
  answers.push({ op, args, answer });
}
console.log(JSON.stringify(answers));
