// Origin: Icaro
// The server's EntityGame (src/game-api/entity_game.ts): what a TypeScript
// game's handlers call. svInit hands it to GameModule.install once; it lasts
// as long as the realm and serves each map's table, so a game registers once
// and resets what it keeps in onMapStart.
// docs/design/stage-7-entity-store.md, "The game API".

import { type Entity, entityIndex } from "@phughesmcr/miski";
import type { EntityGame } from "../game-api/entity_game.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import {
  edAlloc,
  edFindFieldOffset,
  edFree,
  prExtfields,
} from "../vm/edict.ts";
import {
  hdHandle,
  hdOnMapStart,
  hdRegisterPhysics,
  hdRegisterSpawn,
  hdRegisterThink,
  hdRegisterTouch,
} from "../vm/handlers.ts";
import {
  type Edict,
  edRows,
  prAppendString,
  prEdicts,
  prGetString,
} from "../vm/progs.ts";
import {
  svCenterPrint,
  svPrecacheModel,
  svPrecacheSound,
  svSetModel,
  svSetSize,
  svSound,
  svSprint,
} from "./builtins/server_builtins.ts";
import { svGameMessages } from "./messages.ts";
import { sv, svs } from "./state.ts";
import { svLinkEdict } from "../sim/world.ts";

/** getEntity's handle for a slot never claimed or outside the table */
const NO_ENTITY = 0xFFFFFFFF as Entity;

// a string setString stored this map, by text: the string table only grows,
// so a repeated value reuses its offset (cleared at each map's start)
const strings = new Map<string, number>();

function edictOf(ent: Entity): Edict {
  const e = sv.edicts![entityIndex(ent)];
  if (e === undefined) {
    throw new Error("EntityGame: entity " + ent + " is outside the table");
  }
  return e;
}

function engineString(value: string): number {
  let ofs = strings.get(value);
  if (ofs === undefined) {
    ofs = prAppendString(value);
    strings.set(value, ofs);
  }
  return ofs;
}

/** The server's entity API, one for the realm */
export const svEntityGame: EntityGame = {
  registerSpawn: hdRegisterSpawn,
  registerThink: hdRegisterThink,
  registerTouch: hdRegisterTouch,
  registerPhysics: hdRegisterPhysics,
  onMapStart: hdOnMapStart,

  spawn: () => hdHandle(edAlloc()),
  remove: (ent) => edFree(edictOf(ent)),
  isAlive(ent) {
    const rows = edRows(prEdicts());
    return rows !== null && rows.world.entities.isActive(ent);
  },
  isClient(ent) {
    const n = entityIndex(ent);
    return n >= 1 && n <= svs.maxclients;
  },
  time: () => sv.time,

  field: (name) => edFindFieldOffset(name),
  getFloat: (ent, ofs) => edictOf(ent)._floatView[ofs],
  setFloat(ent, ofs, value) {
    edictOf(ent)._floatView[ofs] = value;
  },
  getString: (ent, ofs) => prGetString(edictOf(ent)._intView[ofs]),
  setString(ent, ofs, value) {
    edictOf(ent)._intView[ofs] = value === "" ? 0 : engineString(value);
  },
  getEntity(ent, ofs) {
    const n = edictOf(ent)._intView[ofs];
    const rows = edRows(prEdicts());
    if (rows === null || n < 0 || n >= sv.numEdicts) return NO_ENTITY;
    return rows.handles[n] as Entity;
  },
  setEntity(ent, ofs, value) {
    if (value === NO_ENTITY) {
      throw new Error("EntityGame.setEntity: no entity");
    }
    edictOf(ent)._intView[ofs] = entityIndex(value);
  },
  getVector(ent, ofs, out) {
    const f = edictOf(ent)._floatView;
    out[0] = f[ofs];
    out[1] = f[ofs + 1];
    out[2] = f[ofs + 2];
  },
  setVector(ent, ofs, value: Vec3Read) {
    const f = edictOf(ent)._floatView;
    f[ofs] = value[0];
    f[ofs + 1] = value[1];
    f[ofs + 2] = value[2];
  },

  precacheModel: (name) => svPrecacheModel(name),
  precacheSound: (name) => svPrecacheSound(name),
  setModel: (ent, name) => svSetModel(edictOf(ent), name, engineString(name)),
  setSize: (ent, mins, maxs) => svSetSize(edictOf(ent), mins, maxs),
  setSolid(ent, solid) {
    edictOf(ent).v.solid = solid;
  },
  link: (ent, touchTriggers) =>
    svLinkEdict(sv.world, edictOf(ent), touchTriggers),
  sound: (ent, channel, sample, volume, attenuation) =>
    svSound(edictOf(ent), channel, sample, (volume * 255) | 0, attenuation),

  setThink(ent, think) {
    const e = edictOf(ent);
    e.tsThink = think;
    e.v.think = 0; // so later QuakeC that assigns .think takes over
  },
  setNextThink(ent, time) {
    edictOf(ent).v.nextthink = time;
  },
  setTouch(ent, touch) {
    const e = edictOf(ent);
    e.tsTouch = touch;
    e.v.touch = 0;
  },
  setPhysics(ent, physics) {
    const e = edictOf(ent);
    e.tsPhysics = physics;
    const field = prExtfields.customphysics;
    if (field >= 0) e._fieldAccessor.setInt32(field, 0);
  },

  print: (client, text) => svSprint(entityIndex(client), text),
  centerPrint: (client, text) => svCenterPrint(entityIndex(client), text),
  messages: svGameMessages,
};

// each map's strings are the new program's
hdOnMapStart(() => strings.clear());
