// deno task dev-run games/companion/check/landmarks.js, with the companion game
// built with -DCOMPANION_STATS into $ICARO_DATA/librequake/companion/
// (README.md).
//
// The landmarks he can be sent to (server/npc_companion.ts) on lq_e1m1: the
// player stands on the floor beside the lift and looks at it, and the list
// the brain gives the model has the platform with where it is from them and
// whether they see it; a line that names it gets it ahead of everything else
// and the order takes; and he walks there from across the level and stops
// beside it. The same for the slime pit, which he swims to. A platform out of
// range, a "teleporter" where the map has none: the list has none.
// Passes when each holds.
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
  const out = await s.eval(async (load) => {
    const { sv } = await load("src/core/server/server.ts");
    const { PR_GetString } = await load("src/core/progs/progs.ts");
    const { Agent_Tic } = await load("src/core/agent/agent_clock.ts");
    const { SV_LinkEdict } = await load("src/core/server/world.ts");
    const svnav = await load("src/core/server/sv_nav.ts");
    const { NAV_NODE_MOVER } = await load("src/core/nav.ts");
    const { companionTargets, companionGoal } = await load(
      "server/npc_companion.ts",
    );
    const { orderTargets, wantedKinds } = await load("server/npc_brain.ts");
    const find = (cls) => {
      for (let i = 1; i < sv.num_edicts; i++) {
        const e = sv.edicts[i];
        if (!e.free && PR_GetString(e.v.classname) === cls) return e;
      }
      return null;
    };
    const player = find("player");
    const grix = find("icaro_companion");
    const plat = find("plat");
    const tok = (e) => `e:${sv.edicts.indexOf(e)}`;
    const put = (e, p) => {
      for (let k = 0; k < 3; k++) {
        e.v.origin[k] = p[k];
        e.v.velocity[k] = 0;
      }
      SV_LinkEdict(e, true);
    };
    const g = svnav.SV_NavGraph();
    const node = (i) => [
      g.node_pos[i * 3],
      g.node_pos[i * 3 + 1],
      g.node_pos[i * 3 + 2],
    ];
    const start = [...grix.v.origin];
    const c = [0, 1, 2].map((k) => (plat.v.absmin[k] + plat.v.absmax[k]) / 2);
    // the nearest floor node he can walk to from where he starts
    let best = -1;
    let bestD = 1e9;
    for (let i = 0; i < g.node_count; i++) {
      if ((g.node_flags[i] & NAV_NODE_MOVER) !== 0) continue;
      const p = node(i);
      const d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
      if (d < bestD && d > 200 && svnav.SV_NavCanReach(start, p, 796)) {
        best = i;
        bestD = d;
      }
    }
    const beside = node(best);
    put(player, beside);
    player.v.movetype = 0;
    const yaw = Math.atan2(c[1] - beside[1], c[0] - beside[0]) * 180 / Math.PI;
    player.v.v_angle[0] = 0;
    player.v.v_angle[1] = yaw;
    put(grix, beside);
    const line = (w) =>
      companionTargets(grix, player, tok, (x) => x, w).filter((t) =>
        t.kind === "landmark"
      );
    const said = "go to the lift";
    const wanted = wantedKinds(said);
    const listed = line(wanted);
    const ordered = orderTargets(
      companionTargets(grix, player, tok, (x) => x, wanted),
      said,
    ).filter((t) => t.kind !== "player")[0];
    const p1 = listed.find((t) => t.landmark === "plat");
    const res = {
      wanted,
      plat: p1 === undefined ? null : p1.description,
      first: ordered === undefined ? null : ordered.id,
      noTeleporter: line(["teleport"]).every((t) => t.landmark !== "teleport"),
    };
    // he walks there from where he started
    // the player is elsewhere (not on top of him), and he is ordered at once,
    // before a follow can catch him up to them
    put(grix, start);
    res.ordered = p1 !== undefined && companionGoal(grix, p1.token, tok);
    let reached = null;
    for (let t = 0; t < 72 * 40 && res.ordered; t++) {
      Agent_Tic();
      const d = Math.hypot(
        grix.v.origin[0] - c[0],
        grix.v.origin[1] - c[1],
        grix.v.origin[2] - c[2],
      );
      if (reached === null && d <= 420) reached = Math.round(t / 72);
    }
    res.reachedS = reached;
    res.endDist = Math.round(Math.hypot(
      grix.v.origin[0] - c[0],
      grix.v.origin[1] - c[1],
      grix.v.origin[2] - c[2],
    ));
    // the slime pit, from the bank above it
    put(grix, [352, 608, 24]);
    const pit = companionTargets(grix, player, tok, (x) => x, ["slime"])
      .find((t) => t.landmark === "slime");
    res.pit = pit === undefined ? null : pit.description;
    res.pitOrdered = pit !== undefined && companionGoal(grix, pit.token, tok);
    const at = pit === undefined ? null : pit.token.split(":")[2].split(",")
      .map(Number);
    let near = 1e9;
    for (let t = 0; t < 72 * 20 && res.pitOrdered; t++) {
      Agent_Tic();
      near = Math.min(
        near,
        Math.hypot(
          grix.v.origin[0] - at[0],
          grix.v.origin[1] - at[1],
          grix.v.origin[2] - at[2],
        ),
      );
    }
    res.pitNearest = Math.round(near);
    res.pitHealth = Math.round(grix.v.health);
    return res;
  });
  await s.close();
  const pass = out.wanted[0] === "plat" && out.plat !== null &&
    /ahead of you/.test(out.plat) && out.first === "plat_1" &&
    out.noTeleporter && out.ordered && out.reachedS !== null &&
    out.endDist <= 520 &&
    out.pit !== null && out.pitOrdered && out.pitNearest <= 150 &&
    out.pitHealth > 0;
  return { pass, ...out };
}
