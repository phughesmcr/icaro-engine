// Web-only developer tool, no Quake equivalent: patches a map's entity lump and
// packs it beside LibreQuake's paks, for the netplay scenarios.

import { dev_temp_dir } from "../../dev/temp_dir.ts";

/** A map or pak file's bytes */
export type Bytes = Uint8Array<ArrayBuffer>;

const u32 = (bytes: Bytes, at: number): number =>
  new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true);

/** name to bytes, for every file of a pak */
function readPak(bytes: Bytes): Map<string, Bytes> {
  const files = new Map<string, Bytes>();
  const dir = u32(bytes, 4);
  for (let at = dir; at < dir + u32(bytes, 8); at += 64) {
    const name = new TextDecoder().decode(bytes.subarray(at, at + 56))
      .split("\0")[0];
    const from = u32(bytes, at + 56);
    files.set(name, bytes.subarray(from, from + u32(bytes, at + 60)));
  }
  return files;
}

function writePak(name: string, data: Bytes): Bytes {
  const out = new Uint8Array(12 + data.length + 64);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode("PACK"));
  view.setUint32(4, 12 + data.length, true);
  view.setUint32(8, 64, true);
  out.set(data, 12);
  out.set(new TextEncoder().encode(name), 12 + data.length);
  view.setUint32(12 + data.length + 56, 12, true);
  view.setUint32(12 + data.length + 60, data.length, true);
  return out;
}

/** The map's entities, each as its text block */
export function mapEntities(bsp: Bytes): string[] {
  const at = u32(bsp, 4);
  const text = new TextDecoder("latin1").decode(
    bsp.subarray(at, at + u32(bsp, 8)),
  ).replace(/\0+$/, "");
  return text.match(/\{[^}]*\}/g) ?? [];
}

/** The value of an entity's key, or undefined without one */
export const key = (entity: string, name: string): string | undefined =>
  entity.match(new RegExp('"' + name + '"\\s+"([^"]*)"'))?.[1];

/** The value of a key the entity must have */
export function requireKey(entity: string, name: string): string {
  const value = key(entity, name);
  if (value === undefined) throw new Error("no " + name + " in " + entity);
  return value;
}

/** The first entity (of classname, if given) whose key name is value; throws without one */
export function requireEntity(
  entities: string[],
  name: string,
  value: string,
  classname?: string,
): string {
  const entity = entities.find((e) =>
    key(e, name) === value &&
    (classname === undefined || key(e, "classname") === classname)
  );
  if (entity === undefined) {
    throw new Error(
      `the map has no ${classname ?? "entity"} with ${name} ${value}`,
    );
  }
  return entity;
}

/** The bounds of brush model *model */
export function modelBounds(
  bsp: Bytes,
  model: number,
): { mins: number[]; maxs: number[] } {
  const models = u32(bsp, 4 + 8 * 14);
  const view = new DataView(bsp.buffer, bsp.byteOffset + models + 64 * model);
  const f = (i: number) => view.getFloat32(4 * i, true);
  return { mins: [f(0), f(1), f(2)], maxs: [f(3), f(4), f(5)] };
}

/** Player starts at origin, facing yaw angle */
export const spawns = (origin: string, angle = 0): string[] =>
  ["info_player_start", "info_player_deathmatch"].map((name) =>
    '{\n"classname" "' + name + '"\n"origin" "' + origin + '"\n"angle" "' +
    angle + '"\n}'
  );

/** The map with its entity lump replaced */
export function withEntities(bsp: Bytes, entities: string[]): Bytes {
  const lumpText = new TextEncoder().encode(entities.join("\n") + "\n\0");
  const out = new Uint8Array(bsp.length + lumpText.length);
  out.set(bsp);
  out.set(lumpText, bsp.length);
  const header = new DataView(out.buffer);
  header.setUint32(4, bsp.length, true);
  header.setUint32(8, lumpText.length, true);
  return out;
}

/**
 * The map with its only spawn on its first func_plat, lowered as plats.qc
 * leaves one without a targetname, so the player rides it up from the spawn;
 * a plat holds a player at the top. Its speed is set to speed.
 */
export function spawnOnLift(bsp: Bytes, speed: number): Bytes {
  const entities = mapEntities(bsp);
  const plat = requireEntity(entities, "classname", "func_plat");
  const model = Number(requireKey(plat, "model").slice(1));
  const { mins, maxs } = modelBounds(bsp, model);
  const travel = Number(key(plat, "height") ?? maxs[2] - mins[2] - 8);
  const origin = [
    (mins[0] + maxs[0]) / 2,
    (mins[1] + maxs[1]) / 2,
    maxs[2] - travel + 26,
  ].map(Math.round).join(" ");

  const kept = entities.filter((e) =>
    key(e, "classname")?.startsWith("info_player") !== true
  ).map((e) =>
    e === plat ? e.replace(/"speed"\s+"[^"]*"/, '"speed" "' + speed + '"') : e
  );
  kept.push(...spawns(origin));
  return withEntities(bsp, kept);
}

/** The first pak of a temporary data folder, which `await using` removes */
export type TempPak = AsyncDisposable & { path: string };

/**
 * Makes a temporary folder whose name starts with prefix; build fills it and
 * returns the path of its first pak. The folder is removed if build fails.
 */
export async function tempPak(
  prefix: string,
  build: (dir: string) => Promise<string>,
): Promise<TempPak> {
  await using stack = new AsyncDisposableStack();
  const dir = stack.use(await dev_temp_dir(prefix));
  const path = await build(dir.path);
  const kept = stack.move();
  return { path, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}

/**
 * LibreQuake's paks and one holding map patched by patch(bsp), in a temporary
 * data folder.
 */
export function patchedPak(
  map: string,
  patch: (bsp: Bytes) => Bytes,
): Promise<TempPak> {
  return tempPak("netplay-map-", (to) => writePatched(map, patch, to));
}

async function writePatched(
  map: string,
  patch: (bsp: Bytes) => Bytes,
  to: string,
): Promise<string> {
  const data = Deno.env.get("ICARO_DATA") ??
    (Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE")) + "/.quake";
  const from = data + "/librequake/id1/";
  const name = "maps/" + map + ".bsp";
  let bsp: Bytes | null = null;
  for (let i = 0;; i++) {
    let bytes: Bytes;
    try {
      bytes = await Deno.readFile(from + "pak" + i + ".pak");
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        bsp ??= await Deno.readFile(from + name);
        await Deno.writeFile(
          to + "/pak" + i + ".pak",
          writePak(name, patch(bsp)),
        );
        return to + "/pak0.pak";
      }
      throw error;
    }
    bsp = readPak(bytes).get(name) ?? bsp;
    await Deno.writeFile(to + "/pak" + i + ".pak", bytes);
  }
}
