// Origin: Icaro
// Icaro Engine: agent interface, the walk graph of the current level
// Web-only. A level event resets it, and what the macros
// have learnt about the level.

import { cl } from "../../../core/client/client.ts";
import { MAX_EDICTS } from "../../../core/engine_defs.ts";
import { deathmatch, skill } from "../../../core/host.ts";
import { Nav_Build, type NavGraph } from "./nav.ts";
import { Agent_PushEvent } from "./agent_core.ts";

export let nav_graph: NavGraph | null = null; // src/games/quake/agent/nav.ts walk graph of the current level, or null
let nav_stale = false; // a level began since the graph was built (or tried)
let nav_skill = 0; // the skill and mode that level began with
let nav_deathmatch = false;

// Marks the walk graph stale for the level just loaded (from
// Agent_StatEvents' level event). Agent_Nav builds it on first use: the
// build is hundreds of milliseconds of main-thread time (about 1.3 s under
// the 4x low-end throttle, tools/browser/perf.js) and a game whose agent
// never walks or maps (`?map=` starts one through Agent_NewGame) never needs
// it. The entity lump is filtered for the game's skill and mode as the
// server did, read now, not at first use.
export function Agent_NavBuild() {
  nav_graph = null;
  nav_stale = true;
  nav_skill = skill.value | 0;
  nav_deathmatch = deathmatch.value !== 0;
  goto_avoid.length = 0;
  goto_avoid_links.length = 0;
  goto_base_cost = null;
}

// Builds the stale walk graph now
function Agent_NavEnsure() {
  nav_stale = false;
  const m = cl.worldmodel;
  if (m === null || m.hulls === undefined || m.entities === undefined) return;
  try {
    nav_graph = Nav_Build(m, {
      skill: nav_skill,
      deathmatch: nav_deathmatch,
    });
  } catch (e) {
    Agent_PushEvent(
      "nav: no graph for this level (" +
        (e instanceof Error ? e.message : String(e)) + ")",
    );
  }
}

// The walk graph of the current level, built on first use, or null
export function Agent_Nav(): NavGraph | null {
  if (nav_stale === true) Agent_NavEnsure();
  return nav_graph;
}

// The current level's walk graph (src/games/quake/agent/nav.ts), or null
export function Agent_NavGraph(): NavGraph | null {
  return Agent_Nav();
}

/**
 * Entities a goto was blocked by: their links cost GOTO_AVOID_COST more, so
 * the next goto takes another way if there is one, until the entity moves
 * (a door opening) or the level changes.
 */
export const GOTO_AVOID_COST = 1000000;
interface GotoAvoid {
  e: number;
  num: number;
  x: number;
  y: number;
  z: number;
}
export const goto_avoid: GotoAvoid[] = []; // { e: graph entity, num: edict or -1, x, y, z: its absmin then }
export const goto_avoid_links: number[] = []; // graph links a goto was blocked on with nothing to name
export let goto_base_cost: Float32Array | null = null; // nav_graph.link_cost as built

export function set_goto_base_cost(value: Float32Array | null) {
  goto_base_cost = value;
}

// A monster counts as announced once a macro has seen it (in sight when the
// macro began, or reported when it came into sight), so one that ducks in and
// out of view at a corner stops only one macro. Cleared on each level event.
export const enemy_known = new Uint8Array(MAX_EDICTS);

/** Model name -> whether its kind is a monster (cleared with enemy_known). */
export const enemy_model = new Map<string, boolean>();

export function Agent_EnemyReset() {
  enemy_known.fill(0);
  enemy_model.clear();
}
