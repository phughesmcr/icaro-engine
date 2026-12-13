// The base's maps (web-only tooling): each content/base/maps/<name>.json is a room
// description for room.js, built into maps/<name>.bsp in the pak. Plain
// JavaScript with no Deno or Node API.

import { Room_Build, Room_Parse } from "./room.js";

/**
 * The maps of the pak, as they are in it. `start` is the servers' default
 * (GD_MAPS.hub); `next` is the room its trigger_changelevel leads to, so a
 * changelevel test has somewhere to go. Neither is a name in id1 or
 * LibreQuake (`end` is id's last map).
 */
export const BASE_MAP_NAMES = [
  "maps/start.bsp",
  "maps/next.bsp",
];

/** The map sources a name in the pak is built from, by path under content/base/ */
export function Map_SourceName(bspName) {
  return bspName.replace(/\.bsp$/, ".json");
}

/** True for a path under content/base/ that is a map description */
export function Map_IsSource(name) {
  return /^maps\/[a-z0-9_]+\.json$/.test(name);
}

/** The parsed and checked description of a map: sources, name in the pak */
export function Map_Describe(sources, bspName) {
  const src = Map_SourceName(bspName);
  const bytes = sources.get(src);
  if (bytes === undefined) throw new Error("Map_Build: missing " + src);
  let desc;
  try {
    desc = JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    throw new Error("Map_Build: " + src + ": " + e.message);
  }
  return Room_Parse(src, desc);
}

/**
 * sources: the Map Base_Build takes. Returns an array of { name, data }, the
 * BSP files of BASE_MAP_NAMES, in that order. Throws on a missing or
 * malformed description.
 */
export function Map_Build(sources) {
  return BASE_MAP_NAMES.map((name) => ({
    name: name,
    data: Room_Build(Map_Describe(sources, name)),
  }));
}
