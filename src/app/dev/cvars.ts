// Origin: Icaro
// Web-only developer tool: read-only cvar inspection
// (Phase 8 step 8.6, docs/design/agent-tools-design-2026-12.md). A dev session
// calls these as dev("cvars", "find", "r_*") or dev("cvars", "get", "fov"),
// headless or on the Vite dev server, so arguments and results are plain JSON.
// Nothing here writes engine state, and nothing the game or the room server
// loads may import src/app/dev/.

import { cvarFindVar } from "../../core/console/cvar.ts";
import { type Cvar } from "../../core/console/cvar_registry.ts";
import { cvarState } from "../../core/console/cvar_state.ts";
import { CLIENT_OK, SERVER_OK, URL_SAFE } from "../../platform/trust.ts";

export interface dev_cvar_t {
  name: string;
  /** false: no cvar has this name, or set or seta made it (userDefined) */
  registered: boolean;
  /** the rest is absent when no cvar has this name */
  value?: string;
  number?: number;
  /** what "reset" restores: the value it was registered with */
  default?: string | null;
  archive?: boolean;
  /** cvar_t.server: a change is announced to players */
  server?: boolean;
  /** made by set or seta, not by the engine's or a game's code */
  userDefined?: boolean;
  /**
   * who set the value last (cvar.ts cvar_t.source, step 8.8): "code",
   * "stored", "console", "stuffcmd", "url", or the exec'd file's name
   */
  source?: string;
  /** platform/trust.ts: "SERVER_OK", "URL_SAFE" */
  trust?: string[];
}

/** The names of the platform/trust.ts flags set in flags */
export function Dev_TrustNames(flags: number): string[] {
  const names: string[] = [];
  if ((flags & SERVER_OK) !== 0) names.push("SERVER_OK");
  if ((flags & CLIENT_OK) !== 0) names.push("CLIENT_OK");
  if ((flags & URL_SAFE) !== 0) names.push("URL_SAFE");
  return names;
}

/**
 * Whether name matches pattern, in which * stands for any run of characters
 * and ? for one. A pattern with neither is the whole name.
 */
export function Dev_Matches(pattern: string, name: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp("^" + source + "$").test(name);
}

function Dev_Cvar(v: Cvar): dev_cvar_t {
  // a cvar defined as an object literal may leave the booleans out
  return {
    name: v.name,
    registered: v.userdefined !== true,
    value: v.string,
    number: v.value,
    default: v.defaultString,
    archive: v.archive === true,
    server: v.server === true,
    userDefined: v.userdefined === true,
    source: v.source ?? "code",
    trust: Dev_TrustNames(v.flags),
  };
}

/** The cvar named name, matched with case as Cvar_FindVar matches it */
export function get(name: string): dev_cvar_t {
  const v = cvarFindVar(name);
  return v === null ? { name, registered: false } : Dev_Cvar(v);
}

/** The cvars whose names match pattern (see Dev_Matches), sorted by name */
export function find(pattern = "*"): dev_cvar_t[] {
  const found: dev_cvar_t[] = [];
  for (const v of cvarState.cvarVars.values()) {
    if (Dev_Matches(pattern, v.name)) found.push(Dev_Cvar(v));
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : 1));
}
