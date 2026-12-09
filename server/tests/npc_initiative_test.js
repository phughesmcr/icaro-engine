import { assert, assertEqual, assertJson } from "../../tests/support/assert.js";
import { Initiative } from "../npc_initiative.ts";
import { SpeechArbiter } from "../npc_speech.ts";

const player = (over = {}) => ({
  token: "player:0",
  name: "Kim",
  alive: true,
  health: 100,
  armor: 0,
  shells: 50,
  nails: 0,
  rockets: 0,
  cells: 0,
  weapon: 1,
  items: 1,
  origin: [0, 0, 0],
  yaw: 0,
  ...over,
});

const facts = (over = {}) => ({
  players: [player()],
  npc: { origin: [64, 0, 0], alive: true },
  monsters: [],
  secrets: 0,
  kills: 0,
  total: 10,
  exitSeen: false,
  ...over,
});

const thing = (kind, key, at, item) => ({
  key,
  kind,
  index: Number(key),
  at,
  origin: at,
  item,
});

/** A body that sees what it is given and writes nothing but a list */
function rig(things = [], propose = null) {
  const body = {
    things,
    mode: "follow",
    carrying: null,
    health: 150,
    coverAt: null,
    result: 0,
    ran: [],
    released: 0,
    look() {
      return {
        him: {
          alive: true,
          health: this.health,
          mode: this.mode,
          weapon: 1,
          carrying: this.carrying,
        },
        things: this.things,
      };
    },
    run(errand) {
      this.ran.push(errand);
      return true;
    },
    release() {
      this.released++;
    },
    done() {
      const r = this.result;
      this.result = 0;
      return r;
    },
    cover() {
      return this.coverAt;
    },
    flank: () => null,
    reset() {},
  };
  const clock = { now: 0 };
  const arbiter = new SpeechArbiter({ random: () => 0.5 });
  const said = [];
  const him = new Initiative(body, arbiter, {
    now: () => clock.now,
    say: (text) => said.push(text),
    propose,
  });
  return {
    body,
    him,
    arbiter,
    said,
    clock,
    step(f = facts(), ms = 250) {
      clock.now += ms;
      him.step(f, clock.now);
      const line = arbiter.step(clock.now);
      if (line !== null) said.push(line.text);
    },
  };
}

const hurt = () => facts({ players: [player({ health: 30 })] });
const pack = () => thing("item", "5", [300, 0, 0], "health");
const door = () => thing("door", "7", [0, 300, 0]);

Deno.test("npc initiative: with nothing to do he is with them", () => {
  const r = rig();
  r.step();
  assertEqual(r.him.intention.kind, "follow");
  assert(r.him.intention.reason.length > 0);
  assertEqual(r.body.ran.length, 0);
});

Deno.test("npc initiative: fetches health for a hurt player, then hands it over", () => {
  const r = rig([pack(), door()]);
  r.step(hurt());
  assertEqual(r.him.intention.kind, "health");
  assertEqual(r.body.ran[0].kind, "go");
  r.body.result = 1;
  r.body.carrying = "health";
  r.step(hurt());
  assertEqual(r.body.ran[1].kind, "give");
  assertEqual(r.body.ran[1].player, "player:0");
});

Deno.test("npc initiative: a door once looked behind is not offered again", () => {
  const r = rig([door()]);
  r.step();
  assertEqual(r.him.intention.id, "door:7");
  r.body.result = 1;
  r.step();
  r.step(facts(), 3000);
  r.step(facts(), 5000);
  assertEqual(r.him.intention.kind, "follow");
  assertEqual(r.body.ran.length, 1);
});

Deno.test("npc initiative: a player's order comes first, and he goes back after", () => {
  const r = rig([door()]);
  r.step();
  r.him.command("hold");
  r.step(facts(), 3000);
  assertEqual(r.him.intention.doing, "holding here");
  assertEqual(r.body.ran.length, 1);
  r.him.command("follow");
  r.step(facts(), 120000);
  assertEqual(r.him.intention.kind, "door");
});

Deno.test("npc initiative: badly hit in a fight, he takes cover at once", () => {
  const r = rig();
  r.step();
  r.body.health = 40;
  r.body.coverAt = [100, 100, 0];
  r.step(facts({
    monsters: [{
      id: 20,
      cls: "monster_army",
      origin: [400, 0, 0],
      awake: true,
      seenBy: 1,
      seen: true,
    }],
  }));
  assertEqual(r.him.intention.kind, "cover");
  assertJson(r.body.ran[0].at, [100, 100, 0]);
});

Deno.test("npc initiative: left behind, he does not set out on anything of his own", () => {
  const r = rig([door()]);
  r.step(facts({ npc: { origin: [2000, 0, 0], alive: true } }));
  r.step(facts({ npc: { origin: [2000, 0, 0], alive: true } }), 3000);
  assertEqual(r.body.ran.length, 0);
  assertEqual(r.body.released, 0);
});

