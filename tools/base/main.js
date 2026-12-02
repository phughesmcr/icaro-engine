// deno task base-build: builds Icaro's base pak from base/ and writes it to
// <data folder>/icaro/id1/pak0.pak (the data folder is server/data_dir.js's:
// $ICARO_DATA, else ~/.quake). No network. Prints the path, size and SHA-256.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DataDir_Get } from "../../server/data_dir.js";
import { Base_Build, BASE_PAK_PATH } from "./build.js";
import { Base_ReadSources } from "./sources.js";

const sources = Base_ReadSources(
  fileURLToPath(new URL("../../base", import.meta.url)),
);
const pak = Base_Build(sources);

const out = DataDir_Get() + BASE_PAK_PATH;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, pak);

const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", pak));
const hex = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
console.log(
  "Wrote " + out + " (" + pak.byteLength + " bytes, sha256 " + hex + ")",
);
