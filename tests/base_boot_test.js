// Icaro's base pak alone (docs/base-content.md, steps 1-2): a headless client
// boots on it and reaches the console, with no LibreQuake or id data. Tier 1
// (pop-less pak, palette, colormap, gfx.wad, conchars, conback, quake.rc) and
// the 2D lumps of step 2 (disc, backtile, net, turtle) must load with nothing
// missing. What still is missing is named exactly below and removed as steps 3
// and 4 add it; any other warning or Sys_Error fails.

import { fileURLToPath } from "node:url";
import { headless_frame, headless_init } from "../server/headless_host.js";
import { Con_SetAgentHook } from "../src/core/console.ts";
import { con_state } from "../src/core/con_state.ts";
import { COM_FindFile } from "../src/core/pak.ts";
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

/**
 * The gfx.wad lumps Sbar_Init (src/games/quake/sbar.ts) loads at boot, which
 * step 3 ("Menus and HUD") adds. Until then each is reported once as a
 * Sys_Error ("W_GetLumpinfo: <name> not found") and once as a console line
 * ("Draw_PicFromWad: <name> not found"). Step 3 empties this list.
 */
function pendingHudLumps() {
  const names = [];
  for (let i = 0; i < 10; i++) names.push("num_" + i, "anum_" + i);
  names.push("num_minus", "anum_minus", "num_colon", "num_slash");
  const weapons = [
    "shotgun",
    "sshotgun",
    "nailgun",
    "snailgun",
    "rlaunch",
    "srlaunch",
    "lightng",
  ];
  for (
    const prefix of ["inv", "inv2", "inva1", "inva2", "inva3", "inva4", "inva5"]
  ) {
    for (const w of weapons) names.push(prefix + "_" + w);
  }
  names.push(
    "sb_shells",
    "sb_nails",
    "sb_rocket",
    "sb_cells",
    "sb_armor1",
    "sb_armor2",
    "sb_armor3",
    "sb_key1",
    "sb_key2",
    "sb_invis",
    "sb_invuln",
    "sb_suit",
    "sb_quad",
    "sb_sigil1",
    "sb_sigil2",
    "sb_sigil3",
    "sb_sigil4",
  );
  for (let i = 1; i <= 5; i++) names.push("face" + i, "face_p" + i);
  names.push("face_invis", "face_invul2", "face_inv2", "face_quad");
  names.push("sbar", "ibar", "scorebar");
  return names;
}

// Lines that name a problem, in the engine's own words
const PROBLEM = /not found|couldn't|can't|cannot|failed|warning|missing|error/i;

// The player's own files: quake.rc execs them, and they are not base content
const PLAYER_FILES = /^couldn't exec (config|autoexec)\.cfg\n$/;

// Headless has no Web Audio: S_Init says so, whatever the base holds. Sounds
// are step 4, and are not exercised here.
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

Deno.test("base boot: tiers 1 and 2 load with nothing missing but the named HUD lumps", () => {
  const pending = pendingHudLumps();
  assertEqual(pending.length, 107, "pending lumps");

  const fromSys = sysErrors.map((e) => {
    const m = /^W_GetLumpinfo: (\S+) not found$/.exec(e);
    if (m === null) throw new Error("unexpected Sys_Error: " + e);
    return m[1];
  });
  assertEqual(
    fromSys.slice().sort().join(" "),
    pending.slice().sort().join(" "),
    "Sys_Errors are exactly the pending HUD lumps",
  );

  const fromLines = [];
  for (const line of lines) {
    if (
      PROBLEM.test(line) === false || HEADLESS_ONLY.test(line) ||
      PLAYER_FILES.test(line)
    ) continue;
    const m = /^Draw_PicFromWad: (\S+) not found\n$/.exec(line);
    if (m === null) throw new Error("unexpected console line: " + line);
    fromLines.push(m[1]);
  }
  assertEqual(
    fromLines.sort().join(" "),
    pending.slice().sort().join(" "),
    "console warnings are exactly the pending HUD lumps",
  );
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
