// The renderer as the client sees it (view_port.ts), with only the parts a
// test names. This module loads nothing, so it changes no test's module order.

import type {
  Renderer,
  RenderSession,
} from "../../src/platform/ports/view_port.ts";

type RendererParts = Partial<Omit<Renderer, "session">> & {
  session?: Partial<RenderSession>;
};

/** A renderer with only `parts`: code that calls anything else throws */
export const fakeViewRenderer = (parts: RendererParts): Renderer =>
  parts as Renderer;
