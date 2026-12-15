// Origin: Icaro
// TypeScript entities' spawn, think, touch and physics handlers, which a game
// registers once through the game API (src/server/entity_game.ts). An edict
// holds a handler's id (Edict.tsThink, tsTouch, tsPhysics; 0 for none), as it
// holds what is not a field. A non-zero QuakeC think, touch or customphysics
// word wins; a zero word runs the TS id. docs/design/stage-7-entity-store.md,
// "Think and touch" and "Physics hooks".

import type { Entity } from "@phughesmcr/miski";
import { prExecuteProgram } from "./exec.ts";
import { type Edict, edRows, prEdicts } from "./progs.ts";

type Think = (self: Entity) => void;
type Touch = (self: Entity, other: Entity) => void;

// id 0 is "none" in each list
const thinkNames: string[] = [""];
const thinks: (Think | null)[] = [null];
const touchNames: string[] = [""];
const touches: (Touch | null)[] = [null];
const physicsNames: string[] = [""];
const physics: (Think | null)[] = [null];
const spawns = new Map<string, Think>();
const mapStarts: (() => void)[] = [];

/** A think handler's id, by a name saves keep; a name registers once */
export function hdRegisterThink(name: string, think: Think): number {
  if (name === "" || thinkNames.includes(name)) {
    throw new Error('registerThink: "' + name + '" is taken');
  }
  thinkNames.push(name);
  thinks.push(think);
  return thinks.length - 1;
}

/** A touch handler's id, by a name saves keep; a name registers once */
export function hdRegisterTouch(name: string, touch: Touch): number {
  if (name === "" || touchNames.includes(name)) {
    throw new Error('registerTouch: "' + name + '" is taken');
  }
  touchNames.push(name);
  touches.push(touch);
  return touches.length - 1;
}

/** A physics handler's id, by a name saves keep; a name registers once */
export function hdRegisterPhysics(name: string, run: Think): number {
  if (name === "" || physicsNames.includes(name)) {
    throw new Error('registerPhysics: "' + name + '" is taken');
  }
  physicsNames.push(name);
  physics.push(run);
  return physics.length - 1;
}

/** A spawn function for a classname; a classname registers once */
export function hdRegisterSpawn(classname: string, spawn: Think): void {
  if (spawns.has(classname)) {
    throw new Error('registerSpawn: "' + classname + '" is taken');
  }
  spawns.set(classname, spawn);
}

/** Called after the program loads, before the map's entities spawn */
export function hdOnMapStart(start: () => void): void {
  mapStarts.push(start);
}

/** svSpawnServer: each game's onMapStart, in the order they registered */
export function hdMapStart(): void {
  for (let i = 0; i < mapStarts.length; i++) mapStarts[i]();
}

/** A live edict's handle in the active table */
export function hdHandle(ent: Edict): Entity {
  const rows = edRows(prEdicts());
  if (rows === null) {
    throw new Error("TS handlers: the edict table has no Miski world");
  }
  return rows.handles[ent.index] as Entity;
}

/**
 * edLoadFromFile: runs the TS spawn function for a classname QuakeC has none
 * for; false if there is none
 */
export function hdSpawn(ent: Edict, classname: string): boolean {
  const spawn = spawns.get(classname);
  if (spawn === undefined) return false;
  spawn(hdHandle(ent));
  return true;
}

/** Whether an edict has a touch to run: its QuakeC word, or a TS id */
export function edHasTouch(ent: Edict): boolean {
  return ent.v.touch !== 0 || ent.tsTouch !== 0;
}

/**
 * Runs self's touch with other: its QuakeC word if non-zero, else its TS id.
 * The caller sets QuakeC's globals, as for the word alone.
 */
export function edCallTouch(self: Edict, other: Edict): void {
  const word = self.v.touch;
  if (word !== 0 || self.tsTouch === 0) {
    prExecuteProgram(word);
    return;
  }
  touches[self.tsTouch]!(hdHandle(self), hdHandle(other));
}

/**
 * Runs an edict's think: its QuakeC word if non-zero, else its TS id. With
 * neither, prExecuteProgram(0) keeps the "NULL function" Host_Error.
 */
export function edCallThink(ent: Edict): void {
  const word = ent.v.think;
  if (word !== 0 || ent.tsThink === 0) {
    prExecuteProgram(word);
    return;
  }
  thinks[ent.tsThink]!(hdHandle(ent));
}

/** A think id's name, for a save; "" for none */
export function hdThinkName(id: number): string {
  return id > 0 && id < thinkNames.length ? thinkNames[id] : "";
}

/** A touch id's name, for a save; "" for none */
export function hdTouchName(id: number): string {
  return id > 0 && id < touchNames.length ? touchNames[id] : "";
}

/** A think's id by name, for a load; 0 if none has it */
export function hdThinkByName(name: string): number {
  const i = thinkNames.indexOf(name);
  return i > 0 ? i : 0;
}

/** A touch's id by name, for a load; 0 if none has it */
export function hdTouchByName(name: string): number {
  const i = touchNames.indexOf(name);
  return i > 0 ? i : 0;
}

/**
 * Whether an edict has custom physics, which replaces its movetype's: a
 * non-zero .customphysics word (`word`, 0 when the program has no such
 * field), or a TS physics id. Either keeps a player off Stage 5's pmove
 * step (svPmoveMovable), which runs only when neither is set.
 */
export function edHasPhysics(ent: Edict, word: number): boolean {
  return word !== 0 || ent.tsPhysics !== 0;
}

/**
 * svRunCustomPhysics: runs an edict's .customphysics word if non-zero, else
 * its TS physics id. The caller has checked edHasPhysics and set QuakeC's
 * globals.
 */
export function edCallPhysics(ent: Edict, word: number): void {
  if (word !== 0 || ent.tsPhysics === 0) {
    prExecuteProgram(word);
    return;
  }
  physics[ent.tsPhysics]!(hdHandle(ent));
}

/** A physics id's name, for a save; "" for none */
export function hdPhysicsName(id: number): string {
  return id > 0 && id < physicsNames.length ? physicsNames[id] : "";
}

/** A physics handler's id by name, for a load; 0 if none has it */
export function hdPhysicsByName(name: string): number {
  const i = physicsNames.indexOf(name);
  return i > 0 ? i : 0;
}
