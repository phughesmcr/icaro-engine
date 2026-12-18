// Origin: WinQuake/host_cmd.c; WinQuake/common.c; QuakeSpasm Quake/common.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c; Ironwail Quake/common.c
// Both realms. Lists and information: maps, mods, path, version and quit.

import { conPrintf } from "../../console/print.ts";
import { comStripExtension } from "../../fs/path.ts";
import { VERSION } from "../../sim/limits.ts";
import { cbufAddText, cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { localServer } from "../local_server.ts";
import {
  ca_connected,
  clientHostState,
  type ClientState,
} from "../client_port.ts";
import {
  comListGameDirs,
  comListMaps,
  comSearchPathLines,
} from "../../fs/game_files.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { hostCmdDeps } from "./deps.ts";
import { netResumeForgetAll } from "../../net/resume_secret.ts";

/** @see WinQuake/host_cmd.c Host_Quit_f */
export function hostQuitF() {
  netResumeForgetAll(); // web-only: quitting gives up the place a server holds
  hostCmdDeps.hostShutdown();
}

/**
 * Ironwail's cl.mapname (the world model's name without "maps/" and ".bsp"),
 * which this port's ClientState doesn't keep
 */
export function hostClientMapName(cl: ClientState): string {
  if (cl.worldmodel === null || cl.worldmodel === undefined) {
    return "";
  }

  let name = cl.worldmodel.name;
  if (name.startsWith("maps/")) {
    name = name.substring(5);
  }
  return comStripExtension(name);
}

// Ironwail host_cmd.c FileList_Print. Not ported: the map descriptions and the
// highlighting of the substring.
/** @see Ironwail Quake/host_cmd.c FileList_Print */
function hostPrintList(
  names: string[],
  types: [string, string],
  substr: string,
): void {
  const search = substr.toLowerCase();
  let count = 0;
  for (const name of names) {
    if (search !== "" && !name.toLowerCase().includes(search)) continue;
    conPrintf("   %s\n", name);
    count++;
  }

  const type = types[count !== 1 ? 1 : 0];
  if (search === "") {
    if (count > 0) conPrintf("%i %s\n", count, type);
    else conPrintf("no %s found\n", types[1]);
  } else if (count > 0) {
    conPrintf('%i %s containing "%s"\n', count, type, substr);
  } else {
    conPrintf('no %s found containing "%s"\n', types[1], substr);
  }
}

// The maps listed: as QuakeSpasm and Ironwail, without id1's own, which are
// not add-on levels
function hostExtraMaps(): string[] {
  return comListMaps().filter((map) => !map.base).map((map) => map.name);
}

/**
 * Ironwail host_cmd.c Host_Maps_f: maps [substring]. (QuakeSpasm's argument
 * is a game directory instead.)
 * @see QuakeSpasm Quake/host_cmd.c Host_Maps_f
 */
export function hostMapsF(): void {
  hostPrintList(
    hostExtraMaps(),
    ["map", "maps"],
    cmdArgc() >= 2 ? cmdArgv(1) : "",
  );
}

/**
 * Ironwail host_cmd.c Host_Mods_f: mods [substring]
 * @see QuakeSpasm Quake/host_cmd.c Host_Mods_f
 */
export function hostModsF(): void {
  hostPrintList(
    comListGameDirs(),
    ["mod", "mods"],
    cmdArgc() >= 2 ? cmdArgv(1) : "",
  );
}

/**
 * QuakeSpasm/Ironwail host_cmd.c Host_Mapname_f
 * @see QuakeSpasm Quake/host_cmd.c Host_Mapname_f
 */
export function hostMapnameF(): void {
  const server = localServer();
  if (server.active) {
    conPrintf('"mapname" is "%s"\n', server.name);
    return;
  }

  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.state === ca_connected) {
    conPrintf('"mapname" is "%s"\n', hostClientMapName(clhost.cl));
    return;
  }

  conPrintf("no map loaded\n");
}

/**
 * QuakeSpasm host_cmd.c Host_Randmap_f: one of the maps `maps` lists.
 * (Ironwail also picks id1's.)
 * @see QuakeSpasm Quake/host_cmd.c Host_Randmap_f
 */
export function hostRandmapF(ctx: CmdExecutionContext): void {
  if (ctx.source !== srcCommand) return;

  const maps = hostExtraMaps();
  if (maps.length === 0) {
    conPrintf("no maps\n");
    return;
  }

  const name = maps[Math.floor(Math.random() * maps.length)];
  conPrintf("Starting map %s...\n", name);
  cbufAddText("map " + name + "\n");
}

/**
 * QuakeSpasm/Ironwail common.c COM_Path_f
 * @see WinQuake/common.c COM_Path_f
 */
export function comPathF(): void {
  conPrintf("Current search path:\n");
  for (const line of comSearchPathLines()) conPrintf("%s\n", line);
}

/**
 * C also prints the build time ("Exe: " __TIME__ " " __DATE__). The port has
 * no build step that could stamp one, so that line is left out.
 * @see WinQuake/host_cmd.c Host_Version_f
 */
export function hostVersionF() {
  conPrintf("Version " + VERSION.toFixed(2) + "\n");
}
