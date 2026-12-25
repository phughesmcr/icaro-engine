// Mission-pack support (-rogue / -hipnotic): the flags, the game directory
// search order, the status bar branches and the game options menu lists.

import type { ClientServices } from "../../../src/game-api/game_module.ts";
import { keyState } from "../../../src/console/keys/key_state.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { makeScore, NamedPic, picName } from "../../support/hud_fakes.ts";
import { stubWindow } from "../../support/stub_window.ts";

const common = await import("../../../src/console/args.ts");
const sys = await import("../../../src/platform/sys.ts");
common.comSetContent(quakeContent);
const pak = await import("../../../src/fs/game_files.ts");
const cmd = await import("../../../src/console/cmd.ts");
const cvar = await import("../../../src/console/cvar.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
import { sbarState } from "../../../src/games/quake/status_bar_state.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import {
  quakeArgsState,
  quakeContent,
} from "../../../src/games/quake/content.ts";
const sbar = await import("../../../src/games/quake/status_bar.ts");
const sbar_common = await import(
  "../../../src/games/quake/status_bar_common.ts"
);
const { cl: client_cl } = await import("../../../src/client/session.ts");
import { TC_BindClient, TC_Set } from "../../support/client_bind.ts";
const menu = await import("../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_levels = await import("../../../src/games/quake/menu_levels.ts");
const menu_game = await import("../../../src/ui/menu/game.ts");
const menu_gameoptions = await import(
  "../../../src/ui/menu/gameoptions.ts"
);
const server = await import("../../../src/sim/rules_cvars.ts");
const q = await import("../../../src/games/quake/constants.ts");

Deno.test("the mission packs' arguments and directories are the content's", () => {
  const seen: string[] = [];
  const argv = ["quake", "-rogue", "-expansion", "-game", "mymod"];
  try {
    common.comSetContent({
      missionPacks: [{ dir: "expansion", stockConfig: false }],
      registeredPic: null,
      setGameDirs: (dirs) => seen.push(dirs.join()),
    });
    common.comInitArgv(argv);
    assertEqual(common.comGameDirArgs(argv).join(), "expansion,mymod", "dirs");
    assertEqual(seen.join(";"), "expansion,mymod", "setGameDirs");
    assertEqual(comArgsState.missionPack, true, "its own pack");
    common.comInitArgv(["quake", "-game", "rogue"]);
    assertEqual(comArgsState.missionPack, false, "another game's pack");

    common.comSetContent(null);
    common.comInitArgv(argv);
    assertEqual(common.comGameDirArgs(argv).join(), "mymod", "no content");
    assertEqual(comArgsState.missionPack, false, "no packs");
  } finally {
    common.comSetContent(quakeContent);
    common.comInitArgv([]);
  }
});

Deno.test("mission_pack is C's !standard_quake for each way to start a pack", () => {
  try {
    for (
      const [args, expected] of [
        [[], false],
        [["-rogue"], true],
        [["-hipnotic"], true],
        [["-quoth"], true],
        [["-game", "Rogue"], true],
        [["-game", "mymod"], false],
      ] as const
    ) {
      common.comInitArgv(["quake", ...args]);
      assertEqual(comArgsState.missionPack, expected, args.join(" "));
      assertEqual(quakeArgsState.standardQuake, !expected, args.join(" "));
    }
  } finally {
    common.comInitArgv([]);
  }
});

Deno.test("COM_InitArgv sets rogue, hipnotic and standard_quake from -rogue and -hipnotic", () => {
  try {
    common.comInitArgv(["quake", "-rogue"]);
    assertEqual(
      [
        quakeArgsState.rogue,
        quakeArgsState.hipnotic,
        quakeArgsState.standardQuake,
      ].join(),
      "true,false,false",
      "-rogue",
    );

    common.comInitArgv(["quake", "-hipnotic"]);
    assertEqual(
      [
        quakeArgsState.rogue,
        quakeArgsState.hipnotic,
        quakeArgsState.standardQuake,
      ].join(),
      "false,true,false",
      "-hipnotic",
    );

    common.comInitArgv(["-rogue"]); // argv[0] is the program name, as in C
    assertEqual(
      quakeArgsState.standardQuake,
      true,
      "argv[0] is not a parameter",
    );

    common.comInitArgv([]);
    assertEqual(
      [
        quakeArgsState.rogue,
        quakeArgsState.hipnotic,
        quakeArgsState.standardQuake,
      ].join(),
      "false,false,true",
      "reset",
    );
  } finally {
    common.comInitArgv([]);
  }
});

Deno.test("-quoth and -game <mission pack> set the flags as in QuakeSpasm", () => {
  const flags = (...args: string[]) => {
    common.comInitArgv(["quake", ...args]);
    return [
      quakeArgsState.rogue,
      quakeArgsState.hipnotic,
      quakeArgsState.standardQuake,
    ].join();
  };
  try {
    assertEqual(flags("-quoth"), "false,true,false", "-quoth is hipnotic");
    assertEqual(flags("-game", "quoth"), "false,true,false", "-game quoth");
    assertEqual(flags("-game", "Rogue"), "true,false,false", "-game Rogue");
    assertEqual(flags("-game", "mymod"), "false,false,true", "a mod");
    assertEqual(flags("-game", "../rogue"), "false,false,true", "a path");
  } finally {
    common.comInitArgv([]);
  }
});

Deno.test("-game mg3 sets mg3 and no mission pack, as Ironwail", () => {
  try {
    common.comInitArgv(["quake", "-game", "mg3"]);
    assertEqual(quakeArgsState.mg3, true, "mg3");
    assertEqual(quakeArgsState.standardQuake, true, "not a mission pack");
    common.comInitArgv(["quake", "-game", "mg1"]);
    assertEqual(quakeArgsState.mg3, false, "mg1 is not mg3");
  } finally {
    common.comInitArgv([]);
  }
});

Deno.test("the keys menu lists the laser cannon for hipnotic and mg3, Mjolnir for hipnotic", () => {
  const extra = () =>
    menu_game.menuGame.bindnames
      .map(([command]) => command)
      .filter((command) =>
        command === "impulse 225" || command === "impulse 226"
      )
      .join();
  try {
    menu.mInit();
    common.comInitArgv([]);
    assertEqual(extra(), "", "id1");
    common.comInitArgv(["quake", "-hipnotic"]);
    assertEqual(extra(), "impulse 225,impulse 226", "hipnotic");
    common.comInitArgv(["quake", "-game", "mg3"]);
    assertEqual(extra(), "impulse 225", "mg3");
    const rows = menu_game.menuGame.bindnames.map(([command]) => command);
    assertEqual(
      rows.indexOf("impulse 225"),
      rows.indexOf("impulse 8") + 1,
      "after the thunderbolt, as Ironwail's default_keybinds",
    );
  } finally {
    common.comInitArgv([]);
  }
});

Deno.test("COM_GameDirArgs: the directories to mount, in common.c order", () => {
  const dirs = (...args: string[]) =>
    common.comGameDirArgs(["quake", ...args]).join();
  assertEqual(dirs(), "", "standard Quake");
  assertEqual(dirs("-quoth"), "quoth", "-quoth mounts quoth only");
  assertEqual(
    dirs("-game", "mod", "-hipnotic", "-rogue"),
    "rogue,hipnotic,mod",
    "mission packs first, then -game",
  );
  assertEqual(
    dirs("-rogue", "-game", "ROGUE", "-game", "a", "-game", "A"),
    "rogue,a",
    "a directory is mounted once, whatever its case",
  );
  assertEqual(
    dirs("-game", "../x", "-game", "id1", "-game", "rerelease", "-game"),
    "",
    "unsafe or reserved names are skipped",
  );
  assertEqual(
    common.comGameDirArgs(["-rogue"]).join(),
    "",
    "argv[0] is the program name",
  );
});

Deno.test("COM_GameDirIsValid: one safe path component, not id1, a base or icaro", () => {
  for (
    const ok of [
      "mg1",
      "quoth",
      "My-Mod_2",
      "_x",
      "a".repeat(32),
      "icaro2",
      "alk1.2",
      "a.b.c",
      "mod.v2-final",
    ]
  ) {
    assertEqual(sys.comGameDirIsValid(ok), true, ok);
  }
  for (
    const bad of [
      "",
      ".",
      "..",
      "a/b",
      "a\\b",
      "a:b",
      "a..b",
      ".a",
      "a.",
      "a./b",
      "-x",
      "a".repeat(33),
      "id1",
      "ID1",
      "rerelease",
      "librequake",
      "music",
      "icaro",
      "ICARO",
      null,
      undefined,
    ]
  ) {
    assertEqual(sys.comGameDirIsValid(bad), false, String(bad));
  }
});

// A pack with one file (see game_files_test.ts)
function makePak(name: string, text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const dirofs = 12 + body.length;
  const bytes = new Uint8Array(dirofs + 64);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64, true);
  bytes.set(body, 12);
  bytes.set(new TextEncoder().encode(name), dirofs);
  view.setInt32(dirofs + 56, 12, true);
  view.setInt32(dirofs + 60, body.length, true);
  return bytes;
}

