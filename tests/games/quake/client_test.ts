import { assertEqual } from "../../support/assert.ts";
import { defaultPakFs } from "../../../src/fs/game_files.ts";
import {
  IT_AXE,
  IT_LIGHTNING,
  IT_SHOTGUN,
  IT_SUPER_SHOTGUN,
  STAT_CELLS,
  STAT_SHELLS,
} from "../../../src/games/quake/constants.ts";
import { createQuakeClient } from "../../../src/games/quake/client.ts";

Deno.test("Quake: DOWN only dives in the game and its mission packs, not a mod", () => {
  const client = createQuakeClient({});
  const { gameDirName } = defaultPakFs;
  try {
    for (
      const [dir, only] of [
        ["id1", true],
        ["hipnotic", true],
        ["Rogue", true],
        ["quoth", false],
        ["librequake_mod", false],
      ] as const
    ) {
      defaultPakFs.gameDirName = () => dir;
      assertEqual(client.downOnlyDives(), only, dir);
      // the wheel lacks the mission packs' weapons
      assertEqual(client.wheelCoversWeapons(), dir === "id1", "wheel " + dir);
    }
  } finally {
    defaultPakFs.gameDirName = gameDirName;
  }
});

Deno.test("Quake: weaponImpulseUsable asks for the weapon and its ammo, as QSS IN_Impulse", () => {
  const client = createQuakeClient({});
  const stats = new Array(32).fill(0);
  const usable = (impulse: number, items: number) =>
    client.weaponImpulseUsable(impulse, items, stats);
  assertEqual(usable(1, IT_AXE), true, "the axe takes no ammo");
  assertEqual(usable(1, 0), false, "not owned");
  stats[STAT_SHELLS] = 1;
  assertEqual(usable(2, IT_SHOTGUN), true, "one shell");
  assertEqual(
    usable(3, IT_SUPER_SHOTGUN),
    false,
    "the super shotgun needs two",
  );
  stats[STAT_SHELLS] = 2;
  assertEqual(usable(3, IT_SUPER_SHOTGUN), true, "two shells");
  assertEqual(usable(2, 0), false, "ammo without the gun");
  stats[STAT_CELLS] = 1;
  assertEqual(usable(8, IT_LIGHTNING), true, "a cell");
  assertEqual(usable(9, -1), false, "not a weapon");
  assertEqual(usable(0, -1), false, "not a weapon");
});
