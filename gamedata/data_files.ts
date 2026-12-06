// Which file of the game data folder (data_dir.ts) answers a URL the browser
// asks for under /static/ (web-only, no C counterpart). The Vite dev and
// preview servers use it (vite.config.ts). The desktop host's -basedir lookup
// (Desktop_CandidateEntries, desktop/files.js) is a separate walk with other
// roots: it tries the shipped dist/ first and knows no game directories.

import { COM_GameDirIsValid } from "../src/platform/sys.ts";

/** The folders of <data> that are not game directories by COM_GameDirIsValid. */
const DATA_BASES = ["id1", "rerelease", "librequake", "icaro"];

/** Whether a name may start a path in the data folder as a game directory. */
export function DataDir_IsGameDir(name: string): boolean {
  return COM_GameDirIsValid(name) ||
    DATA_BASES.includes(String(name).toLowerCase());
}

/**
 * Where the data folder holds a file the browser asks for as /static/<rest>
 * (rest has been through Desktop_SafePath: no dot, empty or dot-dot part).
 * The browser's layouts:
 * - id1's paks (static/pak0.pak, ...) are <data>/id1/pak<N>.pak;
 * - a game directory or base (rerelease/..., librequake/..., icaro/...,
 *   hipnotic/...) is the same path in <data>;
 * - anything else is a loose file of id1 (static/maps/e1m1.bsp,
 *   static/music/track02.ogg): <data>/id1/<rest>.
 * Returns the candidate paths, first match wins; none for a name outside the
 * data folder's layout. Paks match in any case (PAK0.PAK), see DataDir_Find.
 */
export function DataDir_Candidates(rest: string, data: string): string[] {
  if (/^pak\d+\.pak$/i.test(rest)) return [data + "id1/" + rest];
  const slash = rest.indexOf("/");
  const out: string[] = [];
  if (slash > 0 && DataDir_IsGameDir(rest.slice(0, slash))) {
    out.push(data + rest);
  }
  const first = slash > 0 ? rest.slice(0, slash).toLowerCase() : "";
  if (DATA_BASES.includes(first) === false) out.push(data + "id1/" + rest);
  return out;
}
