// Web-only developer tool, no Quake equivalent: hitscan lag compensation
// (src/server/antilag.ts). In a 60 Hz coop room on LibreQuake's start,
// client 1 strafes left and right while client 0, 100 ms each way from the
// room, faces it where each frame draws it and holds +attack with the
// shotgun. The same script runs with the room's sv_antilag at 1, then 0.
// Each pellet that hits spawns blood, QuakeC's particle(), and each that
// misses a TE_GUNSHOT temp entity: compare the room's `particles` (and
// `tempents`) between the two.
//
//   deno task netplay tools/netplay/scenarios/antilag.ts

import type { netplay_move_command_t } from "../client_child.ts";
import type { netplay_script_t } from "../run.ts";

const tap = (
  from: number,
  to: number,
  cmd: string,
): netplay_move_command_t[] => [
  { at: from, cmd: "+" + cmd },
  { at: to, cmd: "-" + cmd },
];

const SECONDS = 6;

/** Left and right, 0.4 s each way: about 128 units at run speed */
function strafing(seconds: number): netplay_move_command_t[] {
  const moves: netplay_move_command_t[] = [];
  for (let t = 0; t + 0.8 <= seconds; t += 0.8) {
    moves.push(
      ...tap(t, t + 0.4, "moveleft"),
      ...tap(t + 0.4, t + 0.8, "moveright"),
    );
  }
  return moves;
}

const run = (antilag: number): netplay_script_t => ({
  map: "start",
  coop: true,
  ticrate: 1 / 60,
  // the target's god mode keeps it up all window
  cvars: { sv_antilag: antilag, sv_guestcheats: 1 },
  seconds: SECONDS,
  seed: 7,
  runs: 3,
  clients: [
    {
      profile: { lag: 100 },
      aim: 1,
      moves: [{ at: 0, cmd: "+attack" }, { at: SECONDS - 0.1, cmd: "-attack" }],
    },
    // faces the shooter, so its strafes cross the line of fire
    { join: [{ at: 0, cmd: "god" }], aim: 0, moves: strafing(SECONDS) },
  ],
});

export default [run(1), run(0)];
