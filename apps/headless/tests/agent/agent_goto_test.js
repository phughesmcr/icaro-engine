// apps/headless/agent/macros.ts goto over the headless host (through
// apps/headless/agent_mcp.ts):
// the walk graph built at map load, and goto's outcomes on LibreQuake's
// lq_e1m1 (a secret door) and lq_e1m2 (grunts).
// A seeded start makes each run the same game.

import { assert, assertEqual } from "../../../../tests/support/assert.ts";
import {
  local_open,
  mcp_session,
} from "../../../../tests/support/agent_mcp_client.ts";
import {
  agentEntities,
  agentGoto,
  agentNavGraph,
  agentStep,
  agentUse,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
} from "../../agent/api.ts";
import { NAV_NODE_EXIT } from "../../agent/walk_graph.ts";
import { cvarFindVar } from "../../../../src/console/cvar.ts";
import {
  agentGotoCourse,
  agentSteer,
  agentSteerFailed,
  agentSteerJudge,
  agentSteerLearn,
  agentSteerReset,
  agentSteerYaw,
} from "../../agent/macros.ts";
import { agentEdict } from "../../agent/server_link.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";

// One host per process, kept across tests (local_open, in
// tests/support/agent_mcp_client.ts)
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

// One connection, opened on first use
let session = null;
async function raw(name, args) {
  if (session === null) {
    session = await mcp_session({ open: local_open });
  }
  return await session.raw(name, args);
}

async function call(name, args = {}) {
  const r = await raw(name, args);
  assert(r.isError !== true, name + " failed: " + r.content[0].text);
  return r.content[0].text;
}

const first = (text) => text.split("\n")[0];
// lq_e1m1's item_armor1 (#190), in a closet behind secret door #191, which
// opens when it is shot. The walk from the start gets there in about 650 tics.
const ARMOR = [608, 1632, 64];
const DOOR = 191;
const ARMOR_ID = 190;

// lq_e1m1 starts the player in a train, behind secret doors that open from the
// far side, so only its closet is reachable. The tests that need grunts use
// lq_e1m2, which starts in the open with three of them in the first hall.
const GRUNT_MAP = "lq_e1m2";
const HEALTH = [-480, -96, -192]; // lq_e1m2's item_health, past the grunts
// Another item_health, farther on: a grunt and the ogre hurt the player on
// the way (seed 1, no god, whether or not it is the process's first game)
const FAR_HEALTH = [344, 312, 272];

async function start(seed, cheats, map = GD_MAPS.level) {
  await call("start", { map, skill: 1, seed });
  if (cheats) {
    await call("cmd", { text: "god" });
    await call("cmd", { text: "notarget" });
  }
}

Deno.test({
  name: "agent goto: a walk graph is built at map load, and again on a new map",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, false);
    const g = agentNavGraph();
    assert(
      g !== null && g.nodeFlags.length > 1000,
      GD_MAPS.level + " graph: " + (g === null ? null : g.nodeFlags.length),
    );
    assert(
      g.nodeFlags.some((f) => (f & NAV_NODE_EXIT) !== 0),
      "the exit is in the graph",
    );

    await call("start", { map: GD_MAPS.next, skill: 1, seed: 1 });
    const g2 = agentNavGraph();
    assert(
      g2 !== null && g2 !== g && g2.nodeFlags.length !== g.nodeFlags.length,
      GD_MAPS.next + " has its own graph",
    );
  },
});

