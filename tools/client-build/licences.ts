// The licence texts the site serves as one file, which the launcher links: the
// engine's GPL, then those of every library the build bundles. build.ts writes
// it into dist/, and the dev server makes it on request (tools/vite/plugins.ts).

import { ICARO_SOURCE_URL } from "../../src/platform/source_url.ts";
import { BUNDLED_PACKAGES } from "./bundle.ts";

/** The file's path in dist/ (apps/web/src/intro.ts links it). */
export const CLIENT_LICENCES_FILE = "static/licences.txt";

const RULE = "=".repeat(72);

export interface Licence {
  title: string;
  text: string;
}

/** The version a package.json gives, or null if that isn't a string */
function packageVersion(json: string): string | null {
  const manifest: unknown = JSON.parse(json);
  return typeof manifest === "object" && manifest !== null &&
      "version" in manifest && typeof manifest.version === "string" ?
    manifest.version :
    null;
}

/**
 * The licence texts: one for each LICENSE file in
 * a library's folder under vendor/ (paths, repository paths that may hold
 * others), and one for each npm package the page bundles. Client_SourceMap
 * lets the bundle hold nothing else. read(path) resolves to a repository
 * file's text. Throws if a library has no licence.
 */
export async function Client_LibraryLicences(
  paths: string[],
  read: (path: string) => Promise<string>,
): Promise<Licence[]> {
  const vendored = new Map<string, string[]>();
  for (const path of paths.toSorted()) {
    const parts = path.split("/");
    if (parts[0] !== "vendor" || parts.length < 3) continue;
    const texts = vendored.getOrInsertComputed(parts[1], () => []);
    if (parts.length === 3 && parts[2].startsWith("LICENSE")) texts.push(path);
  }
  const licences: Licence[] = [];
  for (const name of BUNDLED_PACKAGES) {
    const dir = "node_modules/" + name + "/";
    const version = packageVersion(await read(dir + "package.json"));
    if (version === null) {
      throw new Error(dir + "package.json: version isn't a string");
    }
    licences.push({
      title: name + " " + version,
      text: await read(dir + "LICENSE"),
    });
  }
  for (const [library, texts] of vendored) {
    if (texts.length === 0) {
      throw new Error("vendor/" + library + "/ has no LICENSE file");
    }
    for (const path of texts) {
      licences.push({
        title: path.slice("vendor/".length),
        text: await read(path),
      });
    }
  }
  return licences;
}

/**
 * The whole file. gpl is LICENSE's text, licences Client_LibraryLicences's
 * list, and commit the one the build was made from, whose source the file
 * links, or null when the build isn't exactly what a commit holds.
 */
export function Client_LicencesText(
  gpl: string,
  licences: Licence[],
  commit: string | null,
): string {
  const source = commit === null ?
    ICARO_SOURCE_URL + "\n(this build has changes that no commit there holds)" :
    ICARO_SOURCE_URL + "/tree/" + commit;
  const section = (title: string, text: string) =>
    RULE + "\n" + title + "\n" + RULE + "\n\n" +
    text.replaceAll("\r\n", "\n").trim() + "\n";
  // a byte order mark, as a plain server may name no charset
  return "﻿" + [
    "Icaro Engine is free software under the GNU General Public License,\n" +
    "version 2. It comes with no warranty. A game made with Icaro may hold\n" +
    "files under other terms, which this page doesn't cover.\n\n" +
    "Source code:\n" + source + "\n\n" +
    "THIRD_PARTY.md there lists the projects Icaro is ported from. The\n" +
    "licence, and those of the libraries built into Icaro, follow:\n\n" +
    ["GNU General Public License, version 2", ...licences.map((l) => l.title)]
      .map((title) => "- " + title + "\n").join(""),
    section("GNU General Public License, version 2", gpl),
    ...licences.map(({ title, text }) => section(title, text)),
  ].join("\n");
}
