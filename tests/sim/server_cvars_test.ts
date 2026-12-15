import { assertEqual } from "../support/assert.ts";
import { cvarFindVar } from "../../src/console/cvar.ts";
import { quakeManifest } from "../../src/games/quake/manifest.ts";
import { registerServerCvars } from "../../src/sim/server_cvars.ts";

Deno.test("the server's cvars register with the game's sounds as their defaults", () => {
  registerServerCvars(quakeManifest.physicsSounds);
  assertEqual(
    cvarFindVar("sv_sound_land")!.string,
    "demon/dland2.wav",
    "landing",
  );
  assertEqual(
    cvarFindVar("sv_sound_watersplash")!.string,
    "misc/h2ohit1.wav",
    "splash",
  );
});