Deno.test("COM_AddGameDirectory: the game directory's paks are searched before id1's", async () => {
  const dir = await Deno.makeTempDir();
  const wasModified = comArgsState.comModified;
  try {
    await Deno.mkdir(dir + "/rogue");
    await Deno.writeFile(dir + "/pak0.pak", makePak("mptest/progs.dat", "id1"));
    await Deno.writeFile(
      dir + "/pak1.pak",
      makePak("mptest/only_id1.txt", "id1 pak1"),
    );
    await Deno.writeFile(
      dir + "/rogue/pak0.pak",
      makePak("mptest/progs.dat", "rogue"),
    );

    assertEqual(await pak.comAddPakSequence(dir + "/pak0.pak"), 2, "id1 paks");
    assertEqual(await pak.comAddGameDirectory(dir + "/rogue"), 1, "rogue pak");
    assertEqual(
      await pak.comAddGameDirectory(dir + "/hipnotic"),
      0,
      "missing game dir adds nothing",
    );

    const text = (name: string) => {
      const found = pak.comFindFile(name);
      assertExists(found, name);
      return new TextDecoder().decode(found.data);
    };
    assertEqual(text("mptest/progs.dat"), "rogue", "game dir overrides id1");
    assertEqual(
      text("mptest/only_id1.txt"),
      "id1 pak1",
      "id1 files still found",
    );
  } finally {
    comArgsState.comModified = wasModified; // test paks are not the original pak0
    await Deno.remove(dir, { recursive: true });
  }
});

