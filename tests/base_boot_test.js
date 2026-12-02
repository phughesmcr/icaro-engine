// Icaro's base pak alone (docs/base-content.md, steps 1-3): a headless client
// boots on it and reaches the console, with no LibreQuake or id data. Tier 1
// (pop-less pak, palette, colormap, gfx.wad, conchars, conback, quake.rc), the
// 2D lumps of step 2 (disc, backtile, net, turtle) and the pictures of step 3
// (the HUD Sbar_Init loads) must load with nothing missing: any warning or
// Sys_Error fails. The sounds of tiers 1 to 3 (step 4) are found through the
// booted engine's own search path and read with its GetWavinfo; headless has no
// Web Audio, so none is played.

import { fileURLToPath } from "node:url";
import { headless_frame, headless_init } from "../server/headless_host.js";
import { Con_SetAgentHook } from "../src/core/console.ts";
import { con_state } from "../src/core/con_state.ts";
import { COM_FindFile } from "../src/core/pak.ts";
import { GetWavinfo } from "../src/core/snd_mem.ts";
import { BASE_SOUND_NAMES } from "../tools/base/sound.js";
import { W_GetLumpName } from "../src/core/wad.ts";
import { Draw_PicFromWad } from "../src/core/gl_draw.ts";
import { Sys_SetErrorDisplay } from "../src/platform/sys.ts";
import { Base_Build } from "../tools/base/build.js";
import { Base_ReadSources } from "../tools/base/sources.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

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
    Base_Build(Base_ReadSources(BASE_DIR)),
  );
  await headless_init({ pak: tmp + "/id1/pak0.pak" });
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

Deno.test("base boot: the HUD lumps are there with the engine's sizes", () => {
  const sizes = {
    sbar: [320, 24],
    ibar: [320, 24],
    scorebar: [320, 24],
    num_0: [24, 24],
    num_minus: [24, 24],
    anum_9: [24, 24],
    face1: [24, 24],
    face_p5: [24, 24],
    face_quad: [24, 24],
    sb_armor3: [24, 24],
    sb_shells: [24, 24],
    inv_shotgun: [24, 16],
    inva5_rlaunch: [24, 16],
    inv2_lightng: [48, 16],
    sb_key1: [16, 16],
    sb_quad: [16, 16],
    sb_sigil4: [8, 16],
  };
  for (const [name, [w, h]] of Object.entries(sizes)) {
    const pic = Draw_PicFromWad(name);
    if (pic === null) throw new Error(name + " did not load");
    assertEqual(pic.width + "x" + pic.height, w + "x" + h, name);
  }
});

Deno.test("base boot: the lumps of step 2 are there and have the engine's shapes", () => {
  assertEqual(W_GetLumpName("conchars").size, 128 * 128, "conchars");

  const sizes = {
    disc: [24, 24],
    backtile: [64, 64],
    net: [32, 32],
    turtle: [32, 32],
  };
  for (const [name, [w, h]] of Object.entries(sizes)) {
    const pic = Draw_PicFromWad(name);
    if (pic === null) throw new Error(name + " did not load");
    assertEqual(pic.width + "x" + pic.height, w + "x" + h, name);
  }

  const conback = COM_FindFile("gfx/conback.lmp");
  if (conback === null) throw new Error("gfx/conback.lmp is missing");
  const view = new DataView(
    conback.data.buffer,
    conback.data.byteOffset,
    conback.size,
  );
  assertEqual(
    view.getInt32(0, true) + "x" + view.getInt32(4, true),
    "320x200",
    "conback",
  );
  assertEqual(conback.size, 8 + 320 * 200, "conback size");

  assertEqual(COM_FindFile("gfx/palette.lmp").size, 768, "palette");
  assertEqual(COM_FindFile("gfx/colormap.lmp").size, 16384, "colormap");
  assertEqual(COM_FindFile("quake.rc") !== null, true, "quake.rc");

  // loading them again said nothing new
  const before = lines.length;
  Draw_PicFromWad("disc");
  Draw_PicFromWad("net");
  assertEqual(lines.length, before, "no new console lines");
});

Deno.test("base boot: every tier 1 and 2 sound is found and read by the engine", () => {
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
    const info = GetWavinfo(name, wav, file.size);
    assertEqual(
      info.rate + "/" + info.width + "/" + info.channels,
      "11025/1/1",
      name,
    );
    assertEqual(info.samples > 0, true, name + " has samples");
    const loops = name.startsWith("sound/ambience/");
    assertEqual(info.loopstart >= 0, loops, name + " loops only if ambient");
  }
});
