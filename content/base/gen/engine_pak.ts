// Builds Icaro's engine pak: the assets every game uses and only Icaro has,
// mounted below every game's paks (src/fs/game_files.ts COM_AddEnginePak). Today
// that is the main menu's Continue row. One pure function, like build.ts: the
// sources under content/base/engine/ in, the pak's bytes out. The same bytes on every
// platform, so no CompressionStream (its output is the platform's zlib's).

import { Pak_Write } from "../../../tools/formats/pak.js";
import { Png_EncodeStored } from "../../../tools/formats/png.js";
import type { PakFile } from "./lump.ts";
import type { Sources } from "./sources.ts";

/**
 * Where the pak goes, under the data folder and static/: outside any id1/, so
 * no game directory holds it. src/fs/game_files.ts (COM_ENGINE_PAK_URL) and sw.js
 * repeat it, because neither can import tools/; tests/platform/pak_prefetch_test.ts and
 * apps/web/tests/sw_test.js check that they agree.
 */
export const ENGINE_PAK_PATH = "icaro/engine.pak";

export const ENGINE_PAK_BUDGET = 256 * 1024;

/** The engine pak's sources, under base/; the base pak leaves them out */
export const ENGINE_SOURCE_PREFIX = "engine/";

/**
 * Each source and the name it has in the pak. Every name is under icaro/: any
 * pak outranks every loose file (COM_FindFile), so a name like gfx/... would
 * hide a mod's or LibreQuake's own loose file.
 */
export const ENGINE_PICTURES = [
  { source: "engine/menu/continue.txt", name: "icaro/menu/continue.png" },
];

/** A picture: 4 bytes a pixel, row by row */
export interface Picture {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/**
 * Parses a picture source: ";" comment lines, "size <width> <height>",
 * "colour <char> <rrggbbaa>" lines and one "row <pixels>" line per pixel row,
 * "." transparent and a short row transparent to its end. Throws on anything else.
 */
export function Picture_Parse(text: string): Picture {
  let width = 0;
  let height = 0;
  let rgba: Uint8Array | null = null;
  let y = 0;
  const colours = new Map<string, readonly number[]>([[".", [0, 0, 0, 0]]]);
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i];
    if (line === "" || line.startsWith(";")) continue;
    const fail: (message: string) => never = (message) => {
      throw new Error("Picture_Parse: line " + (i + 1) + ": " + message);
    };

    let m = /^size (\d+) (\d+)$/.exec(line);
    if (m !== null) {
      if (rgba !== null) fail("a second size");
      width = Number(m[1]);
      height = Number(m[2]);
      if (width === 0 || height === 0) fail("an empty picture");
      rgba = new Uint8Array(width * height * 4);
      continue;
    }

    m = /^colour (\S) ([0-9a-f]{8})$/.exec(line);
    if (m !== null) {
      const [, char, hex] = m;
      if (colours.has(char)) fail("colour " + char + " twice");
      colours.set(
        char,
        [0, 2, 4, 6].map((o) => parseInt(hex.slice(o, o + 2), 16)),
      );
      continue;
    }

    m = /^row (\S+)$/.exec(line);
    if (m === null) fail("not understood: " + JSON.stringify(line));
    if (rgba === null) fail("a row before the size");
    if (y >= height) fail("more than " + height + " rows");
    if (m[1].length > width) fail("a row wider than " + width);
    for (let x = 0; x < m[1].length; x++) {
      const colour = colours.get(m[1][x]);
      if (colour === undefined) fail("no colour " + m[1][x]);
      rgba.set(colour, (y * width + x) * 4);
    }
    y++;
  }
  if (rgba === null || y !== height) {
    throw new Error("Picture_Parse: " + y + " rows, not " + height);
  }
  return { width, height, rgba };
}

/**
 * sources: content/base/ as Base_ReadSources returns it; only ENGINE_SOURCE_PREFIX is
 * read. Returns the pak's bytes. Throws when a source is missing or
 * unexpected, or the pak is over ENGINE_PAK_BUDGET. It carries no
 * BASE_MODULE_FILE: it is mounted under every base, so the file would choose a
 * module for Quake too. COM_AddEnginePak keeps com_modified as it was.
 */
export function EnginePak_Build(sources: Sources): Uint8Array<ArrayBuffer> {
  for (const name of sources.keys()) {
    if (
      name.startsWith(ENGINE_SOURCE_PREFIX) &&
      ENGINE_PICTURES.some((p) => p.source === name) === false
    ) {
      throw new Error("EnginePak_Build: unexpected source " + name);
    }
  }

  const entries = ENGINE_PICTURES.map(({ source, name }): PakFile => {
    const data = sources.get(source);
    if (data === undefined) {
      throw new Error("EnginePak_Build: missing " + source);
    }
    const { width, height, rgba } = Picture_Parse(
      new TextDecoder().decode(data),
    );
    return { name, data: Png_EncodeStored(width, height, rgba) };
  });

  const pak = Pak_Write(entries);
  if (pak.byteLength > ENGINE_PAK_BUDGET) {
    throw new Error(
      "EnginePak_Build: " + pak.byteLength + " bytes is over the " +
        ENGINE_PAK_BUDGET + "-byte budget",
    );
  }
  return pak;
}
