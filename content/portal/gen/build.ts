// Builds the portal game's pak from content/portal/ (README.md; web-only
// tooling): its compiled progs.dat, committed beside its QuakeC,
// autoexec.cfg, and the portal's sprite, generated (sprite.ts). The rest of the game is the base's, under it in the search
// path. No compiler: `deno task base-qc` recompiles progs.dat.

import { Pak_Write } from "../../../tools/formats/pak.js";
import type { PakFile } from "../../base/gen/lump.ts";
import type { Sources } from "../../base/gen/sources.ts";
import { PORTAL_SPRITE_NAME, PortalSprite_Build } from "./sprite.ts";

/** Where `deno task portal-build` writes the pak, under the data folder */
export const PORTAL_PAK_PATH = "icaro/portal/pak0.pak";

/** content/portal/ holds its server QuakeC here, as the base's qc/ */
export const PORTAL_QC_PREFIX = "qc/";

/** The pak's files, as their paths under content/portal/ */
const PORTAL_PAK_FILES: readonly (readonly [from: string, name: string])[] = [
  [PORTAL_QC_PREFIX + "progs.dat", "progs.dat"],
  ["autoexec.cfg", "autoexec.cfg"],
];

/**
 * sources: what content/base/gen/sources.ts's Base_ReadSources returns for
 * content/portal/. Returns the pak's bytes; throws when a file is missing.
 */
export function Portal_Build(sources: Sources): Uint8Array<ArrayBuffer> {
  const files = PORTAL_PAK_FILES.map(([from, name]): PakFile => {
    const data = sources.get(from);
    if (data === undefined) {
      throw new Error("Portal_Build: missing content/portal/" + from);
    }
    return { name, data };
  });
  files.push({ name: PORTAL_SPRITE_NAME, data: PortalSprite_Build() });
  return Pak_Write(files);
}
