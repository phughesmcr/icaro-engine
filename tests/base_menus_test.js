// The base's menu, HUD, screen and help pictures (docs/base-content.md, step
// 3): every tier-2 picture name is present with the engine's size, the player
// picture translates through the colour ranges, the help text fits its page,
// and the build is deterministic.

import { fileURLToPath } from "node:url";
import { Gfx_Build } from "../tools/base/gfx.js";
import { HELP_PAGES } from "../tools/base/help.js";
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

const sources = Base_ReadSources(BASE_DIR);
const GLYPH_TEXT = new TextDecoder().decode(sources.get("fonts/small.glyphs"));
const PALETTE = sources.get("gfx/palette.lmp");
const gfx = Gfx_Build(GLYPH_TEXT, PALETTE);

/** The wad's lumps: name to { width, height, data } for the qpics */
function wadLumps(wad) {
  const view = new DataView(wad.buffer, wad.byteOffset, wad.byteLength);
  const count = view.getInt32(4, true);
  const table = view.getInt32(8, true);
  const lumps = new Map();
  for (let i = 0; i < count; i++) {
    const e = table + i * 32;
    const filepos = view.getInt32(e, true);
    const size = view.getInt32(e + 8, true);
    let name = "";
    for (let j = 0; j < 16 && wad[e + 16 + j] !== 0; j++) {
      name += String.fromCharCode(wad[e + 16 + j]);
    }
    lumps.set(name, wad.subarray(filepos, filepos + size));
  }
  return lumps;
}

/** A qpic's width, height and indices */
function qpic(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  assertEqual(bytes.length, 8 + width * height, "qpic length");
  return { width, height, data: bytes.subarray(8) };
}

const lumps = wadLumps(gfx.wad);
const loose = new Map(gfx.lmps.map((l) => [l.name, l.data]));

/** Every gfx.wad picture Sbar_Init (sbar.ts) loads for standard Quake: [w, h] */
const HUD = new Map();
for (let i = 0; i < 10; i++) {
  HUD.set("num_" + i, [24, 24]);
  HUD.set("anum_" + i, [24, 24]);
}
for (const n of ["num_minus", "anum_minus", "num_colon", "num_slash"]) {
  HUD.set(n, [24, 24]);
}
const WEAPONS = [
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
  for (const w of WEAPONS) {
    HUD.set(prefix + "_" + w, [w === "lightng" ? 48 : 24, 16]);
  }
}
for (
  const n of [
    "sb_shells",
    "sb_nails",
    "sb_rocket",
    "sb_cells",
    "sb_armor1",
    "sb_armor2",
    "sb_armor3",
  ]
) HUD.set(n, [24, 24]);
for (
  const n of [
    "sb_key1",
    "sb_key2",
    "sb_invis",
    "sb_invuln",
    "sb_suit",
    "sb_quad",
  ]
) HUD.set(n, [16, 16]);
for (let i = 1; i <= 4; i++) HUD.set("sb_sigil" + i, [8, 16]);
for (let i = 1; i <= 5; i++) HUD.set("face" + i, [24, 24]);
for (let i = 1; i <= 5; i++) HUD.set("face_p" + i, [24, 24]);
for (const n of ["face_invis", "face_invul2", "face_inv2", "face_quad"]) {
  HUD.set(n, [24, 24]);
}
for (const n of ["sbar", "ibar", "scorebar"]) HUD.set(n, [320, 24]);
// not loaded by Sbar_Init, but part of id's anum_ set
HUD.set("anum_colon", [24, 24]);
HUD.set("anum_slash", [24, 24]);

/** Every loose gfx/*.lmp of tier 2, with the sizes menu.ts and sbar.ts draw */
const LOOSE = new Map([
  ["qplaque", [32, 144]],
  ["ttl_main", [151, 28]],
  ["ttl_sgl", [211, 28]],
  ["p_load", [157, 28]],
  ["p_save", [157, 28]],
  ["p_multi", [181, 28]],
  ["p_option", [121, 28]],
  ["ttl_cstm", [157, 28]],
  ["mainmenu", [142, 100]],
  ["sp_menu", [94, 60]],
  ["mp_menu", [102, 60]],
  ["bigbox", [72, 72]],
  ["menuplyr", [48, 56]],
  ["box_tl", [8, 8]],
  ["box_tm", [16, 8]],
  ["box_tr", [8, 8]],
  ["box_ml", [8, 8]],
  ["box_mm", [16, 8]],
  ["box_mm2", [16, 8]],
  ["box_mr", [8, 8]],
  ["box_bl", [8, 8]],
  ["box_bm", [16, 8]],
  ["box_br", [8, 8]],
  ["pause", [109, 28]],
  ["loading", [121, 28]],
  ["complete", [192, 28]],
  ["inter", [160, 144]],
  ["ranking", [118, 28]],
  ["finale", [265, 28]],
]);
for (let i = 1; i <= 6; i++) LOOSE.set("menudot" + i, [16, 20]);
for (let i = 0; i < 6; i++) LOOSE.set("help" + i, [320, 200]);

Deno.test("menus: gfx.wad holds every HUD picture, at the engine's size", () => {
  for (const [name, [w, h]] of HUD) {
    const bytes = lumps.get(name);
    if (bytes === undefined) throw new Error(name + " is missing");
    const pic = qpic(bytes);
    assertEqual(pic.width + "x" + pic.height, w + "x" + h, name);
    assertEqual(
      new Set(pic.data).size >= 2,
      true,
      name + " is not one flat colour",
    );
  }
  // step 2's lumps and conchars are still there, and nothing else is
  const want = new Set([...HUD.keys(), "conchars", "backtile", "disc", "net"]);
  want.add("turtle");
  for (const name of lumps.keys()) {
    assertEqual(want.has(name), true, "unexpected lump " + name);
  }
  assertEqual(lumps.size, want.size, "lump count");
});

