// The portal game's QuakeC (content/portal/qc/portal.qc), played in a room
// built here, 1024 square and 256 high, with three walls standing out of its
// sides: where a shot opens a portal, how two become a pair whose traces and
// camera_transform go through, players with them, and when they close.

import {
  assert,
  assertEqual,
  assertExists,
  assertNear,
} from "../../../tests/support/assert.ts";
import { singleFrame, spriteOf } from "../../../tests/support/model_parts.ts";
import { required } from "../../../tests/support/required.ts";
import { serverRealm, spawnMap } from "../../../tests/support/server_realm.ts";
import {
  guestEdict,
  guestFrames,
  guestJoin,
  guestPlace,
  guestRunQc,
  guests,
} from "../../../tests/support/guests.ts";
import { comAddPack, comOpenBlobPak } from "../../../src/fs/game_files.ts";
import { cvarSetValue } from "../../../src/console/cvar.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { SOLID_NOT, SOLID_PORTAL } from "../../../src/sim/limits.ts";
import { angleVectors, type Vec3Read } from "../../../src/sim/mathlib.ts";
import { MOVE_NOMONSTERS, Trace } from "../../../src/sim/trace.ts";
import { svMoveInto } from "../../../src/sim/world.ts";
import { edFindField } from "../../../src/vm/edict.ts";
import { prExecuteProgram } from "../../../src/vm/exec.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../../src/vm/opcodes.ts";
import {
  type Edict,
  prEdictNum,
  prEdicts,
  prEdictToProg,
  prProgToEdict,
} from "../../../src/vm/edict_mem.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { prGlobalStruct, prGlobalVector } from "../../../src/vm/progs.ts";
import { sv } from "../../../src/server/state.ts";
import { Pak_Write } from "../../../tools/formats/pak.ts";
import {
  Room_Build,
  Room_Parse,
  type RoomEntity,
} from "../../base/gen/room.ts";
import { Base_ReadSources } from "../../base/gen/sources.ts";
import type { Vec3 } from "../../base/gen/vec.ts";
import { Portal_Build } from "../gen/build.ts";
import { PORTAL_SPRITE_NAME, PortalSprite_Build } from "../gen/sprite.ts";
import { modExtradata } from "../../../src/sim/model/load.ts";
import { SPR_ORIENTED } from "../../../src/sim/model/types_sprite.ts";
import { EntityState } from "../../../src/sim/entity_types.ts";
import { PacketEntities } from "../../../src/net/protocol/packet_entities.ts";
import { createPlayerMove } from "../../../src/sim/pmove/pmove_state.ts";
import { svEntScale } from "../../../src/server/entity_send.ts";
import { cl } from "../../../src/client/session.ts";
import {
  clAddPortals,
  clPortalTransform,
} from "../../../src/client/predict/portals.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PORTAL_DIR = fileURLToPath(new URL("../", import.meta.url));
const FLOOR = 24; // a standing player's origin

// walls standing 16 out of the room's sides: one at y 0, a gap of 84 between
// two at x 0
const wall = (mins: Vec3, maxs: Vec3): RoomEntity => ({
  keys: { classname: "func_wall" },
  mins,
  maxs,
});
const EXTRA: readonly RoomEntity[] = [
  wall([400, 0, 0], [624, 16, 256]),
  wall([0, 300, 0], [16, 316, 256]),
  wall([0, 400, 0], [16, 416, 256]),
];

// the game's own pak over the base, and the room
await serverRealm({ argv: ["-listen", "4"] });
comAddPack(
  required(
    await comOpenBlobPak(
      new Blob([
        Portal_Build(Base_ReadSources(PORTAL_DIR)),
      ]),
      "pak1.pak",
    ),
  ),
);
comAddPack(
  required(
    await comOpenBlobPak(
      new Blob([Pak_Write([{
        name: "maps/portal.bsp",
        data: Room_Build(
          Room_Parse("portal", {
            title: "portal",
            size: [1024, 1024, 256],
            light: [64, 176],
            start: { origin: [512, 512, FLOOR], angle: 0 },
            spawns: [[512, 800, FLOOR]],
          }),
          EXTRA,
        ),
      }])]),
      "pak2.pak",
    ),
  ),
);
cvarSetValue("deathmatch", 0);
cvarSetValue("coop", 1);

