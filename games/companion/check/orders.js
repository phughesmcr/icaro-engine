// deno task dev-run games/companion/check/orders.js, with the companion game
// built with -DCOMPANION_STATS into $ICARO_DATA/librequake/companion/
// (README.md).
//
// The orders of phase 3 end to end on lq_e1m2: the real brain
// (server/npc_brain.ts, started with startNpcBrain) in the headless engine,
// the player's lines typed with the `say` command, Grix's answers read from
// the console. The engine has no network, so the model is a stand-in fetch:
// by default an oracle that answers each request as a good model would; with
// `build/orders_replies.json` (an array of the model's reply
// strings, one per request, in order) it replays what a real model said.
// `build/orders_requests.json` gets every request the brain made, for sending to a
// real model (README.md).
//
// Reported per step: what the player said, what he did, and whether it held:
// "follow me" (he comes along a walk of the route), "hold here" (he stays
// while the player walks on), "follow me" again (he comes back), "go to the
// door" (he arrives and holds there), "kill the ogre" with a nearer soldier
// in sight (the ogre dies first), and a dead model (he still follows and
// fights).
const HERE = new URL("./", import.meta.url);

async function readReplies() {
  try {
    return JSON.parse(
      await Deno.readTextFile(new URL("../build/orders_replies.json", HERE)),
    );
  } catch {
    return null;
  }
}

