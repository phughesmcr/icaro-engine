// Builds the portal game's pak from content/portal/ (README.md; web-only
// tooling): its compiled progs.dat, committed beside its QuakeC, and
// autoexec.cfg. The rest of the game is the base's, under it in the search
// path. No compiler: `deno task base-qc` recompiles progs.dat.

import { Pak_Write } from "../../../tools/formats/pak.js";

/** Where `deno task portal-build` writes the pak, under the data folder */
export const PORTAL_PAK_PATH = "icaro/portal/pak0.pak";

/** content/portal/ holds its server QuakeC here, as the base's qc/ */
export const PORTAL_QC_PREFIX = "qc/";

/** The pak's files, as their paths under content/portal/ */
const PORTAL_PAK_FILES = [
  [PORTAL_QC_PREFIX + "progs.dat", "progs.dat"],
  ["autoexec.cfg", "autoexec.cfg"],
];

/**
 * sources: the Map content/base/gen/sources.js's Base_ReadSources returns for
 * content/portal/. Returns the pak's bytes; throws when a file is missing.
 */
export function Portal_Build(sources) {
  return Pak_Write(PORTAL_PAK_FILES.map(([from, name]) => {
    const data = sources.get(from);
    if (data === undefined) {
      throw new Error("Portal_Build: missing content/portal/" + from);
    }
    return { name, data };
  }));
}
