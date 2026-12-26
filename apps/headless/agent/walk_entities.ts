// Origin: Icaro
// The entities of a map that its walk graph (walk_grid.ts) marks or stands
// on, read from the entity lump as the server would spawn them.

import type { DModel } from "../../../src/sim/model/types.ts";
import {
  SPAWNFLAG_NOT_DEATHMATCH,
  SPAWNFLAG_NOT_EASY,
  SPAWNFLAG_NOT_HARD,
  SPAWNFLAG_NOT_MEDIUM,
} from "../../../src/sim/edict_constants.ts";

// doors.qc
const DOOR_GOLD_KEY = 8;
const DOOR_SILVER_KEY = 16;
const SECRET_YES_SHOOT = 16;

/** Which entities a game spawns, as edLoadFromFile decides */
export interface NavSpawnFilter {
  skill: number;
  deathmatch: boolean;
}

/** How a door or plat is opened (doorOpens) */
type NavOpens =
  | "trigger_or_shoot"
  | "trigger"
  | "shoot"
  | "gold_key"
  | "silver_key"
  | "touch";

/** An entity that targets a door or plat */
interface NavActivator {
  classname: string;
  /** its index in NavGraph.ents, or -1 */
  ent: number;
  message: string | null;
  /** its brush submodel (*n), or -1 */
  model: number;
}

interface NavEntBase {
  targetname: string | null;
  target: string | null;
  /** brush submodel (*n), or -1 */
  model: number;
  origin: number[];
  message: string | null;
}

/** An entity with a submodel */
interface NavBrushEnt extends NavEntBase {
  /** the submodel's box in map position */
  mins: number[];
  maxs: number[];
}

/** A brush entity that marks the nodes at it (markNodes) */
interface NavMarkingEnt extends NavBrushEnt {
  /** how many it marks */
  nodes: number;
}

interface NavWall extends NavBrushEnt {
  classname: "func_wall";
}

interface NavButton extends NavMarkingEnt {
  classname: "func_button";
}

export interface NavDoor extends NavMarkingEnt {
  classname: "func_door" | "func_door_secret";
  opens: NavOpens;
  activators: NavActivator[];
}

export interface NavPlat extends NavBrushEnt {
  classname: "func_plat";
  opens: NavOpens;
  activators: NavActivator[];
  /** how far it lowers */
  drop: number;
}

export interface NavTeleporter extends NavMarkingEnt {
  classname: "trigger_teleport";
  /** the node at its destination, or -1 */
  destNode: number;
}

export interface NavExit extends NavMarkingEnt {
  classname: "trigger_changelevel";
  /** the map it leads to */
  map: string | null;
}

interface NavTeleportDest extends NavEntBase {
  classname: "info_teleport_destination";
  /** a point has no box */
  mins: number[] | null;
  maxs: number[] | null;
  /** where the player lands */
  dest: number[];
}

/** An entity that opens: the ones with `opens` and `activators` */
export type NavOpenable = NavDoor | NavPlat;

/** An entity that marks nodes: the ones with `nodes` */
export type NavMarker = NavButton | NavDoor | NavTeleporter | NavExit;

/** An entity of the map the graph marks or stands on, by classname */
export type NavEnt = NavMarker | NavPlat | NavWall | NavTeleportDest;

/** The map's entities, and the indices of those with each targetname */
export interface NavEntities {
  ents: NavEnt[];
  byTargetname: ReadonlyMap<string, readonly number[]>;
}

/** An entity lump entry: its keys and values */
type NavLumpEnt = Record<string, string | undefined>;

// The entity lump as a list of key/value objects (edParseEdict's input)
function parseEntities(text: string | null): NavLumpEnt[] {
  const out: NavLumpEnt[] = [];
  if (text === null) {
    return out;
  }

  const re = /"([^"]*)"|([{}])/g;
  let cur: NavLumpEnt | null = null,
    key: string | null = null,
    m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[2] === "{") {
      cur = {};
      key = null;
    } else if (m[2] === "}") {
      if (cur !== null) {
        out.push(cur);
      }
      cur = null;
    } else if (cur !== null) {
      if (key === null) {
        key = m[1];
      } else {
        cur[key] = m[1];
        key = null;
      }
    }
  }

  return out;
}

// edLoadFromFile's skill and deathmatch filter
function entitySpawns(e: NavLumpEnt, opts: NavSpawnFilter): boolean {
  const sf = e.spawnflags !== undefined ? (parseInt(e.spawnflags) | 0) : 0;
  if (opts.deathmatch === true) {
    return (sf & SPAWNFLAG_NOT_DEATHMATCH) === 0;
  }
  if (opts.skill === 0) {
    return (sf & SPAWNFLAG_NOT_EASY) === 0;
  }
  if (opts.skill === 1) {
    return (sf & SPAWNFLAG_NOT_MEDIUM) === 0;
  }
  return (sf & SPAWNFLAG_NOT_HARD) === 0;
}

function parseVec(s: string | undefined): number[] {
  const v = [0, 0, 0];
  if (s === undefined) {
    return v;
  }
  const p = s.trim().split(/\s+/);
  for (let i = 0; i < 3 && i < p.length; i++) {
    v[i] = Number(p[i]) || 0;
  }
  return v;
}

