// Web-only developer tool, no Quake equivalent: a client that draws slower
// than the room ticks. A 60 Hz room (sys_ticrate 1/60) on LibreQuake's lqdm7
// and two clients that hold +attack while they turn and strafe, so the room
// sends sounds and temp entities (the shotgun's puffs) all the time, and their
// prediction is measured as they move: one at the harness's
// 72 frames a second, one at 30. Compare each client's `parsed` with the
// room's `sounds`, `tempents` and `ticks`.
//
//   deno task netplay tools/netplay/scenarios/slow_client.ts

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

/** Fires all window long, turns and strafes, so shots hit walls all round */
function shooting(seconds: number): netplay_move_command_t[] {
  const moves: netplay_move_command_t[] = [{ at: 0, cmd: "+attack" }];
  for (let t = 0; t + 2 <= seconds; t += 2) {
    moves.push(
      ...tap(t, t + 0.8, "left"),
      ...tap(t, t + 0.6, "moveleft"),
      ...tap(t + 1, t + 1.8, "right"),
      ...tap(t + 1, t + 1.6, "moveright"),
    );
  }
  moves.push({ at: seconds - 0.1, cmd: "-attack" });
  return moves;
}

const SECONDS = 9.6;

export default {
  map: "lqdm7",
  ticrate: 1 / 60,
  seconds: SECONDS,
  seed: 1000,
  runs: 3,
  clients: [
    { moves: shooting(SECONDS) },
    { moves: shooting(SECONDS), fps: 30 },
  ],
} satisfies netplay_script_t;