/** Starts the map again with this many players */
function load(players = 1): void {
  spawnMap("portal");
  hostTiming.hostFrametime = 0.05;
  for (let i = 0; i < players; i++) guestJoin(i);
  guestFrames(2);
}

const ofs = (name: string): number =>
  required(edFindField(name), "the progs has ." + name).ofs;
const vec = (ent: Edict, name: string): number[] =>
  Array.from(ent._floatView.subarray(ofs(name), ofs(name) + 3));
const ent = (e: Edict, name: string): Edict =>
  prProgToEdict(e._intView[ofs(name)]);

function portals(): Edict[] {
  return prEdicts().slice(0, sv.numEdicts).filter((e) =>
    e.free === false && prGetString(e.v.classname) === "portal"
  );
}

/**
 * Player i, standing at x y, looks at yaw and pitch and presses attack, or
 * with second button3; then lets go. Returns their portal of that colour, or
 * world.
 */
function fire(
  i: number,
  x: number,
  y: number,
  yaw: number,
  pitch: number,
  second = false,
): Edict {
  guestPlace(i, x, y, FLOOR);
  Object.assign(guests[i], { yaw, pitch, buttons: second ? 4 : 1 });
  guestFrames(1);
  guests[i].buttons = 0;
  guestFrames(5); // past PORTAL_DELAY
  return ent(guestEdict(i), second ? "portal_second" : "portal_first");
}

const world = (): Edict => prEdictNum(0);

function assertVec(
  actual: Vec3Read,
  expected: Vec3Read,
  msg: string,
  eps = 0.01,
): void {
  for (let k = 0; k < 3; k++) {
    assertNear(actual[k], expected[k], eps, msg + " [" + k + "]");
  }
}

/** The directions a portal turns: a velocity, or forward, then right and up */
type Directions = readonly [f: Vec3Read, r: Vec3Read, u: Vec3Read];

/** camera_transform of portal p, as the engine calls it: [origin, f, r, u] */
function transform(
  p: Edict,
  org: Vec3Read,
  ...[f, r, u]: Directions
): [org: number[], f: number[], r: number[], u: number[]] {
  const g = prGlobalStruct();
  const self = g.self;
  g.self = prEdictToProg(p);
  prGlobalVector(OFS_PARM0).set(org);
  prGlobalVector(OFS_PARM1).set([0, 0, 0]);
  g.v_forward = Float32Array.from(f);
  g.v_right = Float32Array.from(r);
  g.v_up = Float32Array.from(u);
  prExecuteProgram(p._intView[ofs("camera_transform")]);
  g.self = self;
  return [
    Array.from(prGlobalVector(OFS_RETURN)),
    Array.from(g.v_forward),
    Array.from(g.v_right),
    Array.from(g.v_up),
  ];
}

Deno.test("portal: a shot at a wall opens a portal there, upright, its hole down to the floor", () => {
  load();
  const p = fire(0, 512, 512, 0, 0);
  assert(p !== world(), "opened");
  assertEqual(portals().length, 1, "one portal");
  assertEqual(p.v.solid, SOLID_NOT, "alone, it cuts no hole");
  assertEqual(p.v.impulse, 128, "a hole 128 square");
  assertEqual(p.v.frame, 0, "the first colour");
  assertEqual(p.v.skin, guestEdict(0).v.colormap, "keyed by its player");
  assertEqual(p.v.owner, 0, "not owned by the player");
  // drawn, and so sent, as the oriented sprite whose frame is the hole
  assertEqual(prGetString(p.v.model), PORTAL_SPRITE_NAME, "its sprite");
  const sprite = spriteOf(
    modExtradata(required(sv.models[p.v.modelindex], "the sprite's model")),
  );
  assertEqual(sprite.type, SPR_ORIENTED, "an oriented sprite");
  assertEqual(sprite.numframes, 2, "a frame per colour");
  for (let i = 0; i < sprite.numframes; i++) {
    const f = singleFrame(sprite, i);
    assertEqual(f.width, p.v.impulse, "a frame as wide as the hole");
    assertEqual(f.height, p.v.impulse, "and as high");
    assertEqual(f.left, -64, "centred on the origin: across");
    assertEqual(f.up, 64, "centred on the origin: up");
  }
  assert(ent(p, "portal_player") === guestEdict(0), "the player's");
  // aimed at z 46, slid up so the hole stands on the floor
  assertVec(p.v.origin, [1024, 512, 64], "on the wall's face");
  assertVec(vec(p, "portal_fwd"), [-1, 0, 0], "facing out");
  assertVec(vec(p, "portal_up"), [0, 0, 1], "upright");
  // the engine's view of its angles (src/sim/portal.ts)
  const f = new Float32Array(3),
    r = new Float32Array(3),
    u = new Float32Array(3);
  angleVectors(p.v.angles, f, r, u);
  assertVec(f, vec(p, "portal_fwd"), "angles: forward");
  assertVec(r, vec(p, "portal_right"), "angles: right");
  assertVec(u, vec(p, "portal_up"), "angles: up");
  // its box: the hole and 8 behind it
  assertVec(p.v.absmin, [1024 - 1, 448 - 1, 0 - 1], "box min");
  assertVec(p.v.absmax, [1032 + 1, 576 + 1, 128 + 1], "box max");
});

