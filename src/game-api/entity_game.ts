// Origin: Icaro
// The entity API a TypeScript game writes against: the server implements it
// (src/server/entity_game.ts) and hands it to GameModule.install once, so a
// game imports this interface only.
// docs/design/stage-7-entity-store.md, "The game API".

import type { Entity } from "@phughesmcr/miski";
import type { Vec3Read } from "../sim/mathlib.ts";

/**
 * A Miski handle: an edict's slot and generation, packed into a number.
 * `isAlive` checks the generation. A handle doesn't outlive its map.
 */
export type { Entity };

/** The server's entities, as a TypeScript game sees them */
export interface EntityGame {
  /**
   * The spawn function for a classname the map names. QuakeC's wins: this is
   * asked only when the program has no spawn function of that name.
   */
  registerSpawn(classname: string, spawn: (self: Entity) => void): void;
  /** A think handler, by a name that saves keep; returns its id */
  registerThink(name: string, think: (self: Entity) => void): number;
  /** A touch handler, by a name that saves keep; returns its id */
  registerTouch(
    name: string,
    touch: (self: Entity, other: Entity) => void,
  ): number;
  /**
   * A physics handler, by a name that saves keep; returns its id. It runs in
   * place of the movetype's physics, as QuakeC's .customphysics does.
   */
  registerPhysics(name: string, physics: (self: Entity) => void): number;
  /** After the program loads, before the map's entities spawn. */
  onMapStart(start: () => void): void;

  spawn(): Entity;
  remove(ent: Entity): void;
  isAlive(ent: Entity): boolean;
  isClient(ent: Entity): boolean;
  time(): number;

  /** A field's offset, -1 if the program lacks it. Valid for this map. */
  field(name: string): number;
  getFloat(ent: Entity, ofs: number): number;
  setFloat(ent: Entity, ofs: number, value: number): void;
  getString(ent: Entity, ofs: number): string;
  setString(ent: Entity, ofs: number, value: string): void;
  /** An entity field such as .owner or .enemy, stored as the edict number. */
  getEntity(ent: Entity, ofs: number): Entity;
  setEntity(ent: Entity, ofs: number, value: Entity): void;
  getVector(ent: Entity, ofs: number, out: Float32Array): void;
  setVector(ent: Entity, ofs: number, value: Vec3Read): void;

  precacheModel(name: string): void;
  precacheSound(name: string): void;
  /** PF_setmodel */
  setModel(ent: Entity, name: string): void;
  /** PF_setsize */
  setSize(ent: Entity, mins: Vec3Read, maxs: Vec3Read): void;
  /** The field only: link after */
  setSolid(ent: Entity, solid: number): void;
  /** svLinkEdict */
  link(ent: Entity, touchTriggers: boolean): void;
  sound(
    ent: Entity,
    channel: number,
    sample: string,
    volume: number,
    attenuation: number,
  ): void;

  setThink(ent: Entity, think: number): void;
  setNextThink(ent: Entity, time: number): void;
  setTouch(ent: Entity, touch: number): void;
  /** A physics id, 0 for none; zeroes .customphysics if the program has it */
  setPhysics(ent: Entity, physics: number): void;

  print(client: Entity, text: string): void;
  centerPrint(client: Entity, text: string): void;

  /** The game's own messages to its clients */
  readonly messages: GameMessages;
}

// GameMessages.send's targets: Quakespasm-Spiked's multicast_t, as QuakeC's
// multicast builtin takes them. _U is unreliable, _R reliable. PHS is ALL.
export const MULTICAST_ALL_U = 0;
export const MULTICAST_PHS_U = 1;
export const MULTICAST_PVS_U = 2;
export const MULTICAST_ALL_R = 3;
export const MULTICAST_PHS_R = 4;
export const MULTICAST_PVS_R = 5;
export const MULTICAST_ONE_U = 6;
export const MULTICAST_ONE_R = 7;

/** The first id of a game's own svc_icaro_ext messages; the last is 0xffff */
export const GAME_MESSAGE_FIRST = 0x8000;

/**
 * A game's own message is an svc_icaro_ext escape with an id from
 * GAME_MESSAGE_FIRST (docs/design/protocol-design.md, "The escape message"):
 * begin it, write its payload, and send it. A client game reads it in
 * GameClient.message; any other client skips it by its length. It reads no
 * QuakeC parm or msg_entity global.
 */
export interface GameMessages {
  /** Begins a message; throws for an id outside the game's range */
  begin(id: number): void;
  writeByte(value: number): void;
  writeChar(value: number): void;
  writeShort(value: number): void;
  writeLong(value: number): void;
  writeFloat(value: number): void;
  /** PROTOCOL_ICARO's coordinate: 4 bytes, in 1/8 units */
  writeCoord(value: number): void;
  writeAngle(value: number): void;
  writeString(value: string): void;
  /** The entity's number, as a short */
  writeEntity(ent: Entity): void;
  /**
   * Sends the message begun to the clients `to` names (MULTICAST_*):
   * `origin` is the PVS one's, `client` the ONE ones'. An unreliable buffer
   * without room for it is passed over. False if it reached no buffer.
   * Send from code the frame runs (a think, a touch): the frame clears the
   * server's datagram, where an unreliable ALL or PHS message goes, first.
   */
  send(to: number, origin: Vec3Read, client: Entity | null): boolean;
}
