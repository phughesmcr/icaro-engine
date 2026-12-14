// antilag.ts: a player's hitscan finds the others where its frame drew
// them. Its own file: the server runs with four players (-listen 4).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertNear } from "../support/assert.ts";

let _setup = null;

/** Base's start map with players 1 (the shooter) and 2 (the target) in it */
async function setup() {
  if (_setup === null) {
    _setup = (async () => {
      const { TD_WithBasePak } = await import("../support/test_data.ts");
      const { headlessInit, headlessMap } = await import(
        "../../apps/headless/host.ts"
      );
      const { contentGame } = await import(
        "../../src/games/client_registry.ts"
      );
      await TD_WithBasePak((pak) =>
        headlessInit(contentGame, {
          pak,
          argv: ["-listen", "4"],
          menuPorts: null,
        })
      );
      await headlessMap("start");
      return {
        ...await import("../../src/server/antilag.ts"),
        ...await import("../../src/server/world.ts"),
        ...await import("../../src/sim/trace.ts"),
        ...await import("../../src/server/state.ts"),
        ...await import("../../src/sim/rules_cvars.ts"),
        ...await import("../../src/sim/edict_constants.ts"),
        ...await import("../../src/sim/engine_defs.ts"),
      };
    })();
  }
  return await _setup;
}

const SIDESTEP = 64;
const AHEAD = 128;

/**
 * Runs fn with the shooter at the first player start, and the target AHEAD
 * units in front of it at the tick before last ("then") and SIDESTEP units
 * to its side at the last tick and now. Ticks are 0.1 s apart.
 */
async function withPlayers(fn) {
  const s = await setup();
  const { sv, svs } = s;
  assert(svs.maxclients >= 2, "players " + svs.maxclients);
  const { prGetString } = await import("../../src/vm/progs.ts");
  let start = null;
  for (let i = 1; i < sv.numEdicts; i++) {
    const e = sv.edicts[i];
    if (!e.free && prGetString(e.v.classname) === "info_player_start") {
      start = Float32Array.from(e.v.origin);
      break;
    }
  }
  assert(start !== null, "no info_player_start");

  const shooter = sv.edicts[1];
  const target = sv.edicts[2];
  const saved = [0, 1].map((i) => ({
    active: svs.clients[i].active,
    spawned: svs.clients[i].spawned,
  }));
  const place = (ent, origin) => {
    ent.v.solid = s.SOLID_SLIDEBOX;
    ent.v.mins.set([-16, -16, -24]);
    ent.v.maxs.set([16, 16, 32]);
    ent.v.size.set([32, 32, 56]);
    ent.v.origin.set(origin);
    s.svLinkEdict(sv.world, ent, false);
  };
  const then = [start[0] + AHEAD, start[1], start[2]];
  const now = [start[0] + AHEAD, start[1] + SIDESTEP, start[2]];
  try {
    for (const i of [0, 1]) {
      svs.clients[i].active = true;
      svs.clients[i].spawned = true;
    }
    place(shooter, start);
    place(target, now);

    // the world leaves both places open to the shooter
    for (const end of [then, now]) {
      const tr = s.svMove(
        sv.world,
        start,
        [0, 0, 0],
        [0, 0, 0],
        end,
        s.MOVE_NOMONSTERS,
        shooter,
      );
      assertEqual(tr.fraction, 1, "the world is in the way of " + end);
    }

    const t1 = sv.time - 0.2;
    const t2 = sv.time - 0.1;
    s.svAntilagClear();
    s.svAntilagRecordTick(t1);
    s.svAntilagRecordPlayer(0, start);
    s.svAntilagRecordPlayer(1, then);
    s.svAntilagRecordTick(t2);
    s.svAntilagRecordPlayer(0, start);
    s.svAntilagRecordPlayer(1, now);

    await fn({ s, shooter, target, start, then, now, t1, t2 });
  } finally {
    s.svAntilagEnd();
    s.svAntilagClear();
    s.sv_antilag.value = 1;
    for (const i of [0, 1]) {
      svs.clients[i].active = saved[i].active;
      svs.clients[i].spawned = saved[i].spawned;
      const ent = sv.edicts[i + 1];
      ent.v.solid = s.SOLID_NOT;
      s.svLinkEdict(sv.world, ent, false);
    }
  }
}

/** What a shot from the shooter's origin at end hits, rewound or not */
function shoot(s, shooter, start, end, type = s.MOVE_NORMAL) {
  const trace = new s.Trace();
  return s.svAntilagMoveInto(
    start,
    [0, 0, 0],
    [0, 0, 0],
    end,
    type,
    shooter,
    trace,
  ).ent;
}

Deno.test("a shot hits a player where the shooter's frame drew it, not where it is", async () => {
  await withPlayers(({ s, shooter, target, start, then, now, t1 }) => {
    s.svAntilagBegin(shooter, t1);
    assert(s.svAntilagActive(shooter), "rewinding");
    assertEqual(shoot(s, shooter, start, then), target, "where it was drawn");
    assert(shoot(s, shooter, start, now) !== target, "where it is now");
    s.svAntilagEnd();
    assertEqual(shoot(s, shooter, start, now), target, "after the move");
    assert(shoot(s, shooter, start, then) !== target, "after: where it was");
  });
});

Deno.test("sv_antilag 0, no view time or a NaN one rewinds nothing", async () => {
  await withPlayers(({ s, shooter, target, start, then, now, t1 }) => {
    for (const [off, time] of [[true, t1], [false, -1], [false, NaN]]) {
      s.sv_antilag.value = off ? 0 : 1;
      s.svAntilagBegin(shooter, time);
      assert(!s.svAntilagActive(shooter), "not rewinding at " + time);
      assertEqual(shoot(s, shooter, start, now), target, "now at " + time);
      assert(shoot(s, shooter, start, then) !== target, "then at " + time);
      s.svAntilagEnd();
    }
  });
});

