// deno task dev-run games/companion/check/initiative.js, with the companion
// game built with -DCOMPANION_STATS into $ICARO_DATA/librequake/companion/
// (README.md). No model server.
//
// What he does unasked (server/npc_initiative.ts), on lq_e1m1 and lq_e1m2:
// he opens a door nobody has been through, brings health to a hurt player,
// gets out of a monster's sight when he is badly hit, and leads the way to the
// exit, waiting for a player who falls behind. Then a player walks the same
// route with his initiative off and on, to count how often he is brought back.
// Each step reads the world: the door, the player's health, a trace, distances.
// The player is moved by the check, with god mode on.

async function setup(load) {
  const { sv, svs } = await load("src/core/server/server.ts");
  const { PR_GetString } = await load("src/core/progs/progs.ts");
  const { GetEdictFieldValue, ED_Free } = await load(
    "src/core/progs/pr_edict.ts",
  );
  const clock = await load("src/core/agent/agent_clock.ts");
  const { PR_GlobalStruct } = await load("src/core/progs/progs_state.ts");
  const { startNpc } = await load("server/npc_tactics.ts");
  const { standPoint, COMP_DENY } = await load("server/npc_companion.ts");
  const { Cvar_Set } = await load("src/core/cvar.ts");
  const { SV_LinkEdict, SV_Move, MOVE_NOMONSTERS } = await load(
    "src/core/server/world.ts",
  );
  const nav = await load("src/core/nav.ts");
  const svnav = await load("src/core/server/sv_nav.ts");

  const o = { sv, ms: 0, said: [], kinds: [], globals: PR_GlobalStruct };
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const npc = startNpc(null, "", { now: () => o.ms }, random);
  const step = npc.arbiter.step.bind(npc.arbiter);
  npc.arbiter.step = (now) => {
    const line = step(now);
    if (line !== null) o.said.push(`${line.key} ${line.text}`);
    return line;
  };
  o.npc = npc;
  const each = () => {
    const out = [];
    for (let i = 1; i < sv.num_edicts; i++) {
      if (!sv.edicts[i].free) out.push(sv.edicts[i]);
    }
    return out;
  };
  o.each = each;
  o.cls = (e) => PR_GetString(e.v.classname);
  o.all = (cls) => each().filter((e) => o.cls(e) === cls);
  o.player = svs.clients[0].edict;
  o.grix = () => o.all("icaro_companion")[0] ?? null;
  o.f = (name) => {
    const g = o.grix();
    return GetEdictFieldValue(g, name).accessor.getFloat(
      GetEdictFieldValue(g, name).ofs,
    );
  };
  o.state = (e) => {
    const f = GetEdictFieldValue(e, "state");
    return f === null ? null : f.accessor.getFloat(f.ofs);
  };
  o.d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  o.mid = (e) => [0, 1, 2].map((k) => (e.v.absmin[k] + e.v.absmax[k]) / 2);
  o.stand = (p, from = null, reach = 384) => standPoint(p, from, reach);
  o.reach = (a, b) => svnav.SV_NavCanReach(a, b, COMP_DENY);
  // a clear line, or one that only `at` is in
  o.sees = (a, b, who, at = null) => {
    const t = SV_Move(
      new Float32Array(a),
      new Float32Array(3),
      new Float32Array(3),
      new Float32Array(b),
      MOVE_NOMONSTERS,
      who,
    );
    return t.fraction >= 0.98 || (at !== null && t.ent === at);
  };
  o.place = (e, p) => {
    e.v.origin.set([p[0], p[1], p[2] + 1]);
    // where the engine puts back a player it finds stuck
    e.v.oldorigin.set([p[0], p[1], p[2] + 1]);
    e.v.velocity.fill(0);
    SV_LinkEdict(e, false);
  };
  o.kill = () => {
    for (const e of each()) {
      if (o.cls(e).startsWith("monster_")) ED_Free(e);
    }
  };
  // the walk graph's nodes between `lo` and `hi` from `at`, nearest first
  o.around = (at, lo, hi) => {
    const g = svnav.SV_NavGraph();
    const out = [];
    for (let i = 0; i < g.node_count; i++) {
      if (g.node_flags[i] !== 0) continue;
      const p = [0, 1, 2].map((k) => g.node_pos[i * 3 + k]);
      const d = o.d(p, at);
      if (d >= lo && d <= hi) out.push({ p, d });
    }
    return out.sort((a, b) => a.d - b.d).map((n) => n.p);
  };
  /** The player and him together at `at` */
  o.together = (at) => {
    o.place(o.player, at);
    const beside = o.around(at, 40, 160).find((p) =>
      Math.abs(p[2] - at[2]) < 18
    );
    o.place(o.grix(), beside ?? at);
  };
  o.run = async (secs, until = null, each = null) => {
    for (let i = 0; i < secs * 72; i++) {
      const before = sv.time;
      clock.Agent_Tic();
      o.ms += (sv.time - before) * 1000;
      npc.step();
      const now = npc.intentions.intention;
      if (o.kinds.at(-1) !== now.kind) o.kinds.push(now.kind);
      each?.(i);
      if (i % 36 === 0 && until?.()) return i / 72;
    }
    return secs;
  };
  o.begin = () => {
    o.said = [];
    o.kinds = [];
  };
  o.initiative = (on) => Cvar_Set("npc_initiative", on ? "1" : "0");
  o.nav = nav;
  o.svnav = svnav;
  const { EngineBody } = await load("server/npc_survey.ts");
  o.look = () =>
    new EngineBody(() => o.grix()).look({ kills: 0, total: 1 }, o.ms);
  globalThis.__init = o;
}

