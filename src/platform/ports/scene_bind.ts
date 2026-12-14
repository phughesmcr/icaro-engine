// Origin: Icaro
// The client state the renderer modules read, bound once through the port
// (Renderer.bind, docs/design/engine-interfaces.md 2.1 and 2.2). Replaces r_scene.
// Null until bound, as r_scene.cl was null until client.ts set it: tests and
// tools that load renderer modules without a client keep the same early
// returns. Three-free, so the renderer modules can share it without a cycle.

import type { Model } from "../../sim/model/types.ts";
import type {
  DebugEdict,
  DebugServerView,
  RenderFrame,
  RenderWorld,
} from "./render_port.ts";

interface RBound {
  /** The client's frame (2.1), or null when no client is bound. */
  rFrame: RenderFrame | null;
  /** The client's world (2.2), bound with the frame. */
  rWorld: RenderWorld | null;
  /** The local server for r_showbboxes (2.2 setDebugServer), or null. */
  rDebugserver: DebugServerView | null;
}

/**
 * What the port has bound. Plain data, no accessors: renderer loops read a
 * field into a local once per call.
 */
export const rBound: RBound = {
  rFrame: null,
  rWorld: null,
  rDebugserver: null,
};

/** Renderer.bind: the client's frame and world, or null to unbind (tests). */
export function rBindScene(
  frame: RenderFrame | null,
  world: RenderWorld | null,
): void {
  rBound.rFrame = frame;
  rBound.rWorld = world;
}

/** RenderSession.setDebugServer. */
export function rSetDebugServer(view: DebugServerView | null): void {
  rBound.rDebugserver = view;
}

/** What sv_main.ts provides: its live server objects and svFatPVS. */
export interface DebugServerHooks {
  getSv: () => {
    active: boolean;
    numEdicts: number;
    edicts: DebugEdict[] | null;
    models: (Model | null | undefined)[];
  };
  getSvPlayer: () => DebugEdict | null;
  svFatPVS: (org: Float32Array) => Uint8Array;
}

/**
 * Registers the local server for r_showbboxes (debug_view.ts) as a
 * DebugServerView (docs/design/engine-interfaces.md 2.2): the renderer sees the
 * server only through it. The wiring calls this (src/wire/server.ts). Edicts are
 * the server's own objects, not wrappers, so the view allocates nothing.
 */
export function rSetDebugServerHooks(hooks: DebugServerHooks): void {
  const { getSv, getSvPlayer, svFatPVS } = hooks;
  const view: DebugServerView = {
    active: () => {
      const sv = getSv();
      return sv.active === true && sv.edicts !== null;
    },
    numEdicts: () => getSv().numEdicts,
    edict: (n: number) => (getSv().edicts as DebugEdict[])[n],
    player: () => getSvPlayer(),
    model: (index: number) => {
      const models = getSv().models;
      const m = index >= 0 && index < models.length ? models[index] : null;
      return m !== null && m !== undefined ? m : null;
    },
    fatPVS: (org: Float32Array) => svFatPVS(org),
  };
  rSetDebugServer(view);
}
