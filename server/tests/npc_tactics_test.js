// server/npc_tactics.ts: the detectors against a fake world. No game data.

import { assert, assertEqual } from "../../tests/support/assert.js";
import { SpeechArbiter } from "../npc_speech.ts";
import {
  BARK_HURT,
  BARK_KILL,
  bearing,
  direction,
  NpcTactics,
} from "../npc_tactics.ts";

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

const monster = (over = {}) => ({
  id: 10,
  cls: "monster_ogre",
  origin: [400, 0, 0],
  awake: false,
  seenBy: 1,
  seen: false,
  ...over,
});

function setup() {
  const facts = {
    players: [player()],
    npc: { origin: [0, 0, 0], alive: true },
    monsters: [],
    secrets: 0,
    kills: 0,
    total: 10,
    exitSeen: false,
  };
  const ctx = {
    now: 0,
    level: "m#1",
    bark: 0,
    claims: 0,
    said: [],
    facts,
    you: facts.players[0],
  };
  const world = {
    level: () => ctx.level,
    claim: () => ctx.claims++,
    facts: () => ctx.facts,
    takeBark: () => {
      const b = ctx.bark;
      ctx.bark = 0;
      return b;
    },
    name: () => "Grix",
  };
  ctx.arbiter = new SpeechArbiter({ random: () => 0 });
  ctx.tactics = new NpcTactics(world, ctx.arbiter, {
    now: () => ctx.now,
    say: (_name, text) => ctx.said.push(text),
  });
  /** Run for `ms`, returning what was said in it */
  ctx.run = (ms) => {
    const from = ctx.said.length;
    for (const end = ctx.now + ms; ctx.now < end; ctx.now += 100) {
      ctx.tactics.step();
    }
    return ctx.said.slice(from);
  };
  ctx.run(500);
  return ctx;
}

Deno.test("npc tactics: a new class of monster is called once a map, with its side", () => {
  const c = setup();
  c.facts.monsters = [monster({ origin: [0, 400, 0] })];
  const said = c.run(1000);
  assertEqual(said.length, 1);
  assert(/ogre/i.test(said[0]) && /left/.test(said[0]), said[0]);
  assertEqual(c.run(30000).length, 0, "not again");
  c.facts.monsters = [monster({ id: 11, cls: "monster_dog" })];
  assert(/dog/i.test(c.run(1000)[0]), "another class");
  c.facts.monsters = [];
  c.level = "m#2";
  c.run(500);
  c.facts.monsters = [monster()];
  assertEqual(c.run(7000).length, 1, "a new map forgets");
});

Deno.test("npc tactics: a monster nobody sees is not called", () => {
  const c = setup();
  c.facts.monsters = [monster({ seenBy: 0 })];
  assertEqual(c.run(5000).length, 0);
});

Deno.test("npc tactics: an awake monster behind a player, once while it stays", () => {
  const c = setup();
  const dog = monster({ cls: "monster_dog", origin: [-200, 0, 0] });
  c.facts.monsters = [dog];
  assert(/dog/i.test(c.run(500)[0]), "the class first: it is not awake");
  c.run(10000);
  dog.awake = true;
  assert(/behind|back|six/i.test(c.run(500)[0]), "now behind");
  assertEqual(c.run(20000).length, 0, "once");
  dog.origin = [200, 0, 0];
  c.run(500);
  dog.origin = [-200, 0, 0];
  assertEqual(c.run(500).length, 1, "left the rear and came back");
});

Deno.test("npc tactics: health warns once a crossing and again after recovery", () => {
  const c = setup();
  c.you.health = 20;
  assertEqual(c.run(500).length, 1);
  assertEqual(c.run(30000).length, 0, "once");
  c.you.health = 50;
  c.run(500);
  c.you.health = 20;
  assertEqual(c.run(1000).length, 0, "not well since");
  c.you.health = 10;
  assert(/nearly|one more|dying/.test(c.run(1000)[0]), "worse is said");
  c.you.health = 100;
  c.run(12000);
  c.you.health = 20;
  assertEqual(c.run(500).length, 1, "a new drop");
});

Deno.test("npc tactics: low ammo for the weapon held, until a pickup", () => {
  const c = setup();
  c.you.shells = 5;
  assert(/shells/.test(c.run(500)[0]));
  assertEqual(c.run(120000).length, 0, "once");
  c.you.shells = 40;
  c.run(500);
  c.you.shells = 3;
  assertEqual(c.run(500).length, 1, "after a pickup");
  c.you.nails = 0;
  c.you.weapon = 4096;
  assertEqual(c.run(10000).length, 0, "an axe has no ammo");
});