Deno.test("portal: floor and ceiling portals face out, their up the way the player looked", () => {
  const cases: readonly [pitch: number, fwd: Vec3, z: number][] = [
    [89, [0, 0, 1], 0],
    [90, [0, 0, 1], 0],
    [-89, [0, 0, -1], 256],
    [-90, [0, 0, -1], 256],
  ];
  for (const [pitch, fwd, z] of cases) {
    load();
    const p = fire(0, 512, 512, 90, pitch);
    assert(p !== world(), "pitch " + pitch + ": opened");
    assertNear(p.v.origin[2], z, 0.001, "pitch " + pitch + ": on the surface");
    assertVec(vec(p, "portal_fwd"), fwd, "pitch " + pitch + ": facing out");
    assertVec(
      vec(p, "portal_up"),
      [0, 1, 0],
      "pitch " + pitch + ": up along the yaw",
    );
    const f = new Float32Array(3),
      r = new Float32Array(3),
      u = new Float32Array(3);
    angleVectors(p.v.angles, f, r, u);
    assertVec(f, fwd, "pitch " + pitch + ": angles: forward");
    assertVec(u, [0, 1, 0], "pitch " + pitch + ": angles: up");
    // the contract's pitch (docs/wiki/quakec.md#portals), and a yaw
    // the wire's bytes hold
    assertNear(p.v.angles[0], -90 * fwd[2], 0.01, "pitch " + pitch + ": pitch");
  }
  // looking at yaw 30, which a byte doesn't hold, the floor portal turns
  // to the nearest that does
  load();
  const p = fire(0, 512, 512, 30, 90);
  for (let k = 0; k < 3; k++) {
    const step = p.v.angles[k] * 256 / 360;
    assertNear(step, Math.round(step), 0.001, "a byte's angle [" + k + "]");
  }
  const yaw = 21 * 2 * Math.PI / 256;
  assertVec(vec(p, "portal_up"), [Math.cos(yaw), Math.sin(yaw), 0], "up");
});

Deno.test("portal: a hole near a corner slides off it, and a surface too small or not the world's takes none", () => {
  load();
  const p = fire(0, 512, 1000, 0, 0);
  assertVec(
    p.v.origin,
    [1024, 960, 64],
    "into the room's corner: slid out of it",
  );

  load();
  assert(
    fire(0, 512, 358, 180, 0) === world(),
    "between two walls 84 apart: none",
  );
  assert(fire(0, 512, 512, 270, 0) === world(), "on a func_wall: none");
  assertEqual(portals().length, 0, "nothing opened");
});