async function setupBrain(load, arg) {
  const { sv, svs } = await load("src/core/server/server.ts");
  const { PR_GetString } = await load("src/core/progs/progs.ts");
  const { GetEdictFieldValue } = await load("src/core/progs/pr_edict.ts");
  const { Agent_Tic } = await load("src/core/agent/agent_clock.ts");
  const { startNpcBrain } = await load("server/npc_brain.ts");
  const { SV_LinkEdict, SV_Move, MOVE_NOMONSTERS } = await load(
    "src/core/server/world.ts",
  );
  const nav = await load("src/core/nav.ts");
  const svnav = await load("src/core/server/sv_nav.ts");
  const find = (cls) => {
    for (let i = 1; i < sv.num_edicts; i++) {
      const e = sv.edicts[i];
      if (!e.free && PR_GetString(e.v.classname) === cls) return e;
    }
    return null;
  };
  const o = {
    sv,
    svs,
    PR_GetString,
    Agent_Tic,
    SV_LinkEdict,
    nav,
    svnav,
    find,
    player: find("player"),
    requests: [],
    dead: arg.dead,
    replay: arg.replies,
    cursor: 0,
  };
  // he joins when there is room beside the player, which may be a moment
  let grix = null;
  Object.defineProperty(o, "grix", {
    get: () => (grix ??= find("icaro_companion")),
  });
  o.f = (name) => {
    const f = GetEdictFieldValue(o.grix, name);
    return f === null ? null : f.accessor.getFloat(f.ofs);
  };
  o.fv = (name) => {
    const f = GetEdictFieldValue(o.grix, name);
    return f === null ?
      null :
      [0, 1, 2].map((k) => Math.round(f.accessor.getFloat(f.ofs + k)));
  };
  o.fent = (name) => {
    const f = GetEdictFieldValue(o.grix, name);
    return f === null ? 0 : f.accessor.getInt32(f.ofs);
  };
  o.dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  o.place = (p) => {
    const v = o.player.v;
    v.origin[0] = p[0];
    v.origin[1] = p[1];
    v.origin[2] = p[2];
    v.velocity[0] = v.velocity[1] = v.velocity[2] = 0;
    SV_LinkEdict(o.player, true);
  };
  const eyeA = new Float32Array(3), eyeB = new Float32Array(3);
  const los = (a, b) => {
    eyeA.set(a);
    eyeB.set(b);
    const zero = new Float32Array(3);
    return SV_Move(eyeA, zero, zero, eyeB, MOVE_NOMONSTERS, null).fraction >
      0.98;
  };
  o.mid = (e) => [0, 1, 2].map((k) => (e.v.absmin[k] + e.v.absmax[k]) / 2);
  /** The node at `dmin`..`dmax` from `center` that has a clear line to it */
  o.pickNode = (center, dmin, dmax, ok) => {
    const g = svnav.SV_NavGraph();
    let best = null;
    let bd = 1e9;
    for (let n = 0; n < g.node_count; n++) {
      const p = [
        g.node_pos[n * 3],
        g.node_pos[n * 3 + 1],
        g.node_pos[n * 3 + 2],
      ];
      const d = o.dist(p, center);
      if (d < dmin || d > dmax) continue;
      if (!los([p[0], p[1], p[2] + 24], center)) continue;
      if (ok !== undefined && !ok(p)) continue;
      const score = Math.abs(d - (dmin + dmax) / 2);
      if (score < bd) {
        bd = score;
        best = p;
      }
    }
    return best;
  };
  o.putAt = (e, p) => {
    const v = e.v;
    v.origin[0] = p[0];
    v.origin[1] = p[1];
    v.origin[2] = p[2] + 1;
    v.velocity[0] = v.velocity[1] = v.velocity[2] = 0;
    SV_LinkEdict(e, true);
  };
  o.monsters = (cls) => {
    const out = [];
    for (let i = 1; i < sv.num_edicts; i++) {
      const e = sv.edicts[i];
      if (!e.free && e.v.health > 0 && PR_GetString(e.v.classname) === cls) {
        out.push(e);
      }
    }
    return out;
  };
  o.notarget = (on) => {
    o.player.v.flags = on ? o.player.v.flags | 128 : o.player.v.flags & ~128;
  };
  // the stand-in model: the oracle, or the replies of a real one
  o.oracle = (user) => {
    const lines = user.split("\n");
    const said = lines.filter((l) => l.startsWith("NEW ")).map((l) => l)
      .join(" ");
    const id = (re) => {
      for (const l of lines) {
        const m = l.match(re);
        if (m !== null) return m[1];
      }
      return null;
    };
    let goal = null;
    let say = "Right.";
    if (/follow me|come with me/i.test(said)) {
      goal = id(/^- (follow_player_\d+) /);
      say = "Behind you.";
    } else if (/hold here/i.test(said)) {
      goal = "stay";
      say = "Holding.";
    } else if (/go to the door/i.test(said)) {
      goal = id(/^- (door_1) /);
      say = "On my way.";
    } else if (/kill the ogre/i.test(said)) {
      goal = id(/^- (monster_\d+) \("ogre"\)/);
      say = "Ogre. Easy.";
    } else if (/arrived at|could not reach/.test(user)) say = "Here.";
    return JSON.stringify({ goal, say, use: false });
  };
  o.fetch = (_url, init) => {
    const body = JSON.parse(init.body);
    o.requests.push({
      n: o.requests.length + 1,
      at: Math.round(sv.time),
      body,
    });
    if (o.dead) return Promise.reject(new Error("connection refused"));
    const content = o.replay !== null && o.replay[o.cursor] !== undefined ?
      o.replay[o.cursor] :
      o.oracle(body.messages[1].content);
    o.cursor++;
    return Promise.resolve(
      new Response(
        JSON.stringify({ choices: [{ message: { content } }] }),
      ),
    );
  };
  o.brain = startNpcBrain("http://model.invalid/v1", "stand-in", {
    fetch: (u, i) => o.fetch(u, i),
    now: () => sv.time * 1000,
    stepMs: 0,
    log: (m) => (o.logs ??= []).push(m),
  });
  o.logs = [];
  // n tics of game time, the brain stepped after each
  o.tick = async (n) => {
    for (let i = 0; i < n; i++) {
      Agent_Tic();
      o.brain.step();
      for (let k = 0; k < 4; k++) await null;
    }
  };
  o.settle = async (secs = 8) => {
    for (let i = 0; i < secs * 72 && (i < 5 || o.brain.busy); i++) {
      await o.tick(1);
    }
  };
  globalThis.__orders = o;
  // the route from the start to the exit, for the player to walk
  {
    const g = svnav.SV_NavGraph();
    let exit = -1;
    for (let n = 0; n < g.node_count; n++) {
      if ((g.node_flags[n] & nav.NAV_NODE_EXIT) !== 0) {
        exit = n;
        break;
      }
    }
    const dest = [
      g.node_pos[exit * 3],
      g.node_pos[exit * 3 + 1],
      g.node_pos[exit * 3 + 2],
    ];
    const path = nav.Nav_FindPath(g, o.player.v.origin, dest);
    o.pts = [];
    for (let i = 0; i < path.count; i++) {
      o.pts.push([path.pos[i * 3], path.pos[i * 3 + 1], path.pos[i * 3 + 2]]);
    }
    o.seg = 0;
    o.cur = [...o.player.v.origin];
  }
  return {
    player: [...o.player.v.origin].map(Math.round),
    route_nodes: o.pts.length,
    client: svs.clients[0].name,
  };
}

