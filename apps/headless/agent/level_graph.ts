// Origin: Icaro
// Icaro Engine: agent interface, the walk graph of the current level
// Web-only. A level event resets it, and what the macros
// have learnt about the level.

import { cl } from "../../../src/client/session.ts";
import { MAX_EDICTS } from "../../../src/sim/limits.ts";
import { deathmatch, skill } from "../../../src/sim/rules_cvars.ts";
import type { NavGraph } from "./walk_graph.ts";
import { navBuild } from "./walk_grid.ts";
import { agentPushEvent, agentStore } from "./types.ts";

let navStale = false; // a level began since the graph was built (or tried)
let navSkill = 0; // the skill and mode that level began with
let navDeathmatch = false;

// Marks the walk graph stale for the level just loaded (from
// agentStatEvents' level event). agentNav builds it on first use: on a large
// map the build takes seconds, and a game whose agent never walks or maps
// (`?agent=` with `?map=` starts one) never needs it. The entity lump is filtered for the game's skill and mode as the
// server did, read now, not at first use.
export function agentNavBuild(): void {
  agentStore.navGraph = null;
  navStale = true;
  navSkill = skill.value | 0;
  navDeathmatch = deathmatch.value !== 0;
  gotoAvoid.length = 0;
  gotoAvoidLinks.length = 0;
}

/** Goes on without a graph after a damaged map made a trace fail */
export function agentNavFailed(e: unknown): void {
  agentStore.navGraph = null;
  agentPushEvent(
    "nav: no graph for this level (" +
      (e instanceof Error ? e.message : String(e)) + ")",
  );
}

// Builds the stale walk graph now
function agentNavEnsure() {
  navStale = false;
  const m = cl.worldmodel;
  if (m === null || m.hulls === undefined || m.entities === undefined) return;
  try {
    agentStore.navGraph = navBuild(m, {
      skill: navSkill,
      deathmatch: navDeathmatch,
    });
  } catch (e) {
    agentNavFailed(e);
  }
}

// The walk graph of the current level, built on first use, or null
export function agentNav(): NavGraph | null {
  if (navStale === true) agentNavEnsure();
  return agentStore.navGraph;
}

// The current level's walk graph (apps/headless/agent/walk_graph.ts), or null
export function agentNavGraph(): NavGraph | null {
  return agentNav();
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
export const gotoAvoid: GotoAvoid[] = []; // { e: graph entity, num: edict or -1, x, y, z: its absmin then }
export const gotoAvoidLinks: number[] = []; // graph links a goto was blocked on with nothing to name

// A monster counts as announced once a macro has seen it (in sight when the
// macro began, or reported when it came into sight), so one that ducks in and
// out of view at a corner stops only one macro. Cleared on each level event.
export const enemyKnown = new Uint8Array(MAX_EDICTS);

/** Model name -> whether its kind is a monster (cleared with enemyKnown). */
export const enemyModel = new Map<string, boolean>();

export function agentEnemyReset(): void {
  enemyKnown.fill(0);
  enemyModel.clear();
}
