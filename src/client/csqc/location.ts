// Origin: FTEQW engine/client/zqtp.c; FTEQW engine/client/pr_csqc.c
/**
 * `getlocationname(vector)`: the name of the place a point is in, from the
 * map's location file (`locs/<map>.loc`, ZQuake's and FTEQW's: a line is
 * `x y z name` in eighths of a unit, or `minx,miny,minz,maxx,maxy,maxz,name`
 * for a box). The nearest place answers, a box's own point first; a map
 * with no file, or no map, answers `someplace`, which FTEQW's
 * `tp_name_someplace` does.
 *
 * Deviations: FTEQW loads the file for a multiplayer map only; here it loads
 * on the first call for each map. Its names are macro-expanded ("$loc"
 * and the like); they are given as written.
 *
 * @module
 */

import { comLoadFileAsString } from "../../fs/game_files.ts";
import { OFS_PARM0, OFS_RETURN } from "../../vm/opcodes.ts";
import {
  type Builtin,
  prGlobalVector,
  prSetGlobalInt,
} from "../../vm/progs.ts";
import { prSetTempString } from "../../vm/progs_strings.ts";
import { cl } from "../session.ts";

/** A place: its box, and what it is called */
export interface Loc {
  min: Float64Array;
  max: Float64Array;
  name: string;
}

/** What FTEQW answers with no place to name */
const SOMEPLACE = "someplace";
/** Most places a file gives */
const MAX_LOCS = 4096;
/** A file is read to this many characters */
const MAX_FILE = 1 << 20;
/** A name is cut to this, as FTEQW's `MAX_LOC_NAME` */
const MAX_PLACE_NAME = 64;

let locs: Loc[] = [];
let loadedFor = "";

/** Forgets the places, when the program unloads */
export function csqcLocClear(): void {
  locs = [];
  loadedFor = "";
}

/** The number a line's field starts with, or null (C's strtod, no more) */
function number(field: string): number | null {
  const n = Number(field.trim());
  return field.trim() !== "" && Number.isFinite(n) ? n : null;
}

/** A name, with the quotes a box's line may put round it taken off */
function placeName(text: string): string {
  const t = text.trim();
  const q = t.startsWith('"') ? t.indexOf('"', 1) : -1;
  return (q === -1 ? t : t.slice(1, q)).slice(0, MAX_PLACE_NAME);
}

/**
 * Parses a location file.
 * @see FTEQW engine/client/zqtp.c TP_LoadLocFile
 */
export function csqcLocParse(text: string): Loc[] {
  const out: Loc[] = [];
  for (const raw of text.split("\n")) {
    if (out.length >= MAX_LOCS) break;
    const line = raw.replace(/\r/g, "");
    const comma = line.indexOf(",");
    const space = line.indexOf(" ");
    if (comma !== -1 && (space === -1 || comma < space)) {
      const parts = line.split(",");
      if (parts.length < 7) continue;
      const v = parts.slice(0, 6).map(number);
      if (v.some((x) => x === null)) continue;
      const n = v as number[];
      out.push({
        min: Float64Array.of(
          Math.min(n[0], n[3]),
          Math.min(n[1], n[4]),
          Math.min(n[2], n[5]),
        ),
        max: Float64Array.of(
          Math.max(n[0], n[3]),
          Math.max(n[1], n[4]),
          Math.max(n[2], n[5]),
        ),
        name: placeName(parts.slice(6).join(",")),
      });
      continue;
    }
    const words = line.trim().split(/\s+/);
    if (words.length < 4) continue;
    const x = number(words[0]);
    const y = number(words[1]);
    const z = number(words[2]);
    if (x === null || y === null || z === null) continue;
    const p = Float64Array.of(
      Math.trunc(x) / 8,
      Math.trunc(y) / 8,
      Math.trunc(z) / 8,
    );
    out.push({
      min: p,
      max: p,
      name: words.slice(3).join(" ").slice(0, MAX_PLACE_NAME),
    });
  }
  return out;
}

/** The places of the map being played, loaded once for each */
function placesOfMap(): Loc[] {
  const world = cl.worldmodel;
  const map = world === null ?
    "" :
    world.name.replace(/^maps\//, "").replace(/\.bsp$/i, "");
  if (map !== loadedFor) {
    loadedFor = map;
    let text = map === "" ? null : comLoadFileAsString("locs/" + map + ".loc");
    if (text !== null && text.length > MAX_FILE) text = text.slice(0, MAX_FILE);
    locs = text === null ? [] : csqcLocParse(text);
  }
  return locs;
}

/**
 * The name of the place nearest to a point: a box the point is in first, else
 * the nearest, and `someplace` when there are none.
 * @see FTEQW engine/client/zqtp.c TP_LocationName
 */
export function csqcLocNearest(
  places: readonly Loc[],
  x: number,
  y: number,
  z: number,
): string {
  if (places.length === 0) return SOMEPLACE;
  let best = 0;
  let bestDist = 9999999;
  for (let i = 0; i < places.length; i++) {
    const l = places[i];
    // the nearest point of the box, and how far the point is from it
    const dx = x - Math.min(Math.max(x, l.min[0]), l.max[0]);
    const dy = y - Math.min(Math.max(y, l.min[1]), l.max[1]);
    const dz = z - Math.min(Math.max(z, l.min[2]), l.max[2]);
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
      // inside it: the first place that holds the point wins
      if (dist < 0.01) break;
    }
  }
  return places[best].name;
}

/**
 * string(vector) getlocationname
 * @see FTEQW engine/client/pr_csqc.c PF_getlocationname
 */
function pfGetlocationname(): void {
  const p = prGlobalVector(OFS_PARM0);
  prSetGlobalInt(
    OFS_RETURN,
    prSetTempString(csqcLocNearest(placesOfMap(), p[0], p[1], p[2])),
  );
}

/** The builtins of this file: by name, as FTEQW has no number for it */
export const csqcLocRows: [string, Builtin, number][] = [
  ["getlocationname", pfGetlocationname, 0],
];
