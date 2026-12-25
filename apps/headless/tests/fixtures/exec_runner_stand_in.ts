// A stand-in for apps/headless/mcp/exec_runner.js (exec_test.js): it sends the
// calls that a program could forge on its pipe, which exec.ts must refuse, then
// reports each reply as its return value.

const encoder = new TextEncoder();
const send = (m: unknown) =>
  Deno.stdout.writeSync(encoder.encode(JSON.stringify(m) + "\n"));

const reader = Deno.stdin.readable.pipeThrough(new TextDecoderStream())
  .getReader();
let buffered = "";
async function next_line() {
  for (;;) {
    const end = buffered.indexOf("\n");
    if (end >= 0) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      return line;
    }
    const { value, done } = await reader.read();
    if (done === true) Deno.exit(2);
    buffered += value;
  }
}

send({ ready: true });
await next_line(); // the code and the api
const forged = [
  ["dev_write", {}],
  ["exec", { code: "return 1" }],
  ["eval", {}],
  ["__proto__", {}],
  ["constructor", {}],
  ["toString", {}],
  [7, {}],
  ["step", []],
  ["step", "tics"],
  ["step", null],
];
const replies = [];
for (const [call, args] of forged) {
  send({ id: replies.length + 1, call, args });
  replies.push(JSON.parse(await next_line()));
}
send({ done: JSON.stringify(replies) });
Deno.exit(0);