// Draws the status bar with recording Draw_* stand-ins. Returns the pics
// drawn as "name@x,y" (y relative to the status bar), the characters and the
// fills.
function drawSbar(
  game: "hipnotic" | "rogue" | null,
  clState: Partial<typeof client_cl> & { statValues?: Record<number, number> },
) {
  const pics: string[] = [];
  const chars: [x: number, y: number, code: number][] = [];
  const fills: [x: number, y: number, w: number, h: number, c: number][] = [];
  const { statValues, ...fields } = clState;
  const cl = {
    stats: new Int32Array(32),
    items: 0,
    gametype: 1, // GAME_DEATHMATCH: no centring offset
    scores: [],
    time: 100,
    faceanimtime: 0,
    maxclients: 1,
    levelname: "",
    itemGettime: new Float32Array(32),
    viewentity: 1,
    ...fields,
  };
  cl.stats[q.STAT_HEALTH] = 100;
  for (const [k, v] of Object.entries(statValues || {})) {
    cl.stats[Number(k)] = v;
  }

  const restoreWindow = stubWindow({ devicePixelRatio: 1 });
  // an opaque bar: the translucent default draws through the overlay canvas
  const oldAlpha = sbar_common.scr_sbaralpha.value;
  sbar_common.scr_sbaralpha.value = 1;
  const oldStyle = sbar_common.scr_hudstyle.value;
  sbar_common.scr_hudstyle.value = 0; // these draw the classic bar
  const restoreCl = TC_Set(client_cl, cl);
  const restoreArgs = TC_Set(quakeArgsState, {
    hipnotic: game === "hipnotic",
    rogue: game === "rogue",
  });

  try {
    let base = 0;
    let measuring = false;
    TC_BindClient(
      {
        drawPicFromWad: (name) => new NamedPic(name),
        drawPic: (x, y, pic) => {
          if (measuring) base = y;
          else pics.push(picName(pic) + "@" + x + "," + (y - base));
        },
        drawCharacter: (x, y, c) => chars.push([x, y - base, c]),
        drawFill: (x, y, w, h, c) => fills.push([x, y - base, w, h, c]),
      } satisfies Partial<ClientServices>,
    );
    sbar.sbarInit();
    sbarState.sbLines = 48; // status bar and inventory

    // sbarDrawPic adds vid.height - SBAR_HEIGHT; measure it once
    measuring = true;
    sbar.sbarDrawNum(0, 0, 1, 1, 0);
    measuring = false;

    sbar.sbarDraw();
  } finally {
    restoreWindow();
    sbar_common.scr_sbaralpha.value = oldAlpha;
    sbar_common.scr_hudstyle.value = oldStyle;
    restoreArgs();
    restoreCl();
    TC_BindClient();
    sbarState.sbLines = 0;
  }

  return { pics, chars, fills };
}