Deno.test({
  name: "agent: a json step gives the player as fields and how far they moved",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true, GRUNT_MAP);
    const still = await agentStep({}, 1, { ents: 0, format: "json" });
    assert(still.state === "game", "state: " + still.state);
    assert(still.level.map === GRUNT_MAP, "level: " + still.level.map);
    assert(still.player.hp === 100 && still.player.dead === false, "hp");
    assert(still.moved < 1, "standing still moved " + still.moved);

    const walked = await agentStep({ buttons: "forward" }, 36, {
      ents: 3,
      format: "json",
    });
    const across = Math.hypot(
      walked.player.x - still.player.x,
      walked.player.y - still.player.y,
    );
    assert(walked.moved > 50, "walking moved " + walked.moved);
    assert(
      Math.abs(walked.moved - across) < 0.01,
      "moved " + walked.moved + " is the distance between positions " + across,
    );

    // still holding forward: the client's velocity is the walk's
    const held = await agentStep({ buttons: "forward", hold: true }, 12, {
      ents: 0,
      format: "json",
    });
    const speed = Math.hypot(held.player.vx, held.player.vy);
    assert(speed > 100, "velocity while walking: " + speed);
    assert(held.player.held.join() === "forward", "held: " + held.player.held);

    // a step that names no buttons keeps walking; buttons "" stops
    const kept = await agentStep({ yaw: 5 }, 12, { ents: 0, format: "json" });
    assert(kept.moved > 20, "still walking after the hold: " + kept.moved);
    const stopped = await agentStep({ buttons: "" }, 36, {
      ents: 0,
      format: "json",
    });
    assert(stopped.player.held.length === 0, "released");
    const after = await agentStep({}, 12, { ents: 0, format: "json" });
    assert(after.moved < 1, "standing after the release: " + after.moved);
  },
});

Deno.test({
  name: "agent: an impulse the game hasn't acted on yet is an event",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true, GRUNT_MAP);
    // a shot: the weapon can't change until attack_finished (W_WeaponFrame)
    await agentStep({ buttons: "attack" }, 2, { ents: 0 });
    const queued = await agentStep({ impulse: 1, buttons: "" }, 1, {
      ents: 0,
      format: "json",
    });
    assert(
      queued.events.some((e) => e.startsWith("impulse 1: still queued")),
      "events: " + queued.events.join(" | "),
    );
    assert(queued.player.impulse === 1, "impulse " + queued.player.impulse);
    const later = await agentStep({}, 72, { ents: 0, format: "json" });
    assert(later.player.weapon === "axe", "weapon " + later.player.weapon);
    assert(later.player.impulse === 0, "acted on");
    const hidden = await agentStep({}, 1, {
      ents: 0,
      format: "json",
      truth: false,
    });
    assert(hidden.player.impulse === null, "no impulse without truth");
  },
});

Deno.test({
  name: "agent: an impulse in the first step after a map is not dropped",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, false, GRUNT_MAP);
    // clSendMove drops a level's first two moves; the impulse waits them out
    const first = await agentStep({ impulse: 1 }, 18, {
      ents: 0,
      format: "json",
    });
    assert(first.player.weapon === "axe", "weapon " + first.player.weapon);

    // no tic for it to go out in: said, and sent with the next step
    const none = await agentStep({ impulse: 2 }, 0, {
      ents: 0,
      format: "json",
    });
    assert(
      none.events.some((e) => e.startsWith("impulse 2: not sent yet")),
      "events: " + none.events.join(" | "),
    );
    const next = await agentStep({}, 2, { ents: 0, format: "json" });
    assert(next.player.weapon === "shotgun", "weapon " + next.player.weapon);
  },
});

