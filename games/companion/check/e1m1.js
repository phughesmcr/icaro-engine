// deno task dev-run games/companion/check/e1m1.js, with the companion game built
// with -DCOMPANION_STATS into $ICARO_DATA/librequake/companion/ (README.md).
//
// A scripted player (god, notarget) walks the nav graph's full route from the
// start of lq_e1m1 to its exit at player speed (320 units a second), every tic
// of game time: the script places it, as nothing here presses a key. (The
// agent's own goto can't finish this map: it stalls in a pit at 896,-351,-8, with
// or without a companion.) The route uses every link kind, so it goes through
// doors, plats and teleporters the companion may not use; he has to follow, or
// be brought back. Reported: whether the player and he reached the exit, the
// longest time he stood still while the player was beyond his resume range
// (measured in QuakeC from positions, companion.qc), and how often he was
// brought back.
export default async function ({ open }) {
  const s = await open({
    base: "librequake",
    game: "companion",
    args: ["+coop", "1"],
    timeout: 900000,
  });
  await s.map("lq_e1m1");
  await s.cmd("god");
  await s.cmd("notarget");
  return await s.eval(async (load) => {
    const { sv } = await load("src/core/server/server.ts");
    const { PR_GetString } = await load("src/core/progs/progs.ts");
    const { GetEdictFieldValue } = await load("src/core/progs/pr_edict.ts");
    const { Agent_Tic } = await load("src/core/agent/agent_clock.ts");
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
    const stat = (name) => {
      const f = GetEdictFieldValue(grix, name);
      return f === null ? null : f.accessor.getFloat(f.ofs);
    };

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
    const path = nav.Nav_FindPath(g, player.v.origin, exitPos);
    if (path === null) return { error: "no route from the start to the exit" };
    const pts = [];
    for (let i = 0; i < path.count; i++) {
      pts.push([path.pos[i * 3], path.pos[i * 3 + 1], path.pos[i * 3 + 2]]);
    }

    const SPEED = 320 / 72;
    let seg = 0;
    let tics = 0;
    const marks = [];
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const place = (p) => {
      const o = player.v.origin;
      o[0] = p[0];
      o[1] = p[1];
      o[2] = p[2];
      player.v.velocity[0] = player.v.velocity[1] = player.v.velocity[2] = 0;
      SV_LinkEdict(player, true);
    };
    let cur = [...player.v.origin];
    let doneAt = null;
    let maxGap = 0;
    while (tics < 72 * 600) {
      if (seg < pts.length) {
        let left = SPEED;
        while (left > 0 && seg < pts.length) {
          const d = dist(cur, pts[seg]);
          if (d <= left) {
            cur = [...pts[seg]];
            left -= d;
            seg++;
          } else {
            const k = left / d;
            cur = [
              cur[0] + (pts[seg][0] - cur[0]) * k,
              cur[1] + (pts[seg][1] - cur[1]) * k,
              cur[2] + (pts[seg][2] - cur[2]) * k,
            ];
            left = 0;
          }
        }
        place(cur);
      } else if (doneAt === null) doneAt = tics;
      Agent_Tic();
      tics++;
      if (tics % 36 === 0) {
        const c = grix.v.origin;
        const gap = Math.hypot(c[0] - cur[0], c[1] - cur[1], c[2] - cur[2]);
        if (gap > maxGap) maxGap = gap;
        if (tics % 360 === 0) {
          marks.push(
            `${tics / 72}s player ${cur.map(Math.round)} grix ${
              [...c].map(Math.round)
            } gap ${Math.round(gap)} still ${stat("comp_still").toFixed(1)}`,
          );
        }
      }
      if (doneAt !== null && tics - doneAt > 72 * 15) break;
    }
    const c = grix.v.origin;
    return {
      route_nodes: pts.length,
      route_cost: Math.round(path.cost),
      player_arrived_s: doneAt === null ? null : Math.round(doneAt / 72),
      grix_to_player_at_end: Math.round(dist([...c], cur)),
      grix_to_exit: Math.round(dist([...c], exitPos)),
      max_gap: Math.round(maxGap),
      still_max_s: Number(stat("comp_still_max").toFixed(1)),
      catchups: stat("comp_teleports"),
      nav_build_ms: Math.round(svnav.SV_NavBuildMs()),
      marks,
    };
  });
}
