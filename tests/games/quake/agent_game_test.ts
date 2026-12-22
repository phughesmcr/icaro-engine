// weaponLimit (src/games/quake/agent_game.ts): which weapon is the axe

import { assertEquals } from "@std/assert";
import { cl } from "../../../src/client/session.ts";
import { quakeAgent } from "../../../src/games/quake/agent_game.ts";
import { quakeArgsState } from "../../../src/games/quake/content.ts";
import { IT_AXE, RIT_AXE } from "../../../src/games/quake/constants.ts";
import { STAT_ACTIVEWEAPON } from "../../../src/sim/limits.ts";

function limitFor(rogue: boolean, weapon: number): string {
  const savedRogue = quakeArgsState.rogue;
  const savedStat = cl.stats[STAT_ACTIVEWEAPON];
  try {
    quakeArgsState.rogue = rogue;
    cl.stats[STAT_ACTIVEWEAPON] = weapon;
    return quakeAgent.weaponLimit();
  } finally {
    quakeArgsState.rogue = savedRogue;
    cl.stats[STAT_ACTIVEWEAPON] = savedStat;
  }
}

Deno.test("the axe is 4096 in Quake and 2048 in Rogue, where 4096 is the lava nailgun", () => {
  assertEquals(limitFor(false, IT_AXE), "melee", "Quake's axe");
  assertEquals(limitFor(false, RIT_AXE), "ammo", "2048 is no axe in Quake");
  assertEquals(limitFor(true, RIT_AXE), "melee", "Rogue's axe");
  assertEquals(limitFor(true, IT_AXE), "ammo", "Rogue's lava nailgun");
});