// How a door or plat is opened, from doors.qc and plats.qc spawn functions
function doorOpens(e: NavLumpEnt): NavOpens {
  const sf = e.spawnflags !== undefined ? (parseInt(e.spawnflags) | 0) : 0;
  if (e.classname === "func_door_secret") {
    if (e.targetname !== undefined) {
      return (sf & SECRET_YES_SHOOT) !== 0 ? "trigger_or_shoot" : "trigger";
    }
    return "shoot";
  }

  if (e.classname === "func_door") {
    if ((sf & DOOR_GOLD_KEY) !== 0) {
      return "gold_key";
    }
    if ((sf & DOOR_SILVER_KEY) !== 0) {
      return "silver_key";
    }
    if (e.health !== undefined && Number(e.health) > 0) {
      return "shoot";
    }
  }

  return e.targetname !== undefined ? "trigger" : "touch";
}

/** The number n of a "*n" model key, or -1 */
function submodelNumber(e: NavLumpEnt): number {
  return e.model?.charAt(0) === "*" ? parseInt(e.model.slice(1)) : -1;
}

/** Where a teleport destination puts the player */
function landingPoint(e: NavLumpEnt, origin: readonly number[]): number[] {
  // misc.qc / triggers.qc: origin + '0 0 27', then the player is
  // put 32 units forward along mangle
  const yaw = e.angle !== undefined ?
    Number(e.angle) :
    parseVec(e.mangle ?? e.angles)[1];
  const a = yaw * Math.PI / 180;
  return [
    origin[0] + 32 * Math.cos(a),
    origin[1] + 32 * Math.sin(a),
    origin[2] + 27,
  ];
}

/** The graph's record of a lump entity, or null if it has no use for it */
function navEntity(
  e: NavLumpEnt,
  submodels: readonly DModel[],
): NavEnt | null {
  const n = submodelNumber(e);
  const sm = n > 0 ? submodels[n] : undefined;
  if (sm === undefined && e.classname !== "info_teleport_destination") {
    return null;
  }

  const origin = parseVec(e.origin);
  const base: NavEntBase = {
    targetname: e.targetname ?? null,
    target: e.target ?? null,
    model: sm !== undefined ? n : -1,
    origin,
    message: e.message ?? null,
  };
  const box = sm !== undefined ?
    {
      mins: origin.map((v, k) => sm.mins[k] + v),
      maxs: origin.map((v, k) => sm.maxs[k] + v),
    } :
    null;
  if (e.classname === "info_teleport_destination") {
    return {
      classname: e.classname,
      ...base,
      mins: box?.mins ?? null,
      maxs: box?.maxs ?? null,
      dest: landingPoint(e, origin),
    };
  }
  if (box === null) return null;

  const { classname } = e;
  switch (classname) {
    case "func_wall":
      return { classname, ...base, ...box };
    case "func_button":
      return { classname, ...base, ...box, nodes: 0 };
    case "func_door":
    case "func_door_secret":
      return {
        classname,
        ...base,
        ...box,
        nodes: 0,
        opens: doorOpens(e),
        activators: [],
      };
    case "func_plat": {
      // plats.qc: pos2_z = origin_z - height, or size_z - 8
      // (a height of 0 counts as unset, as in the QuakeC's if ( self.height ))
      const drop = e.height !== undefined && Number(e.height) !== 0 ?
        Number(e.height) :
        (box.maxs[2] - box.mins[2]) - 8;
      return {
        classname,
        ...base,
        ...box,
        opens: doorOpens(e),
        activators: [],
        drop,
      };
    }
    case "trigger_teleport":
      return { classname, ...base, ...box, nodes: 0, destNode: -1 };
    case "trigger_changelevel":
      return { classname, ...base, ...box, nodes: 0, map: e.map ?? null };
    default:
      return null;
  }
}

/**
 * Reads the entities the graph uses from a map's entity lump, with who fires
 * each door and plat.
 */
export function navEntities(
  text: string | null,
  submodels: readonly DModel[],
  opts: NavSpawnFilter,
): NavEntities {
  const lump = parseEntities(text).filter((e) => entitySpawns(e, opts));
  const ents: NavEnt[] = [];
  const byTargetname = new Map<string, number[]>();
  const lumpToEnt = new Map<NavLumpEnt, number>();
  for (const e of lump) {
    const rec = navEntity(e, submodels);
    if (rec === null) continue;
    lumpToEnt.set(e, ents.length);
    if (rec.targetname !== null) {
      const named = byTargetname.get(rec.targetname);
      if (named === undefined) byTargetname.set(rec.targetname, [ents.length]);
      else named.push(ents.length);
    }
    ents.push(rec);
  }

  // Who fires each door or plat: any lump entity that targets it
  for (const e of lump) {
    for (const name of [e.target, e.killtarget]) {
      if (name === undefined) continue;
      for (const j of byTargetname.get(name) ?? []) {
        const rec = ents[j];
        if (!("opens" in rec)) continue;
        rec.activators.push({
          classname: e.classname ?? "",
          ent: lumpToEnt.get(e) ?? -1,
          message: e.message ?? null,
          model: submodelNumber(e),
        });
      }
    }
  }

  return { ents, byTargetname };
}