/** A touch door he can get to from a place 250 to 450 off, and back */
async function door() {
  const o = globalThis.__init;
  const npc = o.npc;
  o.kill();
  o.begin();
  const doors = o.all("door").filter((e) =>
    e.v.targetname === 0 && e.v.items === 0 && e.v.health <= 0 &&
    (e.v.spawnflags & 25) === 0 && o.state(e) === 1
  );
  for (const d of doors) {
    const c = o.mid(d);
    for (const at of o.around(c, 250, 450)) {
      const near = o.stand(c, at);
      if (near === null || !o.reach(near, at)) continue;
      if (!o.sees([at[0], at[1], at[2] + 22], c, o.player, d)) continue;
      o.together(at);
      await o.run(1);
      // not a place a player can be
      if (o.d(o.player.v.origin, at) > 48) continue;
      let opened = false;
      let door = null;
      const t = await o.run(40, () => opened, () => {
        const now = npc.intentions.intention;
        if (now.kind === "door") door = o.sv.edicts[+now.id.split(":")[1]];
        // the one he named, with him at it
        opened ||= door !== null && o.state(door) !== 1 &&
          o.d(o.grix().v.origin, o.mid(door)) < 200;
      });
      return {
        seen: opened ?
          undefined :
          o.look()?.things.filter((t) =>
            t.kind === "door" || t.kind === "locked"
          ).map((t) => t.origin.map(Math.round).join(" ")),
        ok: opened && o.kinds.includes("door"),
        secs: t,
        door: c.map(Math.round),
        did: o.kinds,
        said: o.said,
      };
    }
  }
  return { ok: false, why: `no door to try, ${doors.length} touch doors` };
}

/** A player at 30 health with a health pack some way off */
async function health() {
  const o = globalThis.__init;
  o.kill();
  for (const item of o.all("item_health")) {
    if (item.v.solid !== 1) continue;
    const c = o.mid(item);
    for (const at of o.around(c, 250, 500)) {
      const near = o.stand(c, at, 160);
      if (near === null || !o.reach(near, at)) continue;
      if (!o.sees([at[0], at[1], at[2] + 22], c, o.player)) continue;
      o.together(at);
      o.begin();
      o.player.v.health = 30;
      let carried = null;
      const t = await o.run(40, () => o.player.v.health > 30, (i) => {
        if (i % 18 === 0) carried ??= o.look()?.him.carrying ?? null;
      });
      const health = Math.round(o.player.v.health);
      return {
        ok: health > 30 && carried === "health" && o.kinds.includes("health") &&
          o.said.some((line) => line.startsWith("intent ")),
        secs: t,
        health,
        carried,
        did: o.kinds,
        said: o.said,
      };
    }
  }
  return { ok: false, why: "no health pack to try" };
}

