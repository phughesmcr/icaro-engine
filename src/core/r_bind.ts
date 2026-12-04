// The client state the renderer modules read, bound once through the port
// (Renderer.bind, docs/design/engine-interfaces.md 2.1 and 2.2). Replaces r_scene.
// Null until bound, as r_scene.cl was null until client.ts set it: tests and
// tools that load renderer modules without a client keep the same early
// returns. Three-free, so the renderer modules can share it without a cycle.

import type {
  DebugServerView,
  RenderFrame,
  RenderWorld,
} from "./render_port.ts";

export interface r_bound_t {
  /** The client's frame (2.1), or null when no client is bound. */
  r_frame: RenderFrame | null;
  /** The client's world (2.2), bound with the frame. */
  r_world: RenderWorld | null;
  /** The local server for r_showbboxes (2.2 setDebugServer), or null. */
  r_debugserver: DebugServerView | null;
}

/**
 * What the port has bound. Plain data, no accessors: renderer loops read a
 * field into a local once per call.
 */
export const r_bound: r_bound_t = {
  r_frame: null,
  r_world: null,
  r_debugserver: null,
};

/** Renderer.bind: the client's frame and world, or null to unbind (tests). */
export function R_BindScene(
  frame: RenderFrame | null,
  world: RenderWorld | null,
): void {
  r_bound.r_frame = frame;
  r_bound.r_world = world;
}

/** RenderSession.setDebugServer. */
export function R_SetDebugServer(view: DebugServerView | null): void {
  r_bound.r_debugserver = view;
}
