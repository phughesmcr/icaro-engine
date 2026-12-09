// deno task dev-run games/companion/check/proactive.js, with the companion
// game built into $ICARO_DATA/librequake/companion/ (README.md).
//
// What Grix says unasked (server/npc_tactics.ts, server/npc_speech.ts) on
// lq_e1m1 and lq_e1m2, with a model that never answers, so every line is the
// tactical layer's own. The steps are those of the proactive study:
// 1. a scripted player walks to the first monsters: each class is called once,
//    the first within a second of being seen;
// 2. its health set to 20: one warning, none again until it has been well;
// 3. many events at once: no more lines than the budget, the worst first;
// 4. "quiet": only danger calls;
// 6. all of it with the model dead, and a line to him changes none of that.
// The random jitter is seeded, so a run repeats.

async function setup(load) {
  const { sv, svs } = await load("src/core/server/server.ts");
  const { PR_GetString } = await load("src/core/progs/progs.ts");
  const { PR_GlobalStruct } = await load("src/core/progs/progs_state.ts");
  const { GetEdictFieldValue, ED_Free } = await load(
    "src/core/progs/pr_edict.ts",
  );
  const clock = await load("src/core/agent/agent_clock.ts");
  const { startNpc } = await load("server/npc_tactics.ts");
  const { SV_LinkEdict } = await load("src/core/server/world.ts");
  const nav = await load("src/core/nav.ts");
  const svnav = await load("src/core/server/sv_nav.ts");

  const o = { sv, svs, ms: 0, said: [], asked: 0 };
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const npc = startNpc("http://127.0.0.1:9/v1", "none", {
    now: () => o.ms,
    log: () => {},
    fetch: () => {
      o.asked++;
      return Promise.reject(new TypeError("no model"));
    },
  }, random);
  const step = npc.arbiter.step.bind(npc.arbiter);
  npc.arbiter.step = (now) => {
    const line = step(now);
    if (line !== null) {
      o.said.push({ ms: now, key: line.key, cls: line.cls, text: line.text });
    }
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
  const find = (cls) =>
    each().find((e) => PR_GetString(e.v.classname) === cls) ?? null;
  const player = svs.clients[0].edict;
  o.player = player;
  o.globals = PR_GlobalStruct;
  o.bark = (n) => {
    const grix = find("icaro_companion");
    const f = GetEdictFieldValue(grix, "comp_bark_id");
    grix._fieldAccessor.setFloat(f.ofs, n);
  };
  o.run = async (secs, until = null) => {
    for (let i = 0; i < secs * 72; i++) {
      const before = sv.time;
      clock.Agent_Tic();
      o.ms += (sv.time - before) * 1000;
      npc.step();
      if (until !== null && until()) return true;
      // the dead model's rejections are handled between frames
      if (i % 72 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return false;
  };

  // Step 1's walk: along the nav route to the exit, at player speed, until a
  // monster has been called
  o.walk = async () => {
    const g = svnav.SV_NavGraph();
    let exit = -1;
    for (let n = 0; n < g.node_count && exit < 0; n++) {
      if ((g.node_flags[n] & nav.NAV_NODE_EXIT) !== 0) exit = n;
    }
    const path = nav.Nav_FindPath(g, [...player.v.origin], [
      g.node_pos[exit * 3],
      g.node_pos[exit * 3 + 1],
      g.node_pos[exit * 3 + 2],
    ]);
    if (path === null) return { error: "no route to the exit" };
    // a shared buffer: his own pathfinding writes over it
    const pts = [];
    for (let i = 0; i < path.count; i++) {
      pts.push([0, 1, 2].map((k) => path.pos[i * 3 + k]));
    }
    let cur = [...player.v.origin], seg = 0, sight = null;
    const called = () => o.said.find((l) => l.key.startsWith("monster:"));
    const world = npc.tactics.world;
    for (let tic = 0; tic < 72 * 60 && called() === undefined; tic++) {
      let left = 320 / 72;
      while (left > 0 && seg < pts.length) {
        const p = pts[seg];
        const d = Math.hypot(p[0] - cur[0], p[1] - cur[1], p[2] - cur[2]);
        const f = d <= left ? 1 : left / d;
        cur = cur.map((c, k) => c + (p[k] - c) * f);
        left -= d * f;
        if (f === 1) seg++;
      }
      // while a monster is in sight, stand and look
      if (sight === null) {
        for (let k = 0; k < 3; k++) player.v.origin[k] = cur[k];
        player.v.velocity[0] =
          player.v.velocity[1] =
          player.v.velocity[2] =
            0;
        SV_LinkEdict(player, true);
      }
      await o.run(1 / 72);
      if (
        !world.facts()?.monsters.some((m) => m.seenBy !== 0 || m.seen)
      ) sight = null;
      else sight ??= o.ms;
    }
    const first = called();
    await o.run(30);
    const calls = o.said.filter((l) => l.key.startsWith("monster:"));
    return {
      called: first?.text ?? null,
      afterSightMs: first === undefined || sight === null ?
        null :
        Math.round(first.ms - sight),
      classes: calls.map((l) => l.key),
    };
  };
  // from here on, no monsters: each step makes its own events
  o.clear = () => {
    for (const e of each()) {
      if (PR_GetString(e.v.classname).startsWith("monster_")) ED_Free(e);
    }
  };
  o.since = (ms) => o.said.filter((l) => l.ms >= ms);
  globalThis.__pro = o;
}

async function health(load) {
  const o = globalThis.__pro;
  const p = o.player;
  o.clear();
  await o.run(70);
  const count = () => o.said.filter((l) => l.key.startsWith("health:")).length;
  const base = count();
  p.v.health = 20;
  await o.run(1);
  const first = count() - base;
  const line = o.said.at(-1)?.text;
  await o.run(10);
  const again = count() - base - first;
  p.v.health = 100;
  await o.run(12);
  p.v.health = 20;
  await o.run(1);
  const after = count() - base - first - again;
  p.v.health = 100;
  return { line, first, again, afterRecovery: after };
}

async function surge() {
  const o = globalThis.__pro;
  const p = o.player;
  await o.run(70);
  const from = o.ms;
  p.v.health = 10;
  o.globals().found_secrets += 1;
  p.v.items |= 131072;
  p.v.weapon = 1;
  p.v.ammo_shells = 0;
  o.bark(3);
  // and keep them coming
  for (let i = 0; i < 12; i++) {
    await o.run(4.9);
    p.v.health = i % 2 === 0 ? 100 : 10;
    o.globals().found_secrets += 1;
    o.bark(1 + (i % 3));
  }
  const lines = o.since(from).filter((l) => l.ms < from + 60000);
  p.v.health = 100;
  p.v.ammo_shells = 25;
  return {
    lines: lines.map((l) =>
      `${((l.ms - from) / 1000).toFixed(1)} ${l.key} ${l.text}`
    ),
    // what he says he is setting about is outside the budget of 4
    count: lines.filter((l) => l.key !== "intent").length,
    announced: lines.filter((l) => l.key === "intent").length,
    first: lines[0]?.key ?? null,
  };
}

async function quiet() {
  const o = globalThis.__pro;
  const p = o.player;
  const from = o.ms;
  await o.run(1);
  o.globals().found_secrets += 1;
  o.bark(3);
  p.v.ammo_shells = 0;
  await o.run(8);
  p.v.health = 20;
  await o.run(8);
  p.v.health = 100;
  const lines = o.since(from);
  return { lines: lines.map((l) => `${l.cls} ${l.text}`) };
}

export default async function ({ open }) {
  const report = { pass: true, maps: {} };
  for (const map of ["lq_e1m1", "lq_e1m2"]) {
    const s = await open({
      base: "librequake",
      game: "companion",
      args: ["+coop", "1"],
      timeout: 900000,
    });
    await s.map(map);
    await s.cmd("god");
    await s.step(72 * 2);
    await s.eval(setup);
    const walk = await s.eval(async () => await globalThis.__pro.walk());
    const hurt = await s.eval(health);
    const many = await s.eval(surge);
    await s.eval(async () => await globalThis.__pro.run(70));
    await s.cmd("say Grix, quiet");
    const hush = await s.eval(quiet);
    await s.cmd("say Grix, talk to me");
    const spoken = await s.eval(async () => {
      const o = globalThis.__pro;
      await o.run(2);
      const from = o.ms;
      o.globals().found_secrets += 1;
      await o.run(10);
      return { lines: o.since(from).map((l) => l.text), asked: o.asked };
    });
    const log = (await s.log()).map((l) => l.text ?? "");
    const pass = {
      1: walk.called !== null && walk.afterSightMs !== null &&
        walk.afterSightMs <= 1000 &&
        new Set(walk.classes).size === walk.classes.length,
      2: hurt.first === 1 && hurt.again === 0 && hurt.afterRecovery === 1,
      3: many.count > 0 && many.count <= 4 && many.announced <= 3 &&
        many.first === "health:player:0",
      4: hush.lines.length > 0 &&
        hush.lines.every((l) => l.startsWith("danger ")),
      6: spoken.lines.length > 0 && spoken.asked > 0 &&
        !log.some((t) => /Host_Error|runaway/.test(t)),
    };
    report.maps[map] = {
      pass,
      walk,
      hurt,
      surge: many,
      quiet: hush,
      talk: spoken,
    };
    if (Object.values(pass).includes(false)) report.pass = false;
    await s.close?.();
  }
  return report;
}
