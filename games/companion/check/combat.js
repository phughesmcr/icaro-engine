// deno task dev-run games/companion/check/combat.js, with the companion game
// built with -DCOMPANION_STATS into $ICARO_DATA/librequake/companion/
// (README.md).
//
// A scripted player (god mode, seen by monsters) walks the nav route from the
// start of lq_e1m1 along the route to the exit until a monster on its level (within
// 64 units of its height) is within 250 units: the first room is that monster and those on its level (within 100 units
// of its height) and 450 units of it. The
// player stands there for up to four minutes. Reported: which of those monsters died, what
// Grix's own attacks killed, his lowest health, how often he died and came
// back, the lowest health the player had, and a probe of every kind of friendly
// fire (companion.qc, comp_probe): none may cost either of them health.
export default async function ({ open }) {
  const s = await open({
    base: "librequake",
    game: "companion",
    args: ["+coop", "1"],
    timeout: 900000,
  });
  await s.map("lq_e1m1");
  await s.cmd("god");
  const report = await s.eval(async (load) => {
    const { sv } = await load("src/core/server/server.ts");
    const { PR_GetString } = await load("src/core/progs/progs.ts");
    const { GetEdictFieldValue } = await load("src/core/progs/pr_edict.ts");
    const clock = await load("src/core/agent/agent_clock.ts");
    // his barks are said by server/npc_tactics.ts, which needs no model here
    const { startNpc } = await load("server/npc_tactics.ts");
    const npc = startNpc(null, "", { now: () => sv.time * 1000 });
    // the lines the arbiter said of QuakeC's own, through comp_bark_id
    const barked = [];
    const say = npc.arbiter.step.bind(npc.arbiter);
    npc.arbiter.step = (now) => {
      const line = say(now);
      if (line !== null && ["kill", "back", "selfHurt"].includes(line.key)) {
        barked.push(line.key);
      }
      return line;
    };
    const Agent_Tic = () => {
      clock.Agent_Tic();
      npc.step();
    };
    const nav = await load("src/core/nav.ts");
    const svnav = await load("src/core/server/sv_nav.ts");
    const { SV_LinkEdict } = await load("src/core/server/world.ts");
    const find = (cls) => {
      for (let i = 1; i < sv.num_edicts; i++) {
        const e = sv.edicts[i];
        if (!e.free && PR_GetString(e.v.classname) === cls) return e;
      }
      return null;
    };
    const player = find("player");
    const grix = find("icaro_companion");
    const getf = (name) => {
      const f = GetEdictFieldValue(grix, name);
      return f === null ? null : f.accessor.getFloat(f.ofs);
    };
    const setf = (name, v) => {
      const f = GetEdictFieldValue(grix, name);
      f.accessor.setFloat(f.ofs, v);
    };
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    // the route from the start to the exit, up to the first waypoint with a
    // monster within 250 units: that monster, and those on its level within
    // 450 units of it, are the first room
    const monsters = [];
    for (let i = 1; i < sv.num_edicts; i++) {
      const e = sv.edicts[i];
      if (!e.free && PR_GetString(e.v.classname).startsWith("monster_")) {
        monsters.push(e);
      }
    }
    const start = [...player.v.origin];
    const g = svnav.SV_NavGraph();
    let exit = -1;
    for (let n = 0; n < g.node_count; n++) {
      if ((g.node_flags[n] & nav.NAV_NODE_EXIT) !== 0) {
        exit = n;
        break;
      }
    }
    const exitPos = [
      g.node_pos[exit * 3],
      g.node_pos[exit * 3 + 1],
      g.node_pos[exit * 3 + 2],
    ];
    const path = nav.Nav_FindPath(g, start, exitPos);
    if (path === null) return { error: "no route to the exit" };
    const pts = [];
    let anchor = null;
    for (let i = 0; i < path.count && anchor === null; i++) {
      const p = [path.pos[i * 3], path.pos[i * 3 + 1], path.pos[i * 3 + 2]];
      pts.push(p);
      for (const m of monsters) {
        if (
          Math.abs(m.v.origin[2] - p[2]) <= 64 && dist(m.v.origin, p) <= 250
        ) {
          anchor = [...m.v.origin];
          break;
        }
      }
    }
    if (anchor === null) return { error: "no monster beside the route" };
    const room = monsters.filter((m) =>
      dist(m.v.origin, anchor) <= 450 &&
      Math.abs(m.v.origin[2] - anchor[2]) <= 100
    );
    const roomInfo = room.map((m) =>
      `${PR_GetString(m.v.classname)} ${
        [...m.v.origin].map(Math.round)
      } hp${m.v.health}`
    );

    const SPEED = 320 / 72;
    let seg = 0, tics = 0, cur = [...start], arrived = null;
    let minGrix = 1e9, minPlayer = 1e9;
    const place = (p) => {
      const o = player.v.origin;
      o[0] = p[0];
      o[1] = p[1];
      o[2] = p[2];
      player.v.velocity[0] = player.v.velocity[1] = player.v.velocity[2] = 0;
      SV_LinkEdict(player, true);
    };
    const events = [];
    let lastDead = 0;
    const alive = () => room.filter((m) => m.v.health > 0).length;
    while (tics < 72 * 240) {
      if (arrived === null) {
        let left = SPEED;
        while (left > 0 && seg < pts.length) {
          const d = dist(cur, pts[seg]);
          if (d <= left) {
            cur = [...pts[seg]];
            left -= d;
            seg++;
          } else {
            const k = left / d;
            cur = cur.map((c, i) => c + (pts[seg][i] - c) * k);
            left = 0;
          }
        }
        place(cur);
        if (seg >= pts.length) arrived = tics;
      }
      Agent_Tic();
      tics++;
      minGrix = Math.min(minGrix, getf("comp_dead") ? minGrix : grix.v.health);
      minPlayer = Math.min(minPlayer, player.v.health);
      if (tics % 360 === 0) {
        events.push(
          `${tics / 72}s player ${cur.map(Math.round)} grix ${
            [...grix.v.origin].map(Math.round)
          } hp ${Math.round(grix.v.health)}`,
        );
      }
      const dead = room.length - alive();
      if (dead !== lastDead) {
        events.push(
          `${(tics / 72).toFixed(1)}s ${dead}/${room.length} dead, grix hp ${
            Math.round(grix.v.health)
          }`,
        );
        lastDead = dead;
      }
      if (arrived !== null && alive() === 0 && tics - arrived > 72 * 5) break;
    }
    // every kind of friendly fire, with the player 60 units from him, from the
    // side that has a clear line (a blast needs one), the player being the
    // second of a 60-unit step each way
    const probe = { runs: [], cost_nobody_health: true, hits_turned_away: 0 };
    const o = [...grix.v.origin];
    for (const [dx, dy] of [[60, 0], [-60, 0], [0, 60], [0, -60]]) {
      place([o[0] + dx, o[1] + dy, o[2]]);
      for (let i = 0; i < 4; i++) Agent_Tic();
      const ph = player.v.health, gh = grix.v.health;
      setf("comp_probe_req", 1);
      for (let i = 0; i < 20; i++) Agent_Tic();
      const turned = getf("comp_probe_blocked");
      probe.runs.push(`${dx},${dy}: ${turned} turned away`);
      probe.cost_nobody_health = probe.cost_nobody_health &&
        getf("comp_probe_ok") === 1 && player.v.health === ph;
      probe.hits_turned_away = Math.max(probe.hits_turned_away, turned);
      if (turned >= 4) break;
    }
    probe.grix_health = Math.round(grix.v.health);
    probe.player_health = Math.round(player.v.health);
    // he dies, lies there, and is back beside the player 15 seconds later
    setf("comp_kill_req", 1);
    for (let i = 0; i < 20; i++) Agent_Tic();
    const died = {
      dead: getf("comp_dead") === 1,
      health: Math.round(grix.v.health),
    };
    let backAfter = null;
    for (let t = 0; t < 72 * 25 && backAfter === null; t++) {
      Agent_Tic();
      if (getf("comp_dead") === 0) {
        backAfter = Math.round((t + 20) / 72 * 10) / 10;
      }
    }
    for (let i = 0; i < 10; i++) Agent_Tic();
    const back = {
      after_s: backAfter,
      health: Math.round(grix.v.health),
      from_player: Math.round(dist([...grix.v.origin], [...player.v.origin])),
      solid: grix.v.solid,
    };
    return {
      room: roomInfo,
      player_reached_room_s: arrived === null ? null : Math.round(arrived / 72),
      room_dead: room.length - alive(),
      room_total: room.length,
      events,
      grix_kills: getf("comp_kills"),
      grix_min_health: Math.round(minGrix),
      grix_deaths: getf("comp_deaths"),
      grix_revives: getf("comp_revives"),
      player_min_health: Math.round(minPlayer),
      friendly_hits_turned_away: getf("comp_friendly"),
      probe,
      died,
      back,
      grix_hp_now: Math.round(grix.v.health),
      barked,
      // QuakeC's own were said by the arbiter
      bark_said: barked.length > 0,
      seconds: Math.round(tics / 72),
      killed: monsters.filter((m) => m.v.health <= 0).map((m) =>
        PR_GetString(m.v.classname) + " " + [...m.v.origin].map(Math.round)
      ),
      where: {
        player: [...player.v.origin].map(Math.round),
        grix: [...grix.v.origin].map(Math.round),
        room: room.map((m) =>
          [...m.v.origin].map(Math.round).join(",") + " hp" + m.v.health
        ),
      },
    };
  });
  const log = JSON.parse(JSON.stringify(await s.log()));
  const entries = Array.isArray(log) ? log : [];
  report.errors = entries.map((e) => e.text ?? "").filter((t) =>
    /Host_Error|runaway/.test(t)
  ).slice(0, 5);
  report.barks = entries.map((e) => e.text ?? "").filter((t) =>
    t.startsWith("Grix: ")
  );
  return report;
}