/** Badly hit, with a soldier that has him in its sight */
async function cover() {
  const o = globalThis.__init;
  const spare = o.each().find((e) =>
    o.cls(e).startsWith("monster_") && e.v.health > 0
  );
  const soldiers = o.all("monster_army");
  const m = soldiers[0] ?? spare;
  if (m === undefined) return { ok: false, why: "no monster left" };
  for (const e of o.each()) {
    if (e !== m && o.cls(e).startsWith("monster_")) e.v.nextthink = 0;
  }
  const g = o.grix();
  const open = o.around(o.player.v.origin, 0, 900);
  for (const at of open) {
    if (
      !o.around(at, 100, 400).some((p) =>
        !o.sees(
          [at[0], at[1], at[2] + 24],
          [p[0], p[1], p[2] + 16],
          g,
        )
      )
    ) continue;
    const spot = o.around(at, 300, 450).find((p) =>
      o.sees([at[0], at[1], at[2] + 24], [p[0], p[1], p[2] + 24], g)
    );
    if (spot === undefined) continue;
    o.together(spot);
    o.place(m, at);
    // frozen, and after him
    m.v.nextthink = 0;
    m.v.movetype = 0;
    m.v.takedamage = 0;
    const index = () => {
      for (let i = 1; i < o.sv.num_edicts; i++) {
        if (o.sv.edicts[i] === g) return i;
      }
      return 0;
    };
    m.v.enemy = index();
    o.begin();
    g.v.health = 40;
    let hidden = false;
    const was = [...g.v.origin];
    let moved = 0;
    const t = await o.run(15, () => hidden, () => {
      const p = g.v.origin;
      moved = Math.max(moved, Math.round(o.d(p, was)));
      hidden ||= o.kinds.includes("cover") && !o.sees(
        [m.v.origin[0], m.v.origin[1], m.v.origin[2] + 24],
        [p[0], p[1], p[2] + 16],
        g,
      );
    });
    // and he stays out of its sight
    await o.run(2);
    const p = g.v.origin;
    const still = !o.sees(
      [m.v.origin[0], m.v.origin[1], m.v.origin[2] + 24],
      [p[0], p[1], p[2] + 16],
      g,
    );
    m.v.enemy = 0;
    g.v.health = 150;
    return { ok: hidden && still, secs: t, moved, did: o.kinds, said: o.said };
  }
  return { ok: false, why: "no place with cover" };
}

/** Near the exit with the monsters gone: he takes the player there */
async function lead() {
  const o = globalThis.__init;
  o.kill();
  await o.run(4);
  const exit = o.all("trigger_changelevel")[0];
  const c = o.mid(exit);
  let goal = null;
  let from = null;
  for (const at of o.around(c, 450, 1200)) {
    const p = o.stand(c, at);
    if (p === null || !o.reach(at, p) || !o.reach(p, at)) continue;
    goal = p;
    from = at;
    break;
  }
  if (goal === null) return { ok: false, why: "no way to the exit from near" };
  o.together(from);
  o.begin();
  // the monsters are all accounted for: he knows where he is going
  o.globals().killed_monsters = o.globals().total_monsters;
  const g = o.grix();
  const start = o.d(g.v.origin, goal);
  let best = start;
  let far = 0;
  let waited = 0;
  const led = () => o.kinds.at(-1) === "lead";
  // stood still, the player lets him get ahead: he must wait, not run on
  await o.run(20, led);
  await o.run(8, null, () => {
    far = Math.max(far, o.d(g.v.origin, o.player.v.origin));
  });
  waited = Math.round(o.d(g.v.origin, o.player.v.origin));
  // then walks after him
  await o.run(40, () => o.d(g.v.origin, goal) < 100, () => {
    best = Math.min(best, o.d(g.v.origin, goal));
    far = Math.max(far, o.d(g.v.origin, o.player.v.origin));
    const p = o.player.v.origin;
    if (o.d(p, g.v.origin) > 180) {
      const k = 2 / o.d(p, g.v.origin);
      o.place(
        o.player,
        [0, 1, 2].map((j) => p[j] + (g.v.origin[j] - p[j]) * k),
      );
    }
  });
  return {
    ok: o.kinds.includes("lead") && best < Math.max(150, start / 3) &&
      far < 700,
    start: Math.round(start),
    nearest: Math.round(best),
    farthest_from_player: Math.round(far),
    waited_at: waited,
    did: o.kinds,
    said: o.said,
  };
}

/** Told to hold in the middle of an errand he holds, and told to come he does */
async function ordered() {
  const o = globalThis.__init;
  o.kill();
  o.begin();
  const g = o.grix();
  const away = () => o.d(g.v.origin, o.player.v.origin);
  // something of his own to be about: a player hurt, with health lying off
  for (const item of o.all("item_health")) {
    if (item.v.solid !== 1) continue;
    const c = o.mid(item);
    for (const at of o.around(c, 350, 600)) {
      const near = o.stand(c, at, 160);
      if (near === null || !o.reach(near, at)) continue;
      if (!o.sees([at[0], at[1], at[2] + 22], c, o.player)) continue;
      o.together(at);
      await o.run(1);
      if (o.d(o.player.v.origin, at) > 48) continue;
      o.player.v.health = 40;
      await o.run(20, () => o.npc.intentions.intention.kind === "health");
      if (o.npc.intentions.intention.kind !== "health") continue;
      o.npc.world.setGoal(null, false);
      await o.run(1);
      const was = [...g.v.origin];
      await o.run(8);
      const held = o.d(g.v.origin, was);
      const doing = o.npc.intentions.intention.doing;
      o.npc.world.setGoal("player:0", false);
      await o.run(10, () => o.player.v.health > 40);
      return {
        ok: held < 40 && doing === "holding here" &&
          (away() < 200 || o.player.v.health > 40),
        held: Math.round(held),
        doing,
        away: Math.round(away()),
        health: Math.round(o.player.v.health),
        did: o.kinds,
        said: o.said,
      };
    }
  }
  return { ok: false, why: "no errand to interrupt" };
}

