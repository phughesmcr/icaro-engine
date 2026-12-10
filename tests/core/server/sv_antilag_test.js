// sv_antilag.ts: a player's hitscan finds the others where its frame drew
// them. Its own file: the server runs with four players (-listen 4).

import { assert, assertEqual, assertNear } from "../../support/assert.js";

let _setup = null;

/** Base's start map with players 1 (the shooter) and 2 (the target) in it */
async function setup() {
  if (_setup === null) {
    _setup = (async () => {
      const { TD_WithBasePak } = await import("../../support/test_data.js");
      const { headless_init, headless_map } = await import(
        "../../../src/app/headless_host.ts"
      );
      const { contentGame } = await import("../../../src/app/client_games.ts");
      await TD_WithBasePak((pak) =>
        headless_init(contentGame, { pak, argv: ["-listen", "4"] })
      );
      await headless_map("start");
      return {
        ...await import("../../../src/core/server/sv_antilag.ts"),
        ...await import("../../../src/core/server/world.ts"),
        ...await import("../../../src/core/server/server.ts"),
        ...await import("../../../src/core/common/engine_defs.ts"),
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
  const { PR_GetString } = await import("../../../src/core/progs/progs.ts");
  let start = null;
  for (let i = 1; i < sv.num_edicts; i++) {
    const e = sv.edicts[i];
    if (!e.free && PR_GetString(e.v.classname) === "info_player_start") {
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
    s.SV_LinkEdict(ent, false);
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
      const tr = s.SV_Move(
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
    s.SV_AntilagClear();
    s.SV_AntilagRecordTick(t1);
    s.SV_AntilagRecordPlayer(0, start);
    s.SV_AntilagRecordPlayer(1, then);
    s.SV_AntilagRecordTick(t2);
    s.SV_AntilagRecordPlayer(0, start);
    s.SV_AntilagRecordPlayer(1, now);

    await fn({ s, shooter, target, start, then, now, t1, t2 });
  } finally {
    s.SV_AntilagEnd();
    s.SV_AntilagClear();
    s.sv_antilag.value = 1;
    for (const i of [0, 1]) {
      svs.clients[i].active = saved[i].active;
      svs.clients[i].spawned = saved[i].spawned;
      const ent = sv.edicts[i + 1];
      ent.v.solid = s.SOLID_NOT;
      s.SV_LinkEdict(ent, false);
    }
  }
}

/** What a shot from the shooter's origin at end hits, rewound or not */
function shoot(s, shooter, start, end, type = s.MOVE_NORMAL) {
  const trace = new s.trace_t();
  return s.SV_AntilagMoveInto(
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
    s.SV_AntilagBegin(shooter, t1);
    assert(s.SV_AntilagActive(shooter), "rewinding");
    assertEqual(shoot(s, shooter, start, then), target, "where it was drawn");
    assert(shoot(s, shooter, start, now) !== target, "where it is now");
    s.SV_AntilagEnd();
    assertEqual(shoot(s, shooter, start, now), target, "after the move");
    assert(shoot(s, shooter, start, then) !== target, "after: where it was");
  });
});

Deno.test("sv_antilag 0, no view time or a NaN one rewinds nothing", async () => {
  await withPlayers(({ s, shooter, target, start, then, now, t1 }) => {
    for (const [off, time] of [[true, t1], [false, -1], [false, NaN]]) {
      s.sv_antilag.value = off ? 0 : 1;
      s.SV_AntilagBegin(shooter, time);
      assert(!s.SV_AntilagActive(shooter), "not rewinding at " + time);
      assertEqual(shoot(s, shooter, start, now), target, "now at " + time);
      assert(shoot(s, shooter, start, then) !== target, "then at " + time);
      s.SV_AntilagEnd();
    }
  });
});

Deno.test("only the shooter's own traces at monsters are rewound", async () => {
  await withPlayers(({ s, shooter, target, start, then, now, t1 }) => {
    s.SV_AntilagBegin(shooter, t1);
    // a trace that isn't the shooter's. It ignores nothing: ignoring the
    // world would pass every player (no owner), as in id's SV_ClipToLinks
    const trace = new s.trace_t();
    const other = s.SV_AntilagMoveInto(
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
    assertEqual(s.SV_AntilagOrigin(target, s.sv.edicts[0]), target.v.origin);
  });
});

Deno.test("the rewind lerps between ticks, and stays within the history", async () => {
  await withPlayers(({ s, shooter, target, then, now, t1, t2 }) => {
    const at = (time) => {
      s.SV_AntilagBegin(shooter, time);
      const o = Array.from(s.SV_AntilagOrigin(target, shooter));
      s.SV_AntilagEnd();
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
    s.SV_AntilagClear();
    for (const [time, origin] of [[t0, oldest], [t1, then], [t2, now]]) {
      s.SV_AntilagRecordTick(time);
      s.SV_AntilagRecordPlayer(1, origin);
    }
    const f = (s.sv.time - s.SV_ANTILAG_MAX - t0) / (t1 - t0);
    const y = oldest[1] + f * (then[1] - oldest[1]);
    assertNear(at(t0)[1], y, 0.01, "the distant past");
  });
});

Deno.test("a player that moved over 100 units between ticks isn't lerped", async () => {
  await withPlayers(({ s, shooter, target, start, then, t1, t2 }) => {
    const far = [then[0], then[1] + 150, then[2]];
    s.SV_AntilagRecordTick(t2); // the last tick again, with a teleport
    s.SV_AntilagRecordPlayer(0, start);
    s.SV_AntilagRecordPlayer(1, far);
    s.SV_AntilagBegin(shooter, (t1 + t2) / 2);
    assertNear(s.SV_AntilagOrigin(target, shooter)[1], far[1], 0.01, "snap");
  });
});

Deno.test("a player that isn't solid now isn't hit where it was", async () => {
  await withPlayers(({ s, shooter, target, start, then, t1 }) => {
    target.v.solid = s.SOLID_NOT;
    s.SV_AntilagBegin(shooter, t1);
    assert(shoot(s, shooter, start, then) !== target, "dead now");
  });
});
