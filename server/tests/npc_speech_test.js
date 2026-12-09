// server/npc_speech.ts: the one speech arbiter and the line table.

import { assert, assertEqual } from "../../tests/support/assert.js";
import {
  LINES,
  Phrases,
  quietAsked,
  SpeechArbiter,
  talkAsked,
} from "../npc_speech.ts";

/** 0.5 is no jitter */
const arbiter = (opts = {}) =>
  new SpeechArbiter({ random: () => 0.5, ...opts });

const line = (key, priority, cls = "danger", ttlMs = 120000) => ({
  key,
  cls,
  priority,
  text: key,
  ttlMs,
});

/** Every line said stepping each 100 ms from `from` to `to` */
function run(a, from, to) {
  const said = [];
  for (let t = from; t <= to; t += 100) {
    const l = a.step(t);
    if (l !== null) said.push([t, l.text]);
  }
  return said;
}

Deno.test("npc speech: a surge says the highest first and keeps to the budget", () => {
  const a = arbiter();
  for (let i = 0; i < 10; i++) a.offer(line(`l${i}`, i), 0);
  const said = run(a, 0, 59900);
  assertEqual(said.map((s) => s[1]).join(" "), "l9 l8 l7 l6");
  assertEqual(said[1][0], 6000, "one unasked line in 6 s");
  assertEqual(run(a, 60000, 60100).length, 1, "the minute frees one");
});

Deno.test("npc speech: status lines leave room for a danger call", () => {
  const a = arbiter();
  for (let i = 0; i < 10; i++) a.offer(line(`s${i}`, i, "status"), 0);
  assertEqual(run(a, 0, 40000).length, 3);
  a.offer(line("behind", 1), 40000);
  assertEqual(a.step(40000)?.text, "behind");
});

Deno.test("npc speech: a danger call does not wait on a status line", () => {
  const a = arbiter();
  a.offer(line("secret", 5, "status"), 0);
  assertEqual(a.step(0)?.text, "secret");
  a.offer(line("behind", 90), 100);
  assertEqual(a.step(100)?.text, "behind");
  a.offer(line("low", 80), 200);
  assertEqual(run(a, 200, 5900).length, 0, "but on a danger call");
  assertEqual(run(a, 6000, 6200).length, 1);
});

Deno.test("npc speech: a line past its time is dropped, a newer one replaces", () => {
  const a = arbiter();
  a.offer(line("a", 5), 0);
  assertEqual(a.step(0)?.text, "a");
  a.offer(line("b", 5, "danger", 1000), 100);
  assertEqual(run(a, 100, 8000).length, 0, "expired in the gap");
  a.offer({ ...line("c", 5), text: "old" }, 9000);
  a.offer({ ...line("c", 5), text: "new" }, 9000);
  assertEqual(a.step(9000)?.text, "new");
});

Deno.test("npc speech: a danger call does not wait on an answer just given", () => {
  const a = arbiter();
  a.replied(0);
  a.offer(line("clear", 5, "status"), 100);
  assertEqual(a.step(100), null);
  a.offer(line("behind", 90), 200);
  assertEqual(a.step(200)?.text, "behind");
});

Deno.test("npc speech: quiet and npc_chatter 0 leave only danger calls", () => {
  for (const how of ["mute", "chatter"]) {
    const a = arbiter();
    a.offer(line("waiting", 5, "status"), 0);
    if (how === "mute") a.mute(0);
    else a.chatter = 0;
    assert(!a.offer(line("secret", 50, "status"), 0), how);
    assert(a.offer(line("behind", 10), 0), how);
    assertEqual(run(a, 0, 20000).map((s) => s[1]).join(), "behind", how);
    assertEqual(a.replyGate(21000), "ok", "an answer is not muted");
  }
  const a = arbiter();
  a.mute(0);
  assert(!a.allows("status", 299999), "five minutes");
  assert(a.allows("status", 300000), "five minutes");
  a.mute(0);
  a.unmute();
  assert(a.allows("status", 1), "talk to me");
});

