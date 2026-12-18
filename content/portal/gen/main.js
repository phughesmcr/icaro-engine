// deno task portal-build: builds the portal game's pak from content/portal/
// and writes it to <data folder>/icaro/portal/pak0.pak, a game directory over
// Icaro's base (?base=icaro&game=portal; deno task base-build writes the
// base). Prints the path and size.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../../src/platform/deno/data_dir.ts";
import { Base_ReadSources } from "../../base/gen/sources.js";
import { Portal_Build, PORTAL_PAK_PATH } from "./build.js";

const sources = Base_ReadSources(
  fileURLToPath(new URL("../", import.meta.url)),
);
const pak = Portal_Build(sources);
const out = DataDir_Get() + PORTAL_PAK_PATH;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, pak);
console.log("Wrote " + out + " (" + pak.byteLength + " bytes)");