Deno.test("only the shooter's own traces at monsters are rewound", async () => {
  await withPlayers(({ s, shooter, target, start, then, now, t1 }) => {
    s.svAntilagBegin(shooter, t1);
    // a trace that isn't the shooter's. It ignores nothing: ignoring the
    // world would pass every player (no owner), as in id's SV_ClipToLinks
    const trace = new s.Trace();
    const other = s.svAntilagMoveInto(
      start,
      [0, 0, 0],
      [0, 0, 0],
      now,
      s.MOVE_NORMAL,
      null,
      trace,
    );
    assertEqual(other.ent, target, "someone else's trace: where it is");
    assert(
      shoot(s, shooter, start, then, s.MOVE_NOMONSTERS) !== target,
      "MOVE_NOMONSTERS hits no player",
    );
    assertEqual(s.svAntilagOrigin(target, s.sv.edicts[0]), target.v.origin);
  });
});

Deno.test("the rewind lerps between ticks, and stays within the history", async () => {
  await withPlayers(({ s, shooter, target, then, now, t1, t2 }) => {
    const at = (time) => {
      s.svAntilagBegin(shooter, time);
      const o = Array.from(s.svAntilagOrigin(target, shooter));
      s.svAntilagEnd();
      return o;
    };
    const mid = at((t1 + t2) / 2);
    assertNear(mid[1], (then[1] + now[1]) / 2, 0.01, "halfway");
    // later than the newest tick sent: the newest
    assertNear(at(s.sv.time + 5)[1], now[1], 0.01, "the future");
    // further back than SV_ANTILAG_MAX: no further than that
    const t0 = s.sv.time - s.SV_ANTILAG_MAX - 0.2;
    assert(t0 >= 0, "the map's clock is too early: " + s.sv.time);
    const oldest = [then[0], then[1] - 40, then[2]];
    s.svAntilagClear();
    for (const [time, origin] of [[t0, oldest], [t1, then], [t2, now]]) {
      s.svAntilagRecordTick(time);
      s.svAntilagRecordPlayer(1, origin);
    }
    const f = (s.sv.time - s.SV_ANTILAG_MAX - t0) / (t1 - t0);
    const y = oldest[1] + f * (then[1] - oldest[1]);
    assertNear(at(t0)[1], y, 0.01, "the distant past");
  });
});

Deno.test("a player that moved over 100 units between ticks isn't lerped", async () => {
  await withPlayers(({ s, shooter, target, start, then, t1, t2 }) => {
    const far = [then[0], then[1] + 150, then[2]];
    s.svAntilagRecordTick(t2); // the last tick again, with a teleport
    s.svAntilagRecordPlayer(0, start);
    s.svAntilagRecordPlayer(1, far);
    s.svAntilagBegin(shooter, (t1 + t2) / 2);
    assertNear(s.svAntilagOrigin(target, shooter)[1], far[1], 0.01, "snap");
  });
});

Deno.test("a player that isn't solid now isn't hit where it was", async () => {
  await withPlayers(({ s, shooter, target, start, then, t1 }) => {
    target.v.solid = s.SOLID_NOT;
    s.svAntilagBegin(shooter, t1);
    assert(shoot(s, shooter, start, then) !== target, "dead now");
  });
});

Deno.test("a view time older than the acknowledged snapshot allows is held to the window", async () => {
  const { svAntilagClampViewtime, ANTILAG_NONE } = await import(
    "../../src/server/antilag.ts"
  );
  const { Client } = await import("../../src/server/state.ts");
  const { CL_INTERP_RATIO_MAX } = await import(
    "../../src/net/protocol/protocol_defs.ts"
  );
  const client = new Client();
  assertEqual(svAntilagClampViewtime(client, 3), 3, "no acknowledgement yet");
  client.antilagAckTime = 10;
  client.antilagInterval = 0.05;
  const earliest = 10 - (CL_INTERP_RATIO_MAX + 1) * 0.05 - 0.1;
  assertNear(svAntilagClampViewtime(client, 9.5), earliest, 1e-9, "held");
  assertEqual(svAntilagClampViewtime(client, 9.9), 9.9, "within the window");
  assertEqual(
    svAntilagClampViewtime(client, ANTILAG_NONE),
    ANTILAG_NONE,
    "no view time stays none",
  );
});

Deno.test("an acknowledgement records its snapshot's send time and the interval before it", async () => {
  const { svAntilagNoteAck } = await import(
    "../../src/server/antilag.ts"
  );
  const { Client } = await import("../../src/server/state.ts");
  const { PE_UPDATE_MASK } = await import(
    "../../src/net/protocol/protocol_defs.ts"
  );
  const client = new Client();
  for (let seq = 0; seq < 300; seq++) {
    client.frames[seq & PE_UPDATE_MASK].senttime = seq / 60;
  }
  client.outgoingSequence = 300;
  svAntilagNoteAck(client, 297 & 255);
  assertNear(client.antilagAckTime, 297 / 60, 1e-9, "its send time");
  assertNear(client.antilagInterval, 1 / 60, 1e-9, "the interval");
  svAntilagNoteAck(client, 300 & 255); // the frame being built
  svAntilagNoteAck(client, (300 - 60) & 255); // overwritten in the frames
  assertNear(client.antilagAckTime, 297 / 60, 1e-9, "kept");
});