Deno.test("npc speech: answers share the minute's cap", () => {
  const a = arbiter();
  for (let i = 0; i < 8; i++) a.replied(i * 3000);
  assertEqual(a.replyGate(30000), "capped");
  assertEqual(a.capFreeAt(), 60000);
  a.offer(line("a", 1), 30000);
  assertEqual(a.step(30000), null);
  assertEqual(a.replyGate(60000), "ok");
});

Deno.test("npc speech: cooldowns vary by a fifth", () => {
  const short = arbiter({ random: () => 0 });
  short.cool("k", 10000, 0);
  assert(short.coolingDown("k", 7999) && !short.coolingDown("k", 8000));
  const long = arbiter({ random: () => 0.999999 });
  long.cool("k", 10000, 0);
  assert(long.coolingDown("k", 11999) && !long.coolingDown("k", 12001));
});

Deno.test("npc speech: quiet and talk are heard as asked", () => {
  for (
    const text of [
      "shut up",
      "Grix, quiet.",
      "quiet please",
      "be quiet for a bit",
      "grix stop talking",
      "hush",
    ]
  ) assert(quietAsked(text), text);
  for (
    const text of [
      "it is quiet down here",
      "why did you shut up",
      "don't be quiet",
      "follow me",
    ]
  ) assert(!quietAsked(text), text);
  assert(talkAsked("ok talk to me again"));
  assert(!talkAsked("don't talk to me"));
});

Deno.test("npc speech: three forms or more, never one twice running", () => {
  for (const [kind, forms] of Object.entries(LINES)) {
    assert(forms.length >= 3, kind);
    for (const f of forms) assert(f.split(" ").length <= 12, f);
  }
  const p = new Phrases(() => 0);
  const a = p.say("hurt", { who: "Kim, " });
  const b = p.say("hurt", { who: "" });
  assert(a !== b, "the same form twice");
  assertEqual(a, "Kim, you're hurt. Find health.");
  assert(/^[A-Z]/.test(b), b);
});

Deno.test("npc speech: a call that cuts in does not wait on the last danger line", () => {
  const arbiter = new SpeechArbiter({ random: () => 0.5 });
  const offer = (key, cutsIn) =>
    arbiter.offer(
      { key, cls: "danger", priority: 90, text: key, ttlMs: 1000, cutsIn },
      0,
    );
  offer("monster", false);
  assertEqual(arbiter.step(0).key, "monster");
  offer("hurt", false);
  assertEqual(arbiter.step(100), null);
  offer("behind", true);
  assertEqual(arbiter.step(100).key, "behind");
});

Deno.test("npc speech: ordinary talk that cuts in still lets a warning go first", () => {
  const arbiter = new SpeechArbiter({ random: () => 0.5 });
  const offer = (key, cls, cutsIn) =>
    arbiter.offer(
      { key, cls, priority: 50, text: key, ttlMs: 9000, cutsIn },
      0,
    );
  offer("monster", "danger", false);
  assertEqual(arbiter.step(0).key, "monster");
  offer("hurt", "danger", false);
  offer("intent", "status", true);
  assertEqual(arbiter.step(100), null);
  assertEqual(arbiter.step(8000).key, "hurt");
  assertEqual(arbiter.step(8001).key, "intent");
});

Deno.test("npc speech: what he says he is about spends no warning's budget", () => {
  const arbiter = new SpeechArbiter({ random: () => 0.5 });
  const say = (key, cls, now) => {
    arbiter.offer({
      key,
      cls,
      priority: 50,
      text: key,
      ttlMs: 1000,
      announces: cls === "status",
    }, now);
    return arbiter.step(now)?.key ?? null;
  };
  // three announcements, the status share, in one minute
  for (let i = 0; i < 3; i++) assertEqual(say("go", "status", i * 8000), "go");
  assertEqual(say("go", "status", 24000), null);
  // and the four warnings are all still there
  for (let i = 0; i < 4; i++) {
    assertEqual(say("hurt", "danger", 30000 + i * 7000), "hurt");
  }
});
