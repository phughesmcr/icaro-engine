// Origin: Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/common.c; FTEQW engine/common/pr_bgcmd.c
/**
 * The search builtins of a VM's progs: `search_begin` and its readers,
 * `search_fopen`, `whichpack` and `getgamedirinfo`. A search lists the files
 * of the game's search path (its game directories' loose files, its paks and
 * the files in memory) whose names match a pattern, in search
 * order and without hiding a name a first has, as Quakespasm-Spiked's does.
 * Names and patterns are matched without case, as it does (`wildcmp`, and
 * `FNM_CASEFOLD` for loose files).
 *
 * Deviations from Quakespasm-Spiked:
 * - Files have no modification time here, so `search_getfilemtime` is always
 *   the epoch.
 * - A loose file on the Deno disk is listed from the pattern's fixed folder
 *   down (as far as the pattern has a wildcard), not through symbolic links,
 *   and from at most 65536 folder entries.
 * - `whichpack` names the game directory, as Quakespasm-Spiked does and keeps
 *   the pak to itself, unless FTEQW's `WP_FULLPACKAGEPATH` (2) asks for
 *   `gamedir/pak`.
 *
 * @module
 */

import { conPrintf } from "../../console/print.ts";
import {
  comAllFiles,
  comFileOrigin,
  comFindFile,
  comListGameDirs,
} from "../../fs/game_files.ts";
import { OFS_PARM0, OFS_PARM1, OFS_PARM3, OFS_RETURN } from "../opcodes.ts";
import { decodeLatin1 } from "../../fs/pak_format.ts";
import { prWildcmp } from "../string_buffer.ts";
import {
  prGlobalFloat,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../progs.ts";
import { prGlobalString, prSetTempString } from "../progs_strings.ts";
import { prOpenText } from "./files.ts";

/** Searches open at once (Quakespasm-Spiked's `searches[16]`) */
const MAX_SEARCHES = 16;

/** Files one search keeps; the search path is the player's, but a pak is not */
const MAX_RESULTS = 65536;

/** `search_begin` flag: package names include the game directory */
const SB_FULLPACKAGE = 2;

/** `whichpack` flag: the pak's path includes the game directory */
const WP_FULLPACKAGEPATH = 2;

export interface SearchEntry {
  readonly name: string;
  readonly size: number;
  readonly gamedir: string;
  readonly pack: string | null;
}

/** One open search: what `search_begin` found (Qcvm.builtinState.searches) */
export interface Search {
  readonly flags: number;
  readonly entries: SearchEntry[];
}

// the open search a handle parameter names, and the entry of a number
function prSearchOf(parm: number): Search | null {
  const handle = Math.trunc(prGlobalFloat(parm));
  const search = handle >= 0 && handle < MAX_SEARCHES ?
    qcvm.builtinState.searches[handle] ?? null :
    null;
  return search;
}

function prEntryOf(): SearchEntry | null {
  const search = prSearchOf(OFS_PARM0);
  const index = Math.trunc(prGlobalFloat(OFS_PARM1));
  if (search === null || index < 0 || index >= search.entries.length) {
    return null;
  }
  return search.entries[index];
}

/**
 * searchhandle(string pattern, float flags, float quiet, optional string
 * filterpackage) search_begin = #444: a handle, or -1 if no file matches (or
 * 16 searches are open)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_search_begin
 * @see Quakespasm-Spiked Quake/common.c COM_ListAllFiles
 */
export function pfSearchBegin(): void {
  prSetGlobalFloat(OFS_RETURN, -1);
  const pattern = prGlobalString(OFS_PARM0);
  const flags = Math.trunc(prGlobalFloat(OFS_PARM1));
  const filter = qcvm.prArgc > 3 ? prGlobalString(OFS_PARM3) : null;

  // absolute, drive, windows and relative paths are blocked
  if (
    pattern.startsWith("/") || pattern.includes(":") ||
    pattern.includes("\\") || pattern.includes("./")
  ) {
    conPrintf(
      "Blocking absolute/non-portable/dodgy search pattern: " + pattern + "\n",
    );
    return;
  }

  const searches = qcvm.builtinState.searches;
  let handle = searches.findIndex((s) => s === null || s === undefined);
  if (handle < 0) {
    if (searches.length >= MAX_SEARCHES) return;
    handle = searches.length;
  }

  const wanted = pattern.toLowerCase();
  const entries: SearchEntry[] = [];
  // the folder before the pattern's first wildcard, in the pattern's case
  const wild = pattern.search(/[*?[]/);
  const fixed = wild < 0 ? pattern : pattern.substring(0, wild);
  const slash = fixed.lastIndexOf("/");
  const disk = filter !== null ? undefined : {
    folder: pattern.substring(0, slash + 1),
    deep: wild >= 0,
    accept: (name: string) => prWildcmp(wanted, name.toLowerCase()),
  };
  comAllFiles((name, size, gamedir, pack) => {
    if (entries.length >= MAX_RESULTS) return;
    if (filter !== null) {
      // a pak, by its name, or with the game directory when asked
      if (pack === null) return;
      if ((flags & SB_FULLPACKAGE ? gamedir + "/" + pack : pack) !== filter) {
        return;
      }
    }
    if (prWildcmp(wanted, name.toLowerCase())) {
      entries.push({ name, size, gamedir, pack });
    }
  }, disk);
  if (entries.length === 0) return;
  searches[handle] = { flags, entries };
  prSetGlobalFloat(OFS_RETURN, handle);
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_search_end */
export function pfSearchEnd(): void {
  const search = prSearchOf(OFS_PARM0);
  if (search === null) return;
  const searches = qcvm.builtinState.searches;
  searches[searches.indexOf(search)] = null;
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_search_getsize */
export function pfSearchGetsize(): void {
  prSetGlobalFloat(OFS_RETURN, prSearchOf(OFS_PARM0)?.entries.length ?? 0);
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_search_getfilename */
export function pfSearchGetfilename(): void {
  const entry = prEntryOf();
  prSetGlobalInt(OFS_RETURN, entry === null ? 0 : prSetTempString(entry.name));
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_search_getfilesize */
export function pfSearchGetfilesize(): void {
  prSetGlobalFloat(OFS_RETURN, prEntryOf()?.size ?? 0);
}

/**
 * Deviation: there are no modification times, so it is always the epoch.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_search_getfilemtime
 */
export function pfSearchGetfilemtime(): void {
  prSetGlobalInt(
    OFS_RETURN,
    prEntryOf() === null ? 0 : prSetTempString("1970-01-01 00:00:00"),
  );
}

/**
 * The pak's name, or with `SB_FULLPACKAGE` `gamedir/pak` (and a loose file's
 * game directory); a loose file has none otherwise.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_search_getpackagename
 */
export function pfSearchGetpackagename(): void {
  const search = prSearchOf(OFS_PARM0);
  const entry = prEntryOf();
  let name: string | null = null;
  if (search !== null && entry !== null) {
    if (search.flags & SB_FULLPACKAGE) {
      name = entry.pack === null ?
        entry.gamedir :
        entry.gamedir + "/" + entry.pack;
    } else {
      name = entry.pack;
    }
  }
  prSetGlobalInt(OFS_RETURN, name === null ? 0 : prSetTempString(name));
}

/**
 * float(searchhandle handle, float num) search_fopen: a read handle of a
 * found file as `fopen` gives, or -1
 * @see FTEQW engine/common/pr_bgcmd.c PF_search_fopen
 */
export function pfSearchFopen(): void {
  prSetGlobalFloat(OFS_RETURN, -1);
  const entry = prEntryOf();
  if (entry === null) return;
  const found = comFindFile(entry.name);
  if (found === null) return;
  prSetGlobalFloat(
    OFS_RETURN,
    prOpenText(decodeLatin1(found.data.subarray(0, found.size))),
  );
}

/**
 * string(string filename, optional float flags) whichpack = #503: the game
 * directory the file is found in (with `WP_FULLPACKAGEPATH`, `gamedir/pak`
 * for a file in a pak), or the null string
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_whichpack
 */
export function pfWhichpack(): void {
  const origin = comFileOrigin(prGlobalString(OFS_PARM0));
  if (origin === null) {
    prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  const flags = qcvm.prArgc > 1 ? Math.trunc(prGlobalFloat(OFS_PARM1)) : 0;
  const name = origin.pack !== null && flags & WP_FULLPACKAGEPATH ?
    origin.gamedir + "/" + origin.pack :
    origin.gamedir;
  prSetGlobalInt(OFS_RETURN, prSetTempString(name));
}

const GGDI_GAMEDIR = 0;
const GGDI_LOADCOMMAND = 3;

/**
 * string(float n, float prop) getgamedirinfo = #626: a game directory's name
 * or its load command; the other properties are not known here
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_getgamedirinfo
 */
export function pfGetgamedirinfo(): void {
  prSetGlobalInt(OFS_RETURN, 0);
  const index = Math.trunc(prGlobalFloat(OFS_PARM0));
  const prop = Math.trunc(prGlobalFloat(OFS_PARM1));
  const dir = index >= 0 ? comListGameDirs()[index] : undefined;
  if (dir === undefined) return;
  if (prop === GGDI_GAMEDIR) {
    prSetGlobalInt(OFS_RETURN, prSetTempString(dir));
  } else if (prop === GGDI_LOADCOMMAND) {
    prSetGlobalInt(OFS_RETURN, prSetTempString('gamedir "' + dir + '"\n'));
  }
}
