// deno task dev-run games/companion/check/terrain.js, with the companion game
// built with -DCOMPANION_STATS into $ICARO_DATA/librequake/companion/
// (README.md).
//
// Drops and water: the player stands still (never moves) and Grix starts
// elsewhere, on the far side of a drop, or above or in water. Each case says
// where he started, where the player is, and passes when, within 20 seconds,
// he ends within 150 units of the player and within 64 of his height (a body
// is 56 tall) without the catch-up teleport
// bringing him (the teleport is the fallback, and would hide a failure).
// A case with `catchup` is the fallback itself: the player is somewhere the
// graph has no walking way to and no player sees him, so he is stuck, and he
// passes when the catch-up brought him within 640 units of the player
// (nav_spot is 160 to 480 from them).
// Drops: the engine's walk graph has drop links, and a step of more than 18
// units is out of walkmove's reach, so he goes off the ledge (comp_think).
// Water: he swims along the graph's water links, straight at the next
// waypoint (straight up a shaft first, then across the lip), and walks again
// once out.
const CASES = [
  {
    map: "lq_e1m1",
    name: "drop 192 units, off a ledge to the floor below",
    grix: [736, 728, 328],
    player: [704, 704, 136],
  },
  {
    map: "lq_e1m1",
    name: "drop 64 units, down a step of the ledge",
    grix: [1080, 1856, 152],
    player: [1056, 1808, 88],
  },
  {
    map: "lq_e1m1",
    name: "into the slime pit by the start",
    grix: [352, 608, 24],
    player: [384, 640, -376],
  },
  {
    map: "lq_e1m1",
    name: "up out of the slime pit onto the bank, the player 190 units on",
    grix: [384, 640, -376],
    player: [224, 528, 24],
  },
  {
    map: "lq_e1m3",
    name: "dive 300 units from a ledge to the bottom of a shaft",
    grix: [2528, 32, -32],
    player: [2560, 32, -330],
  },
  {
    map: "lq_e1m3",
    name: "swim 300 units up the shaft to the surface",
    grix: [2560, 32, -330],
    player: [2528, 32, -32],
  },
  {
    map: "lq_e1m1",
    name: "stuck in the slime pit, no way to a player nobody sees",
    grix: [384, 640, -376],
    player: [736, 2200, 216],
    catchup: true,
  },
];

export default async function ({ open }) {
  const results = [];
  for (const map of [...new Set(CASES.map((c) => c.map))]) {
    const s = await open({
      base: "librequake",
      game: "companion",
      args: ["+coop", "1"],
      timeout: 900000,
    });
    await s.map(map);
    await s.cmd("god");
    await s.cmd("notarget");
    const cases = CASES.filter((c) => c.map === map);
    const out = await s.eval(async (load, cases) => {
      const { sv } = await load("src/core/server/server.ts");
      const { PR_GetString } = await load("src/core/progs/progs.ts");
      const { GetEdictFieldValue } = await load("src/core/progs/pr_edict.ts");
      const { Agent_Tic } = await load("src/core/agent/agent_clock.ts");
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
      const field = (name) => GetEdictFieldValue(grix, name);
      const getf = (name) => {
        const f = field(name);
        return f.accessor.getFloat(f.ofs);
      };
      const setf = (name, v) => {
        const f = field(name);
        f.accessor.setFloat(f.ofs, v);
      };
      const put = (e, p) => {
        for (let k = 0; k < 3; k++) {
          e.v.origin[k] = p[k];
          e.v.velocity[k] = 0;
        }
        SV_LinkEdict(e, true);
      };
      const results = [];
      for (const c of cases) {
        player.v.movetype = 0; // stands still
        put(player, c.player);
        put(grix, c.grix);
        grix.v.movetype = 4;
        setf("comp_lost", 0);
        setf("comp_moving", 0);
        for (let i = 0; i < 10; i++) Agent_Tic();
        const tp0 = getf("comp_teleports");
        let reached = null;
        let min = 1e9;
        for (let t = 0; t < 72 * 20; t++) {
          Agent_Tic();
          const d = Math.hypot(
            grix.v.origin[0] - player.v.origin[0],
            grix.v.origin[1] - player.v.origin[1],
            grix.v.origin[2] - player.v.origin[2],
          );
          min = Math.min(min, d);
          if (reached === null && d <= 150) {
            reached = Math.round(t / 72 * 10) / 10;
          }
        }
        const end = [...grix.v.origin].map(Math.round);
        const dist = Math.round(Math.hypot(
          end[0] - player.v.origin[0],
          end[1] - player.v.origin[1],
          end[2] - player.v.origin[2],
        ));
        const dz = Math.round(Math.abs(end[2] - player.v.origin[2]));
        const teleports = getf("comp_teleports") - tp0;
        results.push({
          case: c.name,
          from: c.grix,
          player: c.player,
          end,
          dist,
          reached_s: reached,
          teleports,
          end_dz: dz,
          pass: c.catchup === true ?
            teleports >= 1 && dist <= 640 :
            dist <= 150 && dz <= 64 && teleports === 0,
        });
      }
      return results;
    }, cases);
    results.push(...out);
    await s.close();
  }
  return { pass: results.every((r) => r.pass), results };
}
