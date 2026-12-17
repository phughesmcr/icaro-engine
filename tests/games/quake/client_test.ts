import { assertEqual } from "../../support/assert.ts";
import { defaultPakFs } from "../../../src/fs/game_files.ts";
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
