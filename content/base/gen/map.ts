// The base's maps (web-only tooling). The start map is a course made in
// TrenchBroom: its .map, and the .bsp and .lit compiled from it, are committed.
// Each content/base/maps/<name>.json is a room description for room.ts, built
// into maps/<name>.bsp in the pak. Plain TypeScript with no Deno or Node API.

import { type PakFile, Source_Get } from "./lump.ts";
import { Room_Build, Room_Parse, type RoomDescription } from "./room.ts";
import type { Sources } from "./sources.ts";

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
export function Map_SourceName(bspName: string): string {
  return bspName.replace(/\.bsp$/, ".json");
}

/** True for a path under content/base/ that is a map description */
export function Map_IsSource(name: string): boolean {
  return /^maps\/[a-z0-9_]+\.json$/.test(name);
}

/** The parsed and checked description of a map: sources, name in the pak */
export function Map_Describe(
  sources: Sources,
  bspName: string,
): RoomDescription {
  const src = Map_SourceName(bspName);
  const bytes = sources.get(src);
  if (bytes === undefined) throw new Error("Map_Build: missing " + src);
  let desc: unknown;
  try {
    desc = JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    throw new Error(
      "Map_Build: " + src + ": " + (e instanceof Error ? e.message : e),
    );
  }
  return Room_Parse(src, desc);
}

/**
 * sources: what Base_Build takes. Returns the BSP files of BASE_ROOM_NAMES, in
 * that order. Throws on a missing or malformed description.
 */
export function Map_Build(sources: Sources): PakFile[] {
  return BASE_ROOM_NAMES.map((name) => ({
    name: name,
    data: Room_Build(Map_Describe(sources, name)),
  }));
}

/** sources' start.map: the origins of its entities of a class, in its order */
export function Map_StartOrigins(
  sources: Sources,
  classname: string,
): number[][] {
  const map = new TextDecoder().decode(Source_Get(sources, "maps/start.map"));
  const out: number[][] = [];
  for (const entity of map.split('"classname" "').slice(1)) {
    const origin = entity.match(/"origin" "([^"]*)"/);
    if (entity.startsWith(classname + '"') === false) continue;
    if (origin !== null) out.push(origin[1].split(" ").map(Number));
  }
  return out;
}