Deno.test({
  name:
    "agent goto: a closed secret door is blocked and says to shoot it; after it, goto arrives",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true);
    const blocked = first(
      await call("goto", { pos: ARMOR, ents: 0, stop_on_enemy: false }),
    );
    assert(
      new RegExp(
        "^goto 608,1632,64: blocked by #" + DOOR +
          " secret_door .*\\(shoot it\\)",
      ).test(blocked),
      blocked,
    );
    // It avoids the door now, until the door moves
    const { avoid } = agentNavGraph();
    assert(avoid !== null && avoid.ents.length === 1, "the door is avoided");

    // Shoot it: the door slides aside
    const shot = first(
      await call("attack", { id: DOOR, ents: 0, max_tics: 30 }),
    );
    assert(shot.startsWith("attack #" + DOOR + ": "), shot);
    const armor = await call("goto", {
      pos: ARMOR,
      ents: 0,
      stop_on_enemy: false,
    });
    assert(/^goto 608,1632,64: arrived/.test(first(armor)), first(armor));
    assert(
      / armor=100\(green\) /.test(armor),
      "picked up the armor: " + armor.split("\n")[1],
    );
    // The next goto sees the door has moved, and stops avoiding it
    assert(
      /: arrived \(0 tics\)/.test(
        first(
          await call("goto", { pos: ARMOR, ents: 0, stop_on_enemy: false }),
        ),
      ),
      "already there",
    );
    assert(
      agentNavGraph().avoid === null,
      "the door moved: nothing is avoided",
    );
  },
});

Deno.test({
  name: "agent goto: an item by id arrives when it is picked up",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true);
    await call("goto", { pos: ARMOR, ents: 0, stop_on_enemy: false }); // stopped at the door
    await call("attack", { id: DOOR, ents: 0, max_tics: 30 }); // shoot it open
    const t = await call("goto", {
      id: ARMOR_ID,
      ents: 0,
      stop_on_enemy: false,
    });
    assert(
      new RegExp(
        "^goto #" + ARMOR_ID + ": arrived \\(#" + ARMOR_ID + " is gone",
      )
        .test(first(t)),
      first(t),
    );
    assert(
      / armor=100\(green\) /.test(t),
      "picked up the armor: " + t.split("\n")[1],
    );
  },
});

Deno.test({
  name: "agent goto: timeout, no path, damage",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, false, GRUNT_MAP);
    const slow = first(
      await call("goto", { pos: FAR_HEALTH, max_tics: 10, ents: 0 }),
    );
    assert(/^goto 344,312,272: timeout \(10 tics\)/.test(slow), slow);
    // Seed 1, no god: something shoots on the way
    const hurt = first(
      await call("goto", { pos: FAR_HEALTH, ents: 0, stop_on_enemy: false }),
    );
    assert(/: took damage \(-[0-9]+ hp\), stopped/.test(hurt), hurt);
    const on = first(
      await call("goto", {
        pos: FAR_HEALTH,
        ents: 0,
        max_tics: 144,
        stop_on_damage: false,
        stop_on_enemy: false,
      }),
    );
    assert(
      /: took damage/.test(on) === false,
      "stop_on_damage: false still stopped: " + on,
    );

    // Last: the seeded fight above is the same only while no tics pass first
    const nowhere = first(
      await call("goto", { pos: [99999, 99999, 0], ents: 0 }),
    );
    assert(/: no path/.test(nowhere), nowhere);
  },
});

Deno.test({
  name: "agent goto: a monster coming into sight stops it, once per level",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true, GRUNT_MAP);
    const NEW =
      /^goto -480,-96,-192: new enemy #(\d+) grunt \d+u .*hp\d+, stopped/;
    // truth names its hp (off unless asked for)
    const met = first(
      await call("goto", { pos: HEALTH, ents: 0, truth: true }),
    );
    const m = met.match(NEW);
    assert(m !== null, met);
    const id = Number(m[1]);
    const e = agentEntities(64).find((x) => x.id === id);
    assert(e !== undefined && e.visible === true, "#" + id + " not in sight");

    // Announced: the next goto walks on past it
    const next = first(await call("goto", { pos: HEALTH, ents: 0 }));
    assert(!next.includes("new enemy #" + id + " "), next);

    // A new game forgets it
    await start(1, true, GRUNT_MAP);
    const again = first(
      await call("goto", { pos: HEALTH, ents: 0, truth: true }),
    );
    assert(again === met, again + " != " + met);

    // Opted out, the same walk doesn't stop for it
    await start(1, true, GRUNT_MAP);
    const on = first(
      await call("goto", { pos: HEALTH, ents: 0, stop_on_enemy: false }),
    );
    assert(!on.includes("new enemy"), on);

    // A monster that is the goto's own target is never news
    await start(1, true, GRUNT_MAP);
    const to = first(await call("goto", { id, ents: 0, max_tics: 400 }));
    assert(!to.includes("new enemy #" + id + " "), to);
  },
});

