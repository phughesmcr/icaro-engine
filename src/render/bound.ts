// Origin: Icaro
// The client state the renderer modules read, bound once through the port
// (Renderer.bind, docs/design/engine-interfaces.md 2.1 and 2.2). Replaces r_scene.
// Null until bound, as r_scene.cl was null until client.ts set it: tests and
// tools that load renderer modules without a client keep the same early
// returns. Three-free, so the renderer modules can share it without a cycle.

import type {
  DebugServerView,
  RenderFrame,
  RenderWorld,
} from "../platform/ports/render_port.ts";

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