Deno.test("menus: the loose files are every tier-2 picture and conback", () => {
  const names = [...loose.keys()].sort().join(" ");
  const want = ["gfx/conback.lmp"];
  for (const name of LOOSE.keys()) want.push("gfx/" + name + ".lmp");
  assertEqual(names, want.sort().join(" "), "loose files");
  for (const [name, [w, h]] of LOOSE) {
    const pic = qpic(loose.get("gfx/" + name + ".lmp"));
    assertEqual(pic.width + "x" + pic.height, w + "x" + h, name);
    assertEqual(
      new Set(pic.data).size >= 2,
      true,
      name + " is not one flat colour",
    );
  }
});

Deno.test("menus: the menu sounds are step 4's, not in the pictures", () => {
  // misc/menu1-3.wav come with the sounds (docs/base-content.md, step 4), and
  // mainmenu_ext comes from static/mainmenu.png
  for (const name of loose.keys()) {
    assertEqual(/sound|menu[123]|mainmenu_ext/.test(name), false, name);
  }
});

Deno.test("menus: the screens that cover the view are opaque, the HUD's icons are not", () => {
  for (let i = 0; i < 6; i++) {
    const pic = qpic(loose.get("gfx/help" + i + ".lmp"));
    assertEqual(pic.data.includes(255), false, "help" + i + " is opaque");
  }
  for (const name of ["sbar", "ibar", "scorebar"]) {
    const pic = qpic(lumps.get(name));
    assertEqual(pic.data.includes(255), false, name + " is opaque");
  }
  for (
    const name of ["inv_shotgun", "sb_key1", "num_0", "sb_armor1"]
  ) {
    const pic = qpic(lumps.get(name));
    assertEqual(pic.data.includes(255), true, name + " has transparency");
  }
  for (const name of ["menuplyr", "qplaque", "ttl_main", "menudot1"]) {
    const pic = qpic(loose.get("gfx/" + name + ".lmp"));
    assertEqual(pic.data.includes(255), true, name + " has transparency");
  }
});

Deno.test("menus: menuplyr translates through the shirt and pants ranges", () => {
  // M_BuildTranslationTable (menu.ts) maps 16-31 (shirt) and 96-111 (pants)
  const pic = qpic(loose.get("gfx/menuplyr.lmp"));
  let shirtLast = -1;
  let pantsFirst = pic.height;
  let shirt = 0;
  let pants = 0;
  let other = 0;
  for (let y = 0; y < pic.height; y++) {
    for (let x = 0; x < pic.width; x++) {
      const c = pic.data[y * pic.width + x];
      if (c === 255) continue;
      if (c >= 16 && c <= 31) {
        shirt++;
        if (y > shirtLast) shirtLast = y;
      } else if (c >= 96 && c <= 111) {
        pants++;
        if (y < pantsFirst) pantsFirst = y;
      } else other++;
    }
  }
  assertEqual(shirt > 100, true, "a shirt of " + shirt + " pixels");
  assertEqual(pants > 60, true, "pants of " + pants + " pixels");
  assertEqual(other > 100, true, "face, wings and outline are not translated");
  assertEqual(shirtLast < pantsFirst, true, "the shirt is above the pants");
});

Deno.test("menus: the faces and the HUD icons are Icaro's, not Quake's marine", () => {
  // a smoke check that the five damage faces differ from one another
  const seen = new Set();
  for (let i = 1; i <= 5; i++) {
    seen.add(qpic(lumps.get("face" + i)).data.join());
    seen.add(qpic(lumps.get("face_p" + i)).data.join());
  }
  assertEqual(seen.size, 10, "ten different faces");
});

Deno.test("menus: the help text fits its page", () => {
  assertEqual(HELP_PAGES.length, 6, "NUM_HELP_PAGES");
  for (const [title, lines] of HELP_PAGES) {
    assertEqual(title.length > 0 && title.length <= 12, true, "title " + title);
    // 12 pixels a line from y = 64 down to the frame at 191
    assertEqual(lines.length <= 10, true, title + " line count");
    for (const line of lines) {
      for (let i = 0; i < line.length; i++) {
        const c = line.charCodeAt(i);
        assertEqual(c >= 32 && c < 127, true, title + ": printable ASCII");
      }
      const bar = line.indexOf("|");
      if (bar < 0) {
        assertEqual(line.length <= 36, true, title + ": " + line);
      } else {
        assertEqual(bar <= 13, true, title + " key: " + line);
        assertEqual(line.length - bar - 1 <= 21, true, title + ": " + line);
      }
    }
  }
});

Deno.test("menus: two builds are byte-identical", () => {
  const b = Gfx_Build(GLYPH_TEXT, PALETTE);
  assertEqual(
    gfx.wad.length === b.wad.length && gfx.wad.every((v, i) => v === b.wad[i]),
    true,
    "gfx.wad",
  );
  assertEqual(gfx.lmps.length, b.lmps.length, "loose file count");
  for (let i = 0; i < gfx.lmps.length; i++) {
    const x = gfx.lmps[i].data;
    const y = b.lmps[i].data;
    assertEqual(gfx.lmps[i].name, b.lmps[i].name, "name " + i);
    assertEqual(
      x.length === y.length && x.every((v, j) => v === y[j]),
      true,
      gfx.lmps[i].name,
    );
  }
});