Deno.test({
  name: "agent goto: bad targets are errors",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, false);
    const list = await session.request("tools/list", {});
    const schema = list.result.tools.find((t) =>
      t.name === "goto"
    ).inputSchema.properties.max_tics;
    assert(
      schema.maximum === GOTO_MAX_TICS,
      "the goto schema and GOTO_MAX_TICS disagree",
    );
    assert(
      schema.description.includes("(default " + GOTO_DEFAULT_TICS + " "),
      "the goto schema and GOTO_DEFAULT_TICS disagree: " + schema.description,
    );
    for (
      const args of [{}, { id: ARMOR_ID, pos: ARMOR }, { pos: [1, 2] }, {
        id: 0,
      }, {
        id: 9999,
      }, { pos: ARMOR, max_tics: 0 }]
    ) {
      const r = await raw("goto", args);
      assert(
        r.isError === true,
        JSON.stringify(args) + ": " + r.content[0].text,
      );
    }

    let threw = false;
    try {
      await agentGoto("abc");
    } catch (e) {
      threw = e instanceof Error && /goto: target/.test(e.message);
    }

    assert(threw, 'Agent_Goto( "abc" ) throws');
    const typed = first(await agentGoto(new Float32Array([99999, 99999, 0])));
    assert(/: no path/.test(typed), "a Float32Array point: " + typed);
  },
});

// Stands the player at a point near a button or door, then lets it settle
async function stand(at) {
  // setpos leaves the player in noclip: the second command walks again
  await call("cmd", { text: "setpos " + at.join(" ") });
  await call("cmd", { text: "noclip" });
  await agentStep({}, 18, { ents: 0 });
}
const moved = (ed, from) =>
  ed.v.velocity.some((v) => v !== 0) ||
  ed.v.origin.some((v, i) => v !== from[i]);

Deno.test({
  name: "agent use: walks into a button, which fires and works its door",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true, "lq_e1m1");
    // button #146, which opens the secret doors #144 and #145
    await stand([64, 2144, 57]);
    const button = agentEdict(146), door = agentEdict(144);
    const before = button.v.origin.slice(), shut = door.v.origin.slice();
    const early = await agentUse(144, { ents: 0 });
    assert(
      first(early) ===
        "use #144 door: doesn't open by touch (opened by button #146) (0 tics)",
      first(early),
    );
    const out = await agentUse(146, { ents: 0, stop_on_enemy: false });
    assert(
      /^use #146 button: fired \(\d+ tics\)$/.test(first(out)),
      first(out),
    );
    assert(moved(agentEdict(146), before), "the button moved");
    await agentStep({}, 216, { ents: 0 });
    assert(moved(agentEdict(144), shut), "its door opens");
    const again = await agentUse(146, { ents: 0 });
    assert(first(again).includes("already"), first(again));
  },
});

Deno.test({
  name: "agent use: shoots a button that is shot, and picks one when not named",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true, "lq_e1m3");
    await stand([2720, -96, 89]); // by #19, which has health
    const ed = agentEdict(19);
    assert(ed.v.takedamage !== 0, "#19 is shot");
    const before = ed.v.origin.slice();
    const out = await agentUse(19, { ents: 0, stop_on_enemy: false });
    assert(/^use #19 button: fired /.test(first(out)), first(out));
    assert(moved(agentEdict(19), before), "the button moved");

    await start(1, true, "lq_e1m1");
    await stand([64, 2144, 57]);
    const picked = await agentUse(null, { ents: 0, stop_on_enemy: false });
    assert(/^use #\d+ (button|door): /.test(first(picked)), first(picked));

    let refused = "";
    try {
      await agentUse(1);
    } catch (e) {
      refused = e.message;
    }
    assert(refused === "use: #1 is not a button or door", refused);
  },
});