Deno.test("npc tactics: clear after two kills and three quiet seconds", () => {
  const c = setup();
  const dog = monster({ cls: "monster_dog", awake: true });
  c.facts.monsters = [dog];
  c.run(10000);
  c.facts.kills = 1;
  c.run(500);
  c.facts.monsters = [];
  assertEqual(c.run(10000).length, 0, "one kill is not a fight");
  c.facts.monsters = [dog];
  c.run(500);
  c.facts.kills = 3;
  c.facts.monsters = [];
  assertEqual(c.run(2900).length, 0, "not yet");
  assert(/clear|all of them/i.test(c.run(1000)[0]));
  assertEqual(c.run(30000).length, 0, "once a fight");
});

Deno.test("npc tactics: a secret, each key once, the exit once", () => {
  const c = setup();
  c.facts.secrets = 1;
  assert(/secret|hidden/i.test(c.run(500)[0]));
  c.run(8000);
  c.you.items |= 131072;
  assert(/silver key/i.test(c.run(500)[0]));
  c.run(8000);
  c.you.items &= ~131072;
  c.run(500);
  c.you.items |= 131072;
  assertEqual(c.run(8000).length, 0, "the key once");
  c.facts.exitSeen = true;
  c.facts.total = 3;
  assert(/3/.test(c.run(500)[0]), "what is left");
  assertEqual(c.run(30000).filter((t) => /exit|way/i.test(t)).length, 0);
});

Deno.test("npc tactics: QuakeC's barks, one kill in three", () => {
  const c = setup();
  c.bark = BARK_HURT;
  assertEqual(c.run(500).length, 1);
  c.run(10000);
  let kills = 0;
  for (let i = 0; i < 6; i++) {
    c.bark = BARK_KILL;
    kills += c.run(10000).length;
  }
  assertEqual(kills, 2);
});

Deno.test("npc tactics: quiet leaves the danger calls; talk to me lifts it", () => {
  const c = setup();
  c.tactics.chat("Grix, shut up");
  c.facts.secrets = 1;
  c.you.health = 20;
  const said = c.run(10000);
  assertEqual(said.length, 1);
  assert(/hurt|low|bleeding/.test(said[0]), said[0]);
  c.tactics.chat("ok talk to me");
  c.facts.secrets = 2;
  assertEqual(c.run(1000).length, 1);
});

Deno.test("npc tactics: nothing while every player is down", () => {
  const c = setup();
  c.you.alive = false;
  c.you.health = 0;
  c.facts.monsters = [monster()];
  assertEqual(c.run(5000).length, 0);
});

Deno.test("npc tactics: bearing and direction", () => {
  const p = player({ yaw: 90 });
  assertEqual(direction(bearing(p, [0, 100, 0])), "ahead");
  assertEqual(direction(bearing(p, [-100, 0, 0])), "on your left");
  assertEqual(direction(bearing(p, [100, 0, 0])), "on your right");
  assertEqual(direction(bearing(p, [0, -100, 0])), "behind you");
});

Deno.test("npc tactics: a busy minute holds status lines back, not for good", () => {
  const c = setup();
  const fight = (classes) => {
    for (const cls of classes) {
      c.facts.monsters = [monster({ id: c.now, cls, awake: true })];
      c.run(7000);
    }
    c.facts.monsters = [];
  };
  fight(["monster_ogre", "monster_dog"]);
  c.facts.kills = 2;
  c.you.items |= 131072;
  const said = c.run(20000).join(" ");
  assert(/silver key/i.test(said), said);
  assert(/clear|all of them/i.test(said), said);
  // four danger calls fill the minute: the key's line waits for it to free
  c.run(60000);
  fight(["monster_zombie", "monster_knight", "monster_wizard", "monster_fish"]);
  c.you.items |= 262144;
  assertEqual(c.run(1000).length, 0);
  assert(/gold key/i.test(c.run(40000).join(" ")), "said late");
});

Deno.test("npc tactics: his barks stay claimed, players alive or not", () => {
  const c = setup();
  c.you.alive = false;
  const before = c.claims;
  c.run(3000);
  assertEqual(c.claims - before, 30, "ten times a second");
});

Deno.test("npc tactics: a warning is out before he chooses what to do", () => {
  const c = setup();
  const heard = [];
  c.tactics.intentions = {
    step: () => heard.push(c.said.length),
    command() {},
    reset() {},
    stop() {},
    chat: () => false,
  };
  c.you.health = 20;
  c.run(500);
  assertEqual(heard[0], 1);
});