function walkOn(s, secs) {
  return s.eval(async (_load, a) => {
    const o = globalThis.__orders;
    const SPEED = 320 / 72;
    for (let t = 0; t < a.secs * 72; t++) {
      let left = SPEED;
      while (left > 0 && o.seg < o.pts.length) {
        const d = o.dist(o.cur, o.pts[o.seg]);
        if (d <= left) {
          o.cur = [...o.pts[o.seg]];
          left -= d;
          o.seg++;
        } else {
          const k = left / d;
          o.cur = o.cur.map((v, i) => v + (o.pts[o.seg][i] - v) * k);
          left = 0;
        }
      }
      o.place(o.cur);
      await o.tick(1);
    }
    return { seg: o.seg, of: o.pts.length };
  }, { secs });
}

export default async function ({ open }) {
  const replies = await readReplies();
  const s = await open({
    base: "librequake",
    game: "companion",
    args: ["+coop", "1"],
    timeout: 900000,
  });
  await s.map("lq_e1m2");
  await s.cmd("god");
  const setup = await s.eval(setupBrain, { replies, dead: false });

  const report = { setup, steps: [] };
  const say = async (text, secs) => {
    await s.cmd(`say ${text}`);
    return await s.eval(async (_load, a) => {
      const o = globalThis.__orders;
      await o.settle(a.secs);
      return { requests: o.requests.length };
    }, { secs });
  };
  const state = () =>
    s.eval(() => {
      const o = globalThis.__orders;
      const g = o.grix.v.origin;
      return {
        t: Math.round(o.sv.time),
        mode: o.f("comp_mode"),
        order: o.f("comp_order"),
        grix: [...g].map(Math.round),
        to_player: Math.round(o.dist([...g], [...o.player.v.origin])),
        health: o.grix.v.health,
        teleports: o.f("comp_teleports"),
        requests: o.requests.length,
        replies: o.cursor,
        npc_arrived: o.f("npc_arrived"),
        post: o.fv("comp_post"),
        lost: Math.round(o.f("comp_lost") * 10) / 10,
      };
    });

  // 1. he joins once there is room (the start is a closet), and the player
  // asks him to follow, then walks the route
  await s.eval(() => globalThis.__orders.notarget(true));
  const walk = (secs) => walkOn(s, secs);
  const joined = await walk(4);
  await s.eval(async () => await globalThis.__orders.tick(72 * 3));
  await say("Grix, follow me", 6);
  const before = await state();
  const w1 = await walk(12);
  const afterFollow = await state();
  report.steps.push({
    step: "follow me, then the player walks 12 s of the route",
    joined,
    before,
    walk: w1,
    after: afterFollow,
    ok: afterFollow.mode === 0 && afterFollow.to_player < 500,
  });

  // 2. hold here, the player walks on
  await say("Grix, hold here", 6);
  const held = await state();
  const w2 = await walk(12);
  const afterHold = await state();
  const drift = Math.hypot(
    afterHold.grix[0] - held.grix[0],
    afterHold.grix[1] - held.grix[1],
  );
  report.steps.push({
    step: "hold here, the player walks 12 s further",
    held,
    walk: w2,
    after: afterHold,
    grix_drift: Math.round(drift),
    ok: held.mode === 1 && afterHold.mode === 1 && drift < 100 &&
      afterHold.to_player > 400,
  });

  // 3. follow me again: he comes to the player
  await say("Grix, follow me", 6);
  await s.eval(async () => await globalThis.__orders.tick(72 * 40));
  const back = await state();
  report.steps.push({
    step: "follow me again, the player stands still 40 s",
    after: back,
    ok: back.mode === 0 && back.to_player < 250,
  });

  // 4. go to the door: he arrives, and holds there
  // (the player and he first move to a spot in sight of a door, 400 away)
  const door = await s.eval(() => {
    const o = globalThis.__orders;
    o.brain.opts.minGapMs = 0;
    let best = null;
    for (let i = 1; i < o.sv.num_edicts; i++) {
      const e = o.sv.edicts[i];
      if (e.free || o.PR_GetString(e.v.classname) !== "door") continue;
      const dc = o.mid(e);
      const at = o.pickNode(dc, 300, 500);
      if (at !== null) {
        best = { at, dc };
        break;
      }
    }
    o.place(best.at);
    o.putAt(o.grix, [best.at[0] - 40, best.at[1], best.at[2]]);
    // hurt in the fights before, he can die on the way
    o.grix.v.health = 150;
    o.cur = [...best.at];
    return { player: best.at.map(Math.round), door: best.dc.map(Math.round) };
  });
  await say("Grix, go to the door", 6);
  const going = await state();
  await s.eval(async () => await globalThis.__orders.tick(72 * 60));
  const arrived = await state();
  const goal = await s.eval(() => {
    const o = globalThis.__orders;
    const r = o.requests.at(-1);
    return {
      requests: o.requests.length,
      last_reason: r.body.messages[1].content.split("\n")[0],
    };
  });
  report.steps.push({
    step: "go to the door",
    door,
    going,
    after: arrived,
    last_request: goal,
    ok: arrived.mode === 1 && /arrived at/.test(
      goal.last_reason,
    ),
  });

  // 5. kill the ogre, a nearer soldier in sight
  await s.eval(() => globalThis.__orders.notarget(false));
  // killed on the way here, he lies 15 s before he is back to take an order
  await s.eval(async () => {
    const o = globalThis.__orders;
    for (let t = 0; t < 72 * 40 && o.f("comp_dead"); t++) await o.tick(1);
  });
  const arena = await s.eval(() => {
    const o = globalThis.__orders;
    const ogre = o.monsters("monster_ogre")[0];
    const oc = o.mid(ogre);
    // the player 450 units from the ogre in sight of it, Grix beside them,
    // and a soldier brought to 250 units from Grix in sight of both
    const at = o.pickNode(oc, 350, 550);
    o.place(at);
    o.putAt(o.grix, [at[0] - 40, at[1], at[2]]);
    o.grix.v.health = 150;
    const soldier = o.monsters("monster_army").find((e) => e !== ogre);
    const sp = o.pickNode(at, 200, 300, (p) => o.dist(p, oc) > 150);
    o.putAt(soldier, sp);
    o.ogre = ogre;
    o.soldier = soldier;
    o.cur = [...at];
    return {
      player: at.map(Math.round),
      ogre: oc.map(Math.round),
      ogre_dist: Math.round(o.dist(at, oc)),
      soldier_dist: Math.round(o.dist(sp, at)),
      ogre_health: ogre.v.health,
      soldier_health: soldier.v.health,
    };
  });
  await say("Grix, kill the ogre", 6);
  const order = await state();
  const fight = await s.eval(async () => {
    const o = globalThis.__orders;
    let ogreDied = null;
    let soldierDied = null;
    for (let t = 0; t < 72 * 130; t++) {
      await o.tick(1);
      if (ogreDied === null && o.ogre.v.health <= 0) ogreDied = t / 72;
      if (soldierDied === null && o.soldier.v.health <= 0) soldierDied = t / 72;
      if (ogreDied !== null && t / 72 > ogreDied + 6) break;
    }
    return {
      ogre_died_s: ogreDied === null ? null : Math.round(ogreDied),
      soldier_died_s: soldierDied === null ? null : Math.round(soldierDied),
      soldier_health: o.soldier.v.health,
      grix_health: o.grix.v.health,
      revives: o.f("comp_revives"),
      deaths: o.f("comp_deaths"),
      mode: o.f("comp_mode"),
      enemy: o.fent("comp_enemy"),
    };
  });
  report.steps.push({
    step: "kill the ogre, a nearer soldier in sight",
    arena,
    order,
    fight,
    ok: fight.ogre_died_s !== null &&
      (fight.soldier_died_s === null ||
        fight.soldier_died_s > fight.ogre_died_s),
  });

  // 6. the model is down (a fresh game): he still follows and fights
  const requests = await s.eval(() => globalThis.__orders.requests);
  report.requests = requests.length;
  report.logs = await s.eval(() => globalThis.__orders.logs);
  report.said = (await s.log()).filter((l) => /^Grix:/.test(l.text)).map((
    l,
  ) => l.text);
  await Deno.writeTextFile(
    new URL("../build/orders_requests.json", HERE),
    JSON.stringify(requests.map((r) => r.body)),
  );
  await s.close();

  const d = await open({
    base: "librequake",
    game: "companion",
    args: ["+coop", "1"],
    timeout: 900000,
  });
  await d.map("lq_e1m2");
  await d.cmd("god");
  await d.eval(setupBrain, { replies: null, dead: true });
  await d.eval(() => globalThis.__orders.notarget(true));
  await walkOn(d, 6);
  await d.eval(async () => await globalThis.__orders.tick(72 * 3));
  await d.cmd("say Grix, hold here");
  const asked = await d.eval(async () => {
    const o = globalThis.__orders;
    await o.settle(6);
    return { requests: o.requests.length, logs: o.logs.slice(-1) };
  });
  const fought = await d.eval(async () => {
    const o = globalThis.__orders;
    o.notarget(false);
    const soldier = o.monsters("monster_army")[0];
    const at = o.pickNode(o.mid(soldier), 250, 400);
    o.place(at);
    o.putAt(o.grix, [at[0] - 40, at[1], at[2]]);
    o.cur = [...at];
    let died = null;
    for (let t = 0; t < 72 * 60 && died === null; t++) {
      await o.tick(1);
      if (soldier.v.health <= 0) died = t / 72;
    }
    return { soldier_died_s: died === null ? null : Math.round(died) };
  });
  await d.eval(() => globalThis.__orders.notarget(true));
  const walked = await walkOn(d, 14);
  await d.eval(async () => await globalThis.__orders.tick(72 * 40));
  const deadEnd = await d.eval(() => {
    const o = globalThis.__orders;
    return {
      mode: o.f("comp_mode"),
      to_player: Math.round(
        o.dist([...o.grix.v.origin], [...o.player.v.origin]),
      ),
    };
  });
  report.steps.push({
    step: "model down: he still follows and fights",
    asked,
    fought,
    walked,
    after: deadEnd,
    ok: asked.requests > 0 && fought.soldier_died_s !== null &&
      deadEnd.mode === 0 && deadEnd.to_player < 250,
  });
  await d.close();
  return report;
}