/**
 * A player walks from the start towards the exit, stopping now and then, with
 * his initiative off and again on: how often he is brought back, and how far
 * he gets from them.
 */
async function walk(_load, on) {
  const o = globalThis.__init;
  o.kill();
  o.initiative(on);
  o.begin();
  await o.run(3);
  const g = o.svnav.SV_NavGraph();
  let exit = 0;
  for (let n = 0; n < g.node_count; n++) {
    if ((g.node_flags[n] & o.nav.NAV_NODE_EXIT) !== 0) exit = n;
  }
  const path = o.nav.Nav_FindPath(
    g,
    o.player.v.origin,
    [0, 1, 2].map((k) => g.node_pos[exit * 3 + k]),
  );
  if (path === null) return { why: "no route from the start to the exit" };
  const pts = [];
  for (let i = 0; i < path.count; i++) {
    pts.push([0, 1, 2].map((k) => path.pos[i * 3 + k]));
  }
  let cur = [...o.player.v.origin];
  let seg = 0;
  let maxGap = 0;
  let farTics = 0;
  const before = o.f("comp_teleports");
  const secs = await o.run(
    300,
    () => seg >= pts.length,
    (i) => {
      // 12 s walking, 8 s looking about
      let left = i % 1440 < 864 ? 220 / 72 : 0;
      while (left > 0 && seg < pts.length) {
        const d = o.d(cur, pts[seg]);
        if (d <= left) {
          cur = [...pts[seg++]];
          left -= d;
        } else {
          cur = cur.map((v, k) => v + (pts[seg][k] - v) * (left / d));
          left = 0;
        }
      }
      o.place(o.player, cur);
      const gap = o.d(o.grix().v.origin, cur);
      maxGap = Math.max(maxGap, gap);
      if (gap > 600) farTics++;
    },
  );
  // The comparison is made on arrival. What follows gives him time to finish
  // what he is at; plain following is also brought back while the player
  // stands (the walker stalls in places on both maps).
  const atArrival = o.f("comp_teleports") - before;
  await o.run(25);
  return {
    secs: Math.round(secs),
    atArrival,
    catchups: o.f("comp_teleports") - before,
    max_gap: Math.round(maxGap),
    far_s: Math.round(farTics / 72),
    end_gap: Math.round(o.d(o.grix().v.origin, cur)),
    did: [...new Set(o.kinds)],
    // what he set about, and how much of it he said
    begun: o.kinds.filter((k) => k !== "follow").length,
    announced: o.said.filter((l) => l.startsWith("intent ")).length,
  };
}

export default async function ({ open }) {
  const report = { pass: true, maps: {} };
  for (const map of ["lq_e1m1", "lq_e1m2"]) {
    const row = {};
    report.maps[map] = row;
    const cases = {
      door,
      health,
      cover,
      lead,
      ordered,
      follow: walk,
      alone: walk,
    };
    for (const [name, what] of Object.entries(cases)) {
      // each from a fresh map: what one does must not help the next
      const s = await open({
        base: "librequake",
        game: "companion",
        args: ["+coop", "1"],
        timeout: 600000,
      });
      await s.map(map);
      await s.cmd("god");
      await s.eval(setup);
      await s.eval(async () => {
        const o = globalThis.__init;
        // where the start has no room beside the player, he comes once they move
        for (let i = 0; i < 20 && o.grix() === null; i++) {
          const p = o.player.v.origin;
          const spot = o.around(p, 100, 400)[i * 3];
          if (spot !== undefined) o.place(o.player, spot);
          await o.run(2);
        }
      });
      try {
        row[name] = what === walk ?
          await s.eval(what, name === "alone") :
          await s.eval(what);
        if (what === walk) {
          // no more often brought back than when he only follows
          row[name].ok = row[name].why === undefined &&
            (name === "follow" ||
              (row[name].atArrival <= row.follow.atArrival &&
                row[name].end_gap < 400));
        }
      } catch (e) {
        row[name] = { ok: false, why: String(e.message ?? e) };
      }
      report.pass &&= row[name].ok;
      await s.close();
    }
  }
  return report;
}
