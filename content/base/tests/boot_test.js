// Icaro's base pak alone (docs/base-content.md, steps 1-3): a headless client
// boots on it and reaches the console, with no LibreQuake or id data. Tier 1
// (pop-less pak, palette, colormap, gfx.wad, conchars, conback, quake.rc), the
// 2D lumps of step 2 (disc, backtile, net, turtle) and the pictures of step 3
// (the HUD sbarInit loads) must load with nothing missing: any warning or
// Sys_Error fails. The sounds of tiers 1 to 3 (step 4) are found through the
// booted engine's own search path and read with its getWavInfo; headless has no
// Web Audio, so none is played. The pak here is booted with Quake's module,
// whose files are the most. tests/games/icaro/icaro_game_test.ts boots the base with
// Icaro's module.

import { assertEqual } from "../../../tests/support/assert.ts";
import { headlessFrame, headlessInit } from "../../../apps/headless/host.ts";
import { fixedGame } from "../../../src/games/client_registry.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { conState } from "../../../src/console/console_state.ts";
import { comFindFile } from "../../../src/fs/game_files.ts";
import { getWavInfo } from "../../../src/audio/sample_cache.ts";
import { TD_BasePakBytes } from "../../../tests/support/test_data.ts";
import { BASE_SOUND_NAMES } from "../gen/sound.js";
import { wGetLumpName } from "../../../src/fs/wad.ts";
import { drawPicFromWad } from "../../../src/ui/pics.ts";
import { sysSetErrorDisplay } from "../../../src/platform/sys.ts";

// Lines that name a problem, in the engine's own words
const PROBLEM = /not found|couldn't|can't|cannot|failed|warning|missing|error/i;

// The player's own files: quake.rc execs them, and they are not base content
const PLAYER_FILES = /^couldn't exec (config|autoexec)\.cfg\n$/;

// Headless has no Web Audio: sInit says so, whatever the base holds
const HEADLESS_ONLY = /^Failed to initialize Web Audio API/;

const lines = [];
const sysErrors = [];
conSetAgentHook((text) => lines.push(text));
sysSetErrorDisplay((message) => sysErrors.push(message));

// The pak is built in memory and written to a temp folder (the layout
// headless_init takes: <dir>/id1/pak0.pak). opts.pak and not opts.base, so no
// data folder file can stand in for a missing one.
const tmp = await Deno.makeTempDir({ prefix: "icaro_base_boot_" });
try {
  await Deno.mkdir(tmp + "/id1");
  await Deno.writeFile(
    tmp + "/id1/pak0.pak",
    TD_BasePakBytes(),
  );
  await headlessInit(fixedGame("quake"), {
    pak: tmp + "/id1/pak0.pak",
    menuPorts: null,
  });
  // hostInit only queues quake.rc: it runs, with default.cfg, on the first
  // frames
  for (let i = 0; i < 10; i++) headlessFrame();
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
  assertEqual(conState.conInitialized, true, "the console is up");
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
    const pic = drawPicFromWad(name);
    if (pic === null) throw new Error(name + " did not load");
  }
  assertEqual(wGetLumpName("conchars").size, 128 * 128, "conchars");
  for (
    const name of [
      "gfx/conback.lmp",
      "gfx/palette.lmp",
      "gfx/colormap.lmp",
      "quake.rc",
    ]
  ) {
    assertEqual(comFindFile(name) !== null, true, name);
  }
  assertEqual(lines.length, before, "no console lines");
});

Deno.test("base boot: every tier 1 to 3 sound is found and read by the engine", () => {
  // tier 1: talk, water1, wind2; tier 2: menu1-3; tier 3: the temporary
  // entities' sounds (temp_entities.ts). A sound missing from the base fails here by
  // name, as the engine would warn "Couldn't load" when first playing it.
  for (const name of BASE_SOUND_NAMES) {
    const file = comFindFile(name);
    if (file === null) throw new Error(name + " is missing from the base");
    const wav = new Uint8Array(
      file.data.buffer,
      file.data.byteOffset,
      file.size,
    );
    // sounds_test.js checks the format and loop points
    const info = getWavInfo(name, wav);
    assertEqual(info !== null && info.samples > 0, true, name + " is read");
  }
});
