// The base's maps (web-only tooling). The start map is a course made in
// TrenchBroom: its .map, and the .bsp and .lit compiled from it, are committed.
// Each content/base/maps/<name>.json is a room description for room.js, built
// into maps/<name>.bsp in the pak. Plain JavaScript with no Deno or Node API.

import { Room_Build, Room_Parse } from "./room.js";

/**
 * The maps of the pak, as they are in it. `start` is the servers' default
 * (GD_MAPS.hub), and its finish starts it again; `next` is a room whose
 * trigger_changelevel leads to `start`, for the changelevel tests.
 */
export const BASE_MAP_NAMES = [
  "maps/start.bsp",
  "maps/next.bsp",
];

/** The maps of BASE_MAP_NAMES that are built from a room description */
export const BASE_ROOM_NAMES = ["maps/next.bsp"];

/** The compiled start map, packed as it is */
export const BASE_COMPILED_MAP = ["maps/start.bsp", "maps/start.lit"];

/**
 * What the start map was compiled from, not packed: the .map, and the SHA-256
 * of it and of BASE_COMPILED_MAP, so that an edit without a compile fails a test.
 */
export const BASE_MAP_EDITING = ["maps/start.map", "maps/start.sha256"];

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
 * BSP files of BASE_ROOM_NAMES, in that order. Throws on a missing or
 * malformed description.
 */
export function Map_Build(sources) {
  return BASE_ROOM_NAMES.map((name) => ({
    name: name,
    data: Room_Build(Map_Describe(sources, name)),
  }));
}

/** sources' start.map: the origins of its entities of a class, in its order */
export function Map_StartOrigins(sources, classname) {
  const map = new TextDecoder().decode(sources.get("maps/start.map"));
  const out = [];
  for (const entity of map.split('"classname" "').slice(1)) {
    const origin = entity.match(/"origin" "([^"]*)"/);
    if (entity.startsWith(classname + '"') === false) continue;
    if (origin !== null) out.push(origin[1].split(" ").map(Number));
  }
  return out;
}