Deno.test("portal: a second colour pairs with the first, not over it, and traces go into each", () => {
  load();
  const a = fire(0, 512, 512, 0, 0);
  assert(fire(0, 512, 512, 0, 0, true) === world(), "over the first: none");
  const b = fire(0, 512, 612, 0, 0, true);
  assert(b !== world(), "beside it: opened");
  assertEqual(b.v.frame, 1, "the second colour");
  assertEqual(b.v.skin, a.v.skin, "the pair's key");
  assert(a.v.skin >= 1 && a.v.skin <= 255, "a key");
  // slid off the first: the holes touch and don't overlap
  assertNear(b.v.origin[1] - a.v.origin[1], 128, 1.01, "beside it");
  assert(b.v.origin[1] - a.v.origin[1] >= 128, "not over it");
  for (const [p, q] of [[a, b], [b, a]]) {
    assertEqual(p.v.solid, SOLID_PORTAL, "paired: a portal");
    assert(ent(p, "portal_other") === q, "its partner");
  }

  // a server trace into an open hole hits its portal
  for (const p of [a, b]) {
    const y = p.v.origin[1];
    const zero = new Float32Array(3);
    const trace = svMoveInto(
      sv.world,
      Float32Array.of(512, y, 64),
      zero,
      zero,
      Float32Array.of(1100, y, 64),
      MOVE_NOMONSTERS,
      null,
      new Trace(),
    );
    assert(trace.ent === p, "the trace hits the portal");
  }

  // moved to another wall, the first is still the second's partner
  const moved = fire(0, 512, 512, 90, 0);
  assert(moved === a, "moved, not another");
  assertEqual(portals().length, 2, "two portals");
  assertVec(a.v.origin, [512, 1024, 64], "on the other wall");
  assert(
    ent(b, "portal_other") === a && a.v.solid === SOLID_PORTAL,
    "still a pair",
  );
});

Deno.test("portal: camera_transform takes what goes into one portal out of the other", () => {
  load();
  const a = fire(0, 512, 512, 0, 0); // x 1024, facing -x
  const b = fire(0, 512, 512, 90, 0, true); // y 1024, facing -y
  // just behind a's face, moving into it, looking into it
  const [org, f, r, u] = transform(
    a,
    [1024.5, 520, 70],
    [300, 0, -50],
    [0, -1, 0],
    [0, 0, 1],
  );
  // out in front of b: 8 to a's right is 8 to b's left
  assertVec(org, [512 + 8, 1023.5, 70], "the origin");
  assertVec(f, [0, -300, -50], "the velocity: out of b, as fast");
  assertVec(r, [-1, 0, 0], "right: facing -y");
  assertVec(u, [0, 0, 1], "up");
  // back through b is where it started
  const [org2, f2] = transform(b, org, f, r, u);
  assertVec(org2, [1024.5, 520, 70], "and back");
  assertVec(f2, [300, 0, -50], "and back: the velocity");

  // a portal alone moves nothing
  load();
  const alone = fire(0, 512, 512, 0, 0);
  const [same, sameF] = transform(alone, [1, 2, 3], [4, 5, 6], [0, 1, 0], [
    0,
    0,
    1,
  ]);
  assertVec(same, [1, 2, 3], "alone: the origin");
  assertVec(sameF, [4, 5, 6], "alone: the velocity");
});

Deno.test("portal: attack held fires once", () => {
  load();
  guestPlace(0, 512, 512, FLOOR);
  Object.assign(guests[0], { yaw: 0, pitch: 0, buttons: 1 });
  guestFrames(2);
  const a = ent(guestEdict(0), "portal_first");
  assert(a !== world(), "opened");
  guests[0].yaw = 90;
  guestFrames(10);
  assertVec(a.v.origin, [1024, 512, 64], "held: not moved");
  guests[0].buttons = 0;
  guestFrames(1);
  guests[0].buttons = 1;
  guestFrames(1);
  assertVec(a.v.origin, [512, 1024, 64], "pressed again: moved");
  guests[0].buttons = 0;
});