function assertDrawn(
  pics: string[],
  expected: string[],
  message: string,
): void {
  for (const p of expected) {
    if (pics.includes(p) === false) {
      throw new Error(`${message}: ${p} not drawn in ${pics.join(" ")}`);
    }
  }
}

function assertNotDrawn(pics: string[], prefix: string, message: string): void {
  const found = pics.find((p) => p.startsWith(prefix));
  if (found !== undefined) throw new Error(`${message}: ${found} drawn`);
}

Deno.test("Sbar: id1 draws ibar, keys in the inventory and sigils", () => {
  const { pics } = drawSbar(null, {
    items: q.IT_KEY1 | q.IT_SIGIL1 | q.IT_ARMOR2 | q.IT_SHELLS,
  });
  assertDrawn(pics, [
    "ibar@0,-24",
    "sb_key1@192,-16",
    "sb_sigil1@288,-16",
    "sb_armor2@0,0",
    "sb_shells@224,0",
  ], "id1");
});

Deno.test("Sbar: fresh items and sigils are drawn at once while the active weapon is lit", () => {
  // The weapons loop leaves flashon = 1 for the selected shotgun; sbar.c
  // resets it before the items loop, so a key or sigil picked up 0.5 s ago
  // is drawn rather than hidden for its 2 s pickup window.
  const itemGettime = new Float32Array(32);
  itemGettime[17] = 99.5; // IT_KEY1
  itemGettime[28] = 99.5; // IT_SIGIL1
  const { pics } = drawSbar(null, {
    items: q.IT_SHOTGUN | q.IT_KEY1 | q.IT_SIGIL1,
    itemGettime,
    statValues: { [q.STAT_ACTIVEWEAPON]: q.IT_SHOTGUN },
  });
  assertDrawn(pics, [
    "inv2_shotgun@0,-16",
    "sb_key1@192,-16",
    "sb_sigil1@288,-16",
  ], "flashon reset");
});

Deno.test("Sbar: rogue invbar, powered-up weapon, items, armour and ammo icons, no sigils", () => {
  const { pics } = drawSbar("rogue", {
    items: q.RIT_LAVA_NAILS | q.RIT_ARMOR2 | q.RIT_SHIELD,
    statValues: { [q.STAT_ACTIVEWEAPON]: q.RIT_LAVA_NAILGUN },
  });
  assertDrawn(pics, [
    "r_invbar1@0,-24",
    "r_lava@48,-16",
    "r_shield1@288,-16",
    "sb_armor2@0,0",
    "r_ammolava@224,0",
  ], "rogue");
  assertNotDrawn(pics, "ibar@", "rogue has its own invbar");
  assertNotDrawn(pics, "sb_sigil", "rogue reuses the sigil bits");

  const plain =
    drawSbar("rogue", { statValues: { [q.STAT_ACTIVEWEAPON]: q.IT_SHOTGUN } })
      .pics;
  assertDrawn(plain, ["r_invbar2@0,-24"], "rogue with an id1 weapon");
});

