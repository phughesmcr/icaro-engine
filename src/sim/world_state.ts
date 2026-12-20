// Origin: WinQuake/world.c; Quakespasm-Spiked Quake/world.c
// The state world.ts keeps for one VM: the areanode tree and what the queries
// read of its owner

import { Link } from "./link.ts";
import type { Edict } from "../vm/edict_mem.ts";
import type { Model } from "./model/types.ts";

/** @see WinQuake/world.c AREA_NODES */
export const AREA_NODES = 32;

/** @see WinQuake/world.c areanode_t */
export class AreaNode {
  declare axis: number;
  declare dist: number;
  declare children: (AreaNode | null)[];
  /** @see WinQuake/world.c areanode_t.trigger_edicts */
  declare triggerEdicts: Link;
  /** @see WinQuake/world.c areanode_t.solid_edicts */
  declare solidEdicts: Link;

  constructor() {
    this.axis = -1; // -1 = leaf node
    this.dist = 0;
    this.children = [null, null];
    this.triggerEdicts = new Link();
    this.solidEdicts = new Link();
  }
}

/**
 * What a world's queries read of the VM that owns it, live, because the owner
 * replaces its edict array and model list when it loads a map. The server's
 * `Server` has these members as they are; the client's is `csqcWorldSource` (entities.ts).
 * Not in C: there the one server's `sv` is the only world.
 */
export interface WorldSource {
  /** @see WinQuake/server.h server_t.worldmodel */
  readonly worldmodel: Model | null;
  /** @see WinQuake/server.h server_t.edicts */
  readonly edicts: Edict[] | null;
  /** @see WinQuake/server.h server_t.num_edicts */
  readonly numEdicts: number;
  /**
   * The model a `modelindex` names, or null or undefined for none. A method,
   * not the server's list, as the client's indices of a program's own models
   * are negative (entities.ts).
   * @see WinQuake/server.h server_t.models
   */
  model(index: number): Model | null | undefined;
  /** @see WinQuake/server.h server_t.time */
  readonly time: number;
}

/**
 * One VM's world: the areanode tree its edicts are linked into, and its
 * owner. The server's is `sv.world`; a program with edicts of its own (the
 * client's CSQC) has one too, so the two trees can exist at once on a page
 * with a local server. world.ts's functions take it as their first parameter.
 * @see WinQuake/world.c sv_areanodes
 * @see WinQuake/world.c sv_numareanodes
 */
export class World {
  /** @see WinQuake/world.c sv_areanodes */
  declare areanodes: AreaNode[];
  /** @see WinQuake/world.c sv_numareanodes */
  declare numAreanodes: number;
  /**
   * The SOLID_PORTAL entities, linked here and not in the area nodes
   * @see FTEQW engine/server/world.c world_t.portallist
   */
  declare portalEdicts: Link;
  declare readonly source: WorldSource;

  constructor(source: WorldSource) {
    this.source = source;
    this.areanodes = new Array(AREA_NODES);
    for (let i = 0; i < AREA_NODES; i++) {
      this.areanodes[i] = new AreaNode();
    }
    this.numAreanodes = 0;
    this.portalEdicts = new Link();
  }
}
