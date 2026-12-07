// Icaro's base pak alone (docs/base-content.md, steps 1-3): a headless client
// boots on it and reaches the console, with no LibreQuake or id data. Tier 1
// (pop-less pak, palette, colormap, gfx.wad, conchars, conback, quake.rc), the
// 2D lumps of step 2 (disc, backtile, net, turtle) and the pictures of step 3
// (the HUD Sbar_Init loads) must load with nothing missing: any warning or
// Sys_Error fails. The sounds of tiers 1 to 3 (step 4) are found through the
// booted engine's own search path and read with its GetWavinfo; headless has no
// Web Audio, so none is played. The pak here is as it
// was before it named a module, which a browser may still have stored: it must
// boot, with Quake's module, whose files are the most. tests/icaro_game_test.js
// boots the base as it is now.

import { assertEqual } from "../../tests/support/assert.js";
import { headless_frame, headless_init } from "../../src/app/headless_host.ts";
import { contentGame } from "../../src/app/client_games.ts";
import { Con_SetAgentHook } from "../../src/core/console/console.ts";
import { con_state } from "../../src/core/console/con_state.ts";
import { COM_FindFile } from "../../src/core/pak.ts";
import { GetWavinfo } from "../../src/core/client/snd_mem.ts";
import { TD_BasePakWithout } from "../../tests/support/test_data.js";
import { BASE_MODULE_FILE } from "../gen/build.js";
import { BASE_SOUND_NAMES } from "../gen/sound.js";
import { W_GetLumpName } from "../../src/core/client/wad.ts";
import { Draw_PicFromWad } from "../../src/core/client/gl_draw.ts";
import { Sys_SetErrorDisplay } from "../../src/platform/sys.ts";

// Lines that name a problem, in the engine's own words
const PROBLEM = /not found|couldn't|can't|cannot|failed|warning|missing|error/i;

// The player's own files: quake.rc execs them, and they are not base content
const PLAYER_FILES = /^couldn't exec (config|autoexec)\.cfg\n$/;

// Headless has no Web Audio: S_Init says so, whatever the base holds
const HEADLESS_ONLY = /^Failed to initialize Web Audio API/;

const lines = [];
const sysErrors = [];
Con_SetAgentHook((text) => lines.push(text));
Sys_SetErrorDisplay((message) => sysErrors.push(message));

// The pak is built in memory and written to a temp folder (the layout
// headless_init takes: <dir>/id1/pak0.pak). opts.pak and not opts.base, so no
// data folder file can stand in for a missing one.
const tmp = await Deno.makeTempDir({ prefix: "icaro_base_boot_" });
try {
  await Deno.mkdir(tmp + "/id1");
  await Deno.writeFile(
    tmp + "/id1/pak0.pak",
    TD_BasePakWithout(BASE_MODULE_FILE),
  );
  await headless_init(contentGame, { pak: tmp + "/id1/pak0.pak" });
  // Host_Init only queues quake.rc: it runs, with default.cfg, on the first
  // frames
  for (let i = 0; i < 10; i++) headless_frame();
} finally {
  await Deno.remove(tmp, { recursive: true });
}

Deno.test("base boot: the capture is live", () => {
  // otherwise "no warnings" below would pass with nothing captured
  assertEqual(
    lines.some((l) => l.startsWith("GL_Draw initialized")),
    true,
    "Draw_Init's line was seen",
  );
  assertEqual(lines.length > 3, true, "console lines were seen");
  // quake.rc ran, and so did default.cfg (the embedded copy: the base ships
  // none), so the boot got as far as the console's first frames
  assertEqual(lines.includes("execing quake.rc\n"), true, "quake.rc ran");
  assertEqual(lines.includes("execing default.cfg\n"), true, "default.cfg ran");
  assertEqual(con_state.con_initialized, true, "the console is up");
});

Deno.test("base boot: tiers 1 to 3 load with nothing missing", () => {
  assertEqual(sysErrors.join("\n"), "", "Sys_Errors");

  const problems = [];
  for (const line of lines) {
    if (
      PROBLEM.test(line) === false || HEADLESS_ONLY.test(line) ||
      PLAYER_FILES.test(line)
    ) continue;
    problems.push(line);
  }
  assertEqual(problems.join(""), "", "console warnings");
});

// menus_test.js and gfx_test.js check each picture's size and
// pixels; these check the booted engine finds and reads them
Deno.test("base boot: the HUD and step 2 pictures load through the wad", () => {
  const before = lines.length;
  for (
    const name of [
      "sbar",
      "ibar",
      "scorebar",
      "num_0",
      "num_minus",
      "anum_9",
      "face1",
      "face_p5",
      "face_quad",
      "sb_armor3",
      "sb_shells",
      "inv_shotgun",
      "inva5_rlaunch",
      "inv2_lightng",
      "sb_key1",
      "sb_quad",
      "sb_sigil4",
      "disc",
      "backtile",
      "net",
      "turtle",
    ]
  ) {
    const pic = Draw_PicFromWad(name);
    if (pic === null) throw new Error(name + " did not load");
  }
  assertEqual(W_GetLumpName("conchars").size, 128 * 128, "conchars");
  for (
    const name of [
      "gfx/conback.lmp",
      "gfx/palette.lmp",
      "gfx/colormap.lmp",
      "quake.rc",
    ]
  ) {
    assertEqual(COM_FindFile(name) !== null, true, name);
  }
  assertEqual(lines.length, before, "no console lines");
});

Deno.test("base boot: every tier 1 to 3 sound is found and read by the engine", () => {
  // tier 1: talk, water1, wind2; tier 2: menu1-3; tier 3: the temporary
  // entities' sounds (cl_tent.ts). A sound missing from the base fails here by
  // name, as the engine would warn "Couldn't load" when first playing it.
  for (const name of BASE_SOUND_NAMES) {
    const file = COM_FindFile(name);
    if (file === null) throw new Error(name + " is missing from the base");
    const wav = new Uint8Array(
      file.data.buffer,
      file.data.byteOffset,
      file.size,
    );
    // sounds_test.js checks the format and loop points
    const info = GetWavinfo(name, wav, file.size);
    assertEqual(info !== null && info.samples > 0, true, name + " is read");
  }
});