Deno.test("Sbar: rogue CTF draws the team border and frags instead of the face", () => {
  const old = server.teamplay.value;
  try {
    server.teamplay.value = 4; // Capture the Flag
    const { pics, chars, fills } = drawSbar("rogue", {
      maxclients: 4,
      scores: [makeScore({ name: "p", frags: 12 })],
    });
    assertDrawn(pics, ["r_teambord@112,0"], "team border");
    assertNotDrawn(pics, "face", "no face");
    // (the fills above the status bar are sbarDrawFrags')
    assertEqual(
      JSON.stringify(fills.filter((f) => f[1] >= 0).map((f) => f.slice(0, 4))),
      JSON.stringify([[113, 3, 22, 9], [113, 12, 22, 9]]),
      "colour swatch",
    );
    // top colour 8 draws the frags with the status bar digit characters
    const frags = chars.filter(([, y]) => y === 3).map((c) => c[2]);
    assertEqual(frags.join(), [18 + 1, 18 + 2].join(), "frags");

    server.teamplay.value = 2;
    assertDrawn(
      drawSbar("rogue", {
        maxclients: 4,
        scores: [makeScore({ name: "p" })],
      }).pics,
      ["face1@112,0"],
      "face outside CTF modes",
    );
  } finally {
    server.teamplay.value = old;
  }
});

Deno.test("Sbar: hipnotic keys on the status bar, proximity gun, items", () => {
  const { pics } = drawSbar("hipnotic", {
    items: q.IT_KEY1 | q.IT_KEY2 | q.HIT_PROXIMITY_GUN | q.IT_GRENADE_LAUNCHER |
      q.HIT_LASER_CANNON | (1 << 24),
    statValues: { [q.STAT_ACTIVEWEAPON]: q.HIT_PROXIMITY_GUN },
  });
  assertDrawn(pics, [
    "sb_key1@209,3",
    "sb_key2@209,12", // moved onto the status bar
    "inv2_prox_gren@96,-16", // active proximity gun shares the grenade slot
    "inv_laser@176,-16",
    "sb_wsuit@288,-16", // item bit 24 (sbar.c; quakedef.h's HIT_WETSUIT is bit 25)
  ], "hipnotic");
  assertNotDrawn(pics, "sb_key1@192", "no key in the inventory");

  const prox = drawSbar("hipnotic", { items: q.HIT_PROXIMITY_GUN }).pics;
  assertDrawn(
    prox,
    ["inv_prox@96,-16"],
    "proximity gun without the grenade launcher",
  );
});

cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
if (cvar.cvarFindVar("teamplay") === null) {
  cvar.cvarRegisterVariable(server.teamplay);
}

function gameOptionsKeys(...presses: number[]): void {
  cmd.cmdExecuteString("menu_gameoptions");
  for (const k of presses) menu_dispatch.mKeydown(k);
}

Deno.test("game options menu: hipnotic and rogue episode and level lists, rogue teamplay modes", () => {
  // The menu cursor is module state, so this is one test: it starts on row 0
  const oldTeamplay = server.teamplay.value;
  try {
    common.comInitArgv(["quake", "-hipnotic"]);
    menu.mInit();
    assertEqual(menu_levels.mNumEpisodes(), 6, "hipnotic episodes");
    assertEqual(
      menu_gameoptions.mStartLevel().name,
      "start",
      "hipnotic starts at Command HQ",
    );
    // cursor to Episode (row 7), one episode on, then one level on
    gameOptionsKeys(
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_RIGHTARROW,
      keyCodes.K_DOWNARROW,
      keyCodes.K_RIGHTARROW,
    );
    assertEqual(
      menu_gameoptions.mStartLevel().name,
      "hip1m2",
      "Fortress of the Dead, second level",
    );
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(
      menu_gameoptions.mStartLevel().name,
      "hipdm1",
      "wraps back to the Deathmatch Arena",
    );

    common.comInitArgv(["quake", "-rogue"]);
    menu.mInit();
    assertEqual(menu_levels.mNumEpisodes(), 4, "rogue episodes");
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(
      menu_gameoptions.mStartLevel().name,
      "ctf1",
      "rogue Deathmatch Arena",
    );

    // up to Teamplay (row 3); one step left from Off wraps to the last mode
    cvar.cvarSetValue("teamplay", 0);
    for (let i = 0; i < 4; i++) menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(server.teamplay.value, 6, "rogue wraps to Three Team CTF");

    common.comInitArgv([]);
    cvar.cvarSetValue("teamplay", 0);
    menu_dispatch.mKeydown(keyCodes.K_LEFTARROW);
    assertEqual(server.teamplay.value, 2, "id1 wraps to Friendly Fire");
  } finally {
    common.comInitArgv([]);
    cvar.cvarSetValue("teamplay", oldTeamplay);
    keyState.keyDest = keyCodes.key_game;
  }
});