Deno.test("portal: a kill, leaving or a new map closes a player's portals", () => {
  load(2);
  // player 1 first, out of player 0's way: a player stops a shot
  const c = fire(1, 512, 200, 180, 0);
  const a = fire(0, 512, 512, 0, 0);
  fire(0, 512, 512, 90, 0, true);
  assertEqual(portals().length, 3, "three open");

  // player 1 half in a's hole when it closes: pushed out of the wall
  guestPlace(1, 1016, 512, FLOOR);
  guestRunQc(0, prGlobalStruct().ClientKill);
  assertEqual(portals().length, 1, "a kill closes the pair");
  assert(ent(guestEdict(0), "portal_first") === world(), "forgotten");
  assert(a.free, "removed");
  assert(
    guestEdict(1).v.origin[0] + 16 <= 1024,
    "the player in its hole is out of the wall",
  );
  assertNear(guestEdict(1).v.origin[1], 512, 0.001, "and not moved along it");

  guestRunQc(1, prGlobalStruct().ClientDisconnect);
  assert(c.free, "leaving closes the player's portal");
  assertEqual(portals().length, 0, "none open");

  load(1);
  fire(0, 512, 512, 0, 0);
  fire(0, 512, 512, 90, 0, true);
  spawnMap("portal");
  assertEqual(portals().length, 0, "a new map has none");
  // a field naming the new map's entity is forgotten, and the entity kept
  guestJoin(0);
  const other = prEdictNum(sv.numEdicts - 1);
  guestEdict(0)._intView[ofs("portal_first")] = prEdictToProg(other);
  guestRunQc(0, prGlobalStruct().PutClientInServer);
  assert(ent(guestEdict(0), "portal_first") === world(), "forgotten");
  assert(other.free === false, "not removed");
});

Deno.test("portal: another player's portal is not opened over", () => {
  load(2);
  const a = fire(0, 512, 512, 0, 0);
  assert(fire(1, 512, 512, 0, 0) === world(), "over it: none");
  const c = fire(1, 512, 420, 0, 0);
  assert(c !== world(), "beside it: opened");
  assert(a.v.origin[1] - c.v.origin[1] >= 128, "slid off it");
  assertEqual(c.v.skin, guestEdict(1).v.colormap, "keyed by its player");
  assert(c.v.skin !== a.v.skin, "another pair's key");
});

Deno.test("portal: the sprite is opaque, so all of the hole shows the far side", () => {
  const bytes = PortalSprite_Build();
  const n = 128;
  for (let k = 0; k < 2; k++) {
    const at = 36 + k * (20 + n * n) + 20;
    const texels = bytes.subarray(at, at + n * n);
    assertEqual(texels.length, n * n, "frame " + k + ": whole");
    assertEqual(texels.indexOf(255), -1, "frame " + k + ": no transparent");
    // a border in the frame's colour, 6 texels of rim (render/portal_pass.ts
    // draws them over the far side), a glow inside it, then the fill
    const row = texels.subarray(64 * n, 64 * n + n);
    const fill = row[64];
    for (let x = 0; x < 6; x++) {
      assert(
        row[x] !== fill && row[n - 1 - x] !== fill,
        "frame " + k + ": rim at " + x,
      );
    }
    assert(row[6] !== fill && row[6] !== row[5], "frame " + k + ": a glow");
    assertEqual(row[14], fill, "frame " + k + ": the fill inside");
  }
  assertEqual(bytes.length, 36 + 2 * (20 + n * n), "two frames and no more");
});

Deno.test("portal: progs.src is the base's QuakeC, then portal.qc", () => {
  const lines = (url: string): string[] =>
    readFileSync(new URL(url, import.meta.url), "utf8").trim().split("\n");
  assertEqual(
    lines("../qc/progs.src").join(" "),
    [...lines("../../base/qc/progs.src"), "portal.qc"].join(" "),
    "the base's files in its order",
  );
});

Deno.test("portal: a player walks into one portal of a pair and out of the other", () => {
  load();
  fire(0, 512, 512, 0, 0); // x 1024, facing -x
  fire(0, 512, 512, 90, 0, true); // y 1024, facing -y
  // 28 to the first's right is 28 to the second's left
  for (const y of [512, 540]) {
    guestPlace(0, 900, y, FLOOR);
    Object.assign(guests[0], { yaw: 0, pitch: 0, forward: 320 });
    let out: Edict["v"] | null = null;
    for (let i = 0; i < 12 && out === null; i++) {
      guestFrames(1);
      const v = guestEdict(0).v;
      if (v.origin[1] > 900) out = v;
    }
    guests[0].forward = 0;
    assertExists(out, "y " + y + ": came out of the second");
    assertNear(out.origin[0], y, 0.2, "y " + y + ": as far across it");
    assertNear(out.origin[2], FLOOR, 0.2, "y " + y + ": on the floor");
    assertNear(out.v_angle[1], -90, 0.01, "y " + y + ": looking out of it");
  }

  // a fall into a floor's portal comes out of a wall's, as fast
  load();
  fire(0, 512, 512, 90, 90); // the floor
  fire(0, 512, 512, 0, 0, true); // x 1024
  guestPlace(0, 512, 512, 200);
  Object.assign(guests[0], { yaw: 90, pitch: 0, forward: 0 });
  let fall = 0;
  let out: Edict["v"] | null = null;
  for (let i = 0; i < 20 && out === null; i++) {
    fall = -guestEdict(0).v.velocity[2];
    guestFrames(1);
    if (guestEdict(0).v.origin[0] > 900) out = guestEdict(0).v;
  }
  assertExists(out, "came out of the wall");
  assert(out.velocity[0] < -fall, "out of it, as fast as the fall");
  assertNear(out.velocity[2], 0, 0.01, "level");
});

