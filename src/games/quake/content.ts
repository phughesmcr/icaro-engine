// Origin: Icaro; WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
// Quake's GameContent (src/core/game/game_module.ts): id's mission packs and Quoth,
// and the picture that only the registered version has. The entry points
// install it before they read the arguments (comSetContent), whichever game
// module then runs.

import type { GameContent } from "../../core/game/game_module.ts";

/** common.c's mission-pack globals */
interface QuakeArgsState {
  /**
   * neither -rogue nor -hipnotic (or -quoth)
   * @see WinQuake/common.c standard_quake
   */
  standardQuake: boolean;
  /** -rogue, or -game rogue */
  rogue: boolean;
  /** -hipnotic, -quoth, or -game hipnotic / quoth */
  hipnotic: boolean;
  /**
   * -game mg3, the rerelease's Dawn of the Machine; not a mission pack
   * @see Ironwail Quake/common.c mg3
   */
  mg3: boolean;
}

/**
 * The mission-pack flags. comInitArgv writes them, through setGameDirs. Plain
 * data, with no accessor: the menus and the status bar read it every frame.
 */
export const quakeArgsState: QuakeArgsState = {
  standardQuake: true,
  rogue: false,
  hipnotic: false,
  mg3: false,
};

// this graphic needs to be in the pak file to use registered features
// deno-fmt-ignore
const pop = new Uint16Array( [
	0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x6600, 0x0000, 0x0000, 0x0000, 0x6600, 0x0000,
	0x0000, 0x0066, 0x0000, 0x0000, 0x0000, 0x0000, 0x0067, 0x0000,
	0x0000, 0x6665, 0x0000, 0x0000, 0x0000, 0x0000, 0x0065, 0x6600,
	0x0063, 0x6561, 0x0000, 0x0000, 0x0000, 0x0000, 0x0061, 0x6563,
	0x0064, 0x6561, 0x0000, 0x0000, 0x0000, 0x0000, 0x0061, 0x6564,
	0x0064, 0x6564, 0x0000, 0x6469, 0x6969, 0x6400, 0x0064, 0x6564,
	0x0063, 0x6568, 0x6200, 0x0064, 0x6864, 0x0000, 0x6268, 0x6563,
	0x0000, 0x6567, 0x6963, 0x0064, 0x6764, 0x0063, 0x6967, 0x6500,
	0x0000, 0x6266, 0x6769, 0x6a68, 0x6768, 0x6a69, 0x6766, 0x6200,
	0x0000, 0x0062, 0x6566, 0x6666, 0x6666, 0x6666, 0x6562, 0x0000,
	0x0000, 0x0000, 0x0062, 0x6364, 0x6664, 0x6362, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0062, 0x6662, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0061, 0x6661, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0000, 0x6500, 0x0000, 0x0000, 0x0000,
	0x0000, 0x0000, 0x0000, 0x0000, 0x6400, 0x0000, 0x0000, 0x0000
] );

/** Quake's content, for comSetContent. */
export const quakeContent: GameContent = {
  // in the order common.c COM_InitFilesystem mounts them
  missionPacks: [
    { dir: "rogue", stockConfig: true },
    { dir: "hipnotic", stockConfig: true },
    { dir: "quoth", stockConfig: false },
  ],
  registeredPic: { path: "gfx/pop.lmp", words: pop },
  setGameDirs(dirs) {
    const rogue = dirs.includes("rogue");
    const hipnotic = dirs.includes("hipnotic") || dirs.includes("quoth");
    quakeArgsState.rogue = rogue;
    quakeArgsState.hipnotic = hipnotic;
    quakeArgsState.mg3 = dirs.includes("mg3");
    quakeArgsState.standardQuake = rogue === false && hipnotic === false;
  },
};