Deno.test("agent goto: a tic is judged on course, off course or neither", () => {
  // steering along +x
  assertEqual(agentGotoCourse(1, 0, 0, 3), -1, "sideways");
  assertEqual(agentGotoCourse(1, 0, -3, 0), -1, "backwards");
  assertEqual(agentGotoCourse(1, 0, 1, 3), 1, "72 degrees: a wall slide");
  assertEqual(agentGotoCourse(1, 0, 0, 1), 0, "barely moved: a wall");
  assertEqual(agentGotoCourse(1, 0, 0, 200), 0, "a teleport");
});

// A player under Quake's ground movement, steered to +x as goto steers, in a
// game that walks remap(yaw set, tic) instead. blocked(x, y, vx, vy) edits the
// velocity, as a wall or a blow would.
function walk(remap, { tics = 400, vx = 0, vy = 0, blocked = null } = {}) {
  agentSteerReset();
  const FULL = 320 / 72, KEEP = 1 - 4 / 72, ACCEL = 10 / 72 * FULL;
  const v = [vx * FULL, vy * FULL];
  let x = 0, y = 0, most = 0; // most: the largest offset it held
  for (let t = 1; t <= tics; t++) {
    const dx = 1000 - x, dy = -y, flat = Math.hypot(dx, dy);
    if (flat < 20) return { arrived: t, offset: agentSteer.offset, most };
    const yaw = agentSteerYaw(Math.atan2(dy, dx) * 180 / Math.PI);
    const rad = remap(yaw, t) * Math.PI / 180;
    const wx = Math.cos(rad), wy = Math.sin(rad);
    const [px, py] = v;
    v[0] *= KEEP;
    v[1] *= KEEP;
    const add = Math.max(0, Math.min(ACCEL, FULL - v[0] * wx - v[1] * wy));
    v[0] += add * wx;
    v[1] += add * wy;
    if (blocked !== null) blocked(x, y, v, t);
    x += v[0];
    y += v[1];
    agentSteerLearn(yaw, px, py, v[0], v[1], FULL, 4, 10);
    most = Math.max(most, Math.abs(agentSteer.offset));
    if (agentSteerJudge(dx / flat, dy / flat, v[0], v[1])) {
      return { gaveUp: t, offset: agentSteer.offset, most };
    }
  }
  return { timedOut: true, offset: agentSteer.offset, most };
}

const off = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

Deno.test("agent goto: unremapped movement is steered straight", () => {
  const r = walk((yaw) => yaw);
  assert(r.arrived < 260, JSON.stringify(r));
  assertEqual(r.offset, 0);
});

Deno.test("agent goto: a rotating remap is learned and aimed off", () => {
  for (const by of [-10, 30, 90, 180]) {
    const r = walk((yaw) => yaw + by);
    assert(r.arrived < 300, by + ": " + JSON.stringify(r));
    assert(off(r.offset, by) < 1, by + " learned as " + r.offset);
  }
  // already moving, as after an earlier goto
  const r = walk((yaw) => yaw + 90, { vx: -1 });
  assert(r.arrived < 340 && off(r.offset, 90) < 1, JSON.stringify(r));
});

Deno.test("agent goto: a camera turning while it walks is followed", () => {
  // 45 degrees a second, the whole way round in 8
  for (const rate of [-45 / 72, 45 / 72]) {
    const r = walk((yaw, t) => yaw + 100 + rate * t);
    assert(r.arrived < 300, rate + ": " + JSON.stringify(r));
  }
});