Deno.test("portal: the client's prediction finds a pair as sent, and goes through it as camera_transform does", () => {
  load();
  const pair = [
    fire(0, 512, 512, 90, 90), // the floor
    fire(0, 512, 512, 0, 0, true), // x 1024, facing -x
  ];
  // the pair as svWriteEntitiesToClient sends it, angles a byte each
  const pak = new PacketEntities();
  pak.numEntities = pair.length;
  const index = pair[0].v.modelindex;
  const saved = cl.modelPrecache[index];
  try {
    const model = required(sv.models[index], "the sprite's model");
    modExtradata(model);
    cl.modelPrecache[index] = model;
    pair.forEach((p, i) => {
      const s = new EntityState();
      s.number = p.index;
      s.modelindex = p.v.modelindex;
      s.skin = p.v.skin;
      s.frame = p.v.frame;
      s.scale = svEntScale(p);
      s.origin.set(p.v.origin);
      for (let k = 0; k < 3; k++) {
        s.angles[k] = Math.round(p.v.angles[k] * 256 / 360) * 360 / 256;
      }
      pak.store(i, s);
    });
    const move = createPlayerMove();
    move.numphysent = 1;
    clAddPortals(move, pak);
    assertEqual(move.numphysent, 3, "both, after the world");
    for (const p of pair) {
      const pe = move.physents.slice(1, 3).find((e) =>
        e.origin[0] === p.v.origin[0] && e.origin[1] === p.v.origin[1] &&
        e.origin[2] === p.v.origin[2]
      );
      assertExists(pe, "a portal physent");
      assert(pe.isportal, "a portal physent");
      assertEqual(pe.size, p.v.impulse, "its hole");
      // the box as the server links it (absmin/absmax are 1 out)
      const min = [0, 1, 2].map((k) => pe.origin[k] + pe.mins[k]);
      const max = [0, 1, 2].map((k) => pe.origin[k] + pe.maxs[k]);
      assertVec(min, p.v.absmin.map((v) => v + 1), "box min");
      assertVec(max, p.v.absmax.map((v) => v - 1), "box max");

      // a fall into it, looking down, as pmove hands it over
      const at = [p.v.origin[0] + 10, p.v.origin[1] - 20, p.v.origin[2] + 30];
      const dirs: Directions = [[30, -40, -300], [0, 1, 0], [0.6, 0, 0.8]];
      const [org, f, r, u] = transform(p, at, ...dirs);
      const gotOrg = Float32Array.from(at);
      const gotF = Float32Array.from(dirs[0]);
      const gotR = Float32Array.from(dirs[1]);
      const gotU = Float32Array.from(dirs[2]);
      assert(
        clPortalTransform(
          pe.info,
          gotOrg,
          new Float32Array(3),
          gotF,
          gotR,
          gotU,
        ),
        "turned",
      );
      assertVec(gotOrg, org, "the origin", 0.05);
      assertVec(gotF, f, "the velocity", 0.05);
      assertVec(gotR, r, "right");
      assertVec(gotU, u, "up");
    }

    // a lone portal is not one: the pair's other is in another packet
    pak.numEntities = 1;
    move.numphysent = 1;
    clAddPortals(move, pak);
    assertEqual(move.numphysent, 1, "alone: none");
  } finally {
    cl.modelPrecache[index] = saved;
  }
});