Deno.test("npc initiative: says what he is doing when asked", () => {
  const r = rig([door()]);
  r.step();
  // outside the gap after his own line
  r.step(facts(), 3000);
  assert(r.him.chat("grix what are you doing?", true));
  assert(r.said.some((line) => line.includes("door")), r.said.join(" | "));
});

Deno.test("npc initiative: a chosen offer is checked, and silence falls back", async () => {
  const choose = () => Promise.resolve({ id: "scout:nowhere", say: "Hm." });
  const r = rig([door(), pack()], () => choose());
  r.step(hurt());
  await Promise.resolve();
  r.step(hurt());
  assertEqual(r.him.intention.kind, "health");

  const slow = rig(
    [door(), thing("item", "5", [300, 0, 0], "shells")],
    () => new Promise(() => {}),
  );
  slow.step();
  assertEqual(slow.body.ran.length, 0);
  slow.step(facts(), 3500);
  assertEqual(slow.him.intention.kind, "door");
});

const ogre = (over = {}) => ({
  id: 20,
  cls: "monster_ogre",
  origin: [400, 0, 0],
  awake: true,
  seenBy: 1,
  seen: true,
  ...over,
});

Deno.test("npc initiative: a plan a player turns down is not offered again", () => {
  const r = rig([door()]);
  r.step();
  assertEqual(r.him.intention.id, "door:7");
  assert(!r.him.chat("no, leave it", false));
  assertEqual(r.him.intention.kind, "follow");
  r.step(facts(), 20000);
  assertEqual(r.body.ran.length, 1);
  assert(
    !r.him.offers(
      { facts: facts(), him: r.body.look().him, things: r.body.things },
      r.clock.now,
    ).some((o) => o.id === "door:7"),
  );
});

Deno.test("npc initiative: with no cover and badly hurt he falls back", () => {
  const r = rig();
  r.step();
  r.body.health = 30;
  r.step(facts({
    npc: { origin: [400, 400, 0], alive: true },
    monsters: [ogre()],
  }));
  assertEqual(r.him.intention.kind, "retreat");
});

Deno.test("npc initiative: stays on a player near death", () => {
  const r = rig();
  r.step();
  r.step(facts({ players: [player({ health: 20 })], monsters: [ogre()] }));
  assertEqual(r.him.intention.kind, "guard");
  assertEqual(r.body.ran[0].kind, "follow");
});

Deno.test("npc initiative: goes round the side of a ranged monster, then at it", () => {
  const r = rig();
  r.body.flank = () => [300, 200, 0];
  r.step();
  r.step(facts({ monsters: [ogre()] }));
  assertEqual(r.him.intention.kind, "flank");
  r.body.result = 1;
  r.step(facts({ monsters: [ogre()] }));
  assertEqual(r.body.ran[1].kind, "attack");
  assertEqual(r.body.ran[1].target, 20);
});

Deno.test("npc initiative: shoots what the player is aiming at", () => {
  const r = rig();
  r.step();
  r.body.health = 80;
  r.step(facts({ monsters: [ogre()] }));
  assertEqual(r.him.intention.kind, "focus");
  assertEqual(r.body.ran[0].target, 20);
});

Deno.test("npc initiative: they walk off, so he drops what he was at", () => {
  const r = rig([door()]);
  r.step();
  assertEqual(r.him.intention.id, "door:7");
  const gone = facts({ players: [player({ origin: [-600, 0, 0] })] });
  r.step(gone);
  assertEqual(r.him.intention.kind, "follow");
});

Deno.test("npc initiative: a player on the move is still fetched for", () => {
  const r = rig([pack()]);
  r.step();
  const walking = (x) =>
    facts({
      players: [player({ health: 60, origin: [x, 0, 0] })],
      npc: { origin: [600, 0, 0], alive: true },
    });
  r.step(walking(0), 3000);
  assertEqual(r.him.intention.kind, "health");
  r.step(walking(-150));
  assertEqual(r.him.intention.kind, "health");
});

const warn = (arbiter, key, priority, now) =>
  arbiter.offer(
    { key, cls: "danger", priority, text: key, ttlMs: 2000 },
    now,
  );

Deno.test("npc initiative: a warning goes before what he sets about", () => {
  const r = rig([pack()]);
  r.step();
  warn(r.arbiter, "health:player:0", 80, r.clock.now);
  r.step(hurt());
  assertEqual(r.him.intention.kind, "health");
  assertJson(r.said, ["health:player:0"]);
  // then, at once, what he is doing about it
  r.step(hurt(), 50);
  assertEqual(r.said.length, 2);
});

Deno.test("npc initiative: what he sets about is not danger talk", () => {
  const r = rig([pack()]);
  r.arbiter.mute(r.clock.now);
  r.step();
  r.step(hurt(), 3000);
  assertEqual(r.him.intention.kind, "health");
  assertEqual(r.arbiter.step(r.clock.now), null);
});

Deno.test("npc initiative: a player newly hurt does not wait for the model", () => {
  const r = rig([door(), pack()], () => new Promise(() => {}));
  r.step();
  assertEqual(r.body.ran.length, 0);
  r.step(hurt());
  assertEqual(r.him.intention.kind, "health");
});