Deno.test("agent goto: a wall slide or a blow teaches no offset", () => {
  // from tic 60 to 120 a wall 45 degrees across the way takes the velocity
  // into it, leaving a slide
  const slide = walk((yaw) => yaw, {
    blocked: (_x, _y, v, t) => {
      const into = (v[0] - v[1]) * Math.SQRT1_2;
      if (t < 60 || t > 120 || into <= 0) return;
      v[0] -= into * Math.SQRT1_2;
      v[1] += into * Math.SQRT1_2;
    },
  });
  assert(slide.arrived < 400, JSON.stringify(slide));
  assertEqual(slide.most, 0, "slide");
  // a blow from the side, which friction then wears off
  const blow = walk((yaw) => yaw, {
    blocked: (_x, _y, v, t) => {
      if (t === 40) v[1] += 3;
    },
  });
  assert(blow.arrived < 300, JSON.stringify(blow));
  assertEqual(blow.most, 0, "blow");
});

Deno.test("agent goto: a remap that isn't a rotation stops the walk", () => {
  // relative to a fixed camera (the yaw is ignored), and mirrored
  const remaps = [() => 120, () => 180, (yaw) => 90 - yaw, (yaw) => 270 - yaw];
  for (const remap of remaps) {
    const r = walk(remap);
    assert(r.gaveUp < 400, remap + ": " + JSON.stringify(r));
  }
});

Deno.test("agent goto: a walk stuck under an ignored yaw says why", () => {
  // the camera looks 60 degrees off the path, and a wall stops the walk soon
  const wall = (x, _y, v) => {
    if (x + v[0] > 60) v[0] = v[1] = 0;
  };
  const r = walk(() => 60, { tics: 120, blocked: wall });
  assert(r.timedOut && agentSteerFailed(), JSON.stringify(r));
  // the same wall under a rotation is not a remap's doing
  walk((yaw) => yaw + 90, { tics: 120, blocked: wall });
  assert(agentSteerFailed() === false, JSON.stringify(agentSteer));
});

Deno.test({
  name: "agent goto: a game that walks backwards is steered anyway",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, true, GRUNT_MAP);
    const speed = cvarFindVar("cl_forwardspeed").string;
    try {
      // +forward walks backwards, as a game with its own controls might
      await call("cmd", { text: "cl_forwardspeed -200" });
      const t = await call("goto", {
        pos: [-64, -325, 24],
        ents: 0,
        stop_on_enemy: false,
      });
      assert(/^goto .*: arrived/.test(t), first(t));
    } finally {
      await call("cmd", { text: "cl_forwardspeed " + speed });
    }
  },
});

Deno.test({
  name: "agent observe: setpos leaves noclip on, and the status line says so",
  ...ENGINE_TEST,
  fn: async () => {
    await start(1, false);
    assert(!/ noclip/.test(first(await call("observe"))), "walking");
    const t = await call("cmd", { text: "setpos 0 0 0" });
    assert(t.includes("noclip ON"), t);
    assert(/ noclip/.test(first(await call("observe"))), "after setpos");
  },
});

Deno.test({
  name:
    "agent observe: seen leaves out what a closed door hides, not only a wall",
  ...ENGINE_TEST,
  fn: async () => {
    await start(7, true);
    // lq_e1m1, beside door #300: the world trace alone sees a grunt past it
    await call("cmd", { text: "setpos 780 1104 176" });
    await call("step", { tics: 1 });
    const traced = agentEntities(64, false).filter((e) => e.visible !== false);
    const seen = agentEntities(64, false, true);
    const ids = new Set(seen.map((e) => e.id));
    const behind = traced.filter((e) => !ids.has(e.id)).map((e) => e.kind);
    assert(behind.includes("grunt"), "the door hides nothing: " + behind);
    assert(
      seen.every((e) =>
        e.visible === true && traced.some((t) => t.id === e.id)
      ),
      "seen lists one out of sight: " + JSON.stringify(seen),
    );
  },
});
