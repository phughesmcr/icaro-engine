// Origin: Icaro
// The 2D layer's pictures: what the 2D command list (src/ui/draw2d.ts) names
// in a page, and the pages the renderer makes GPU textures of. Types only.

/** How the renderer makes the render target of a page */
export interface D2DTarget {
  /** `VF_RT_*` format: 1 RGBA8, 2 RGBA16F, 3 RGBA32F */
  readonly format: number;
  /** Sampled with Nearest (a negative format) and not Linear */
  readonly nearest: boolean;
}

/**
 * A page of pixels the renderer makes a GPU texture of. The renderer keeps its
 * copy in step through version.
 */
export interface D2DTexture {
  /** Index in the pages' list; never reused */
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** RGBA, 8 bits a channel, straight alpha, top row first */
  readonly pixels: Uint8Array;
  /** Raised when pixels change */
  version: number;
  /** An atlas page, with a white texel at its top left */
  readonly atlas: boolean;
  /** The picture on a page of its own was released: the renderer drops it */
  released: boolean;
  /**
   * Not texels but a render target the renderer draws a scene into (a CSQC
   * program's `VF_RT_DESTCOLOUR0`); `pixels` is empty
   */
  readonly target: D2DTarget | null;
}

/** A picture: a rectangle of a page */
export interface D2DImage {
  readonly tex: D2DTexture;
  /** Texels from the page's top left */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * gl_draw.c qpic_t as the port keeps it: the pic's size and its texels in the
 * 2D command list's pages (draw2d.ts).
 * @see WinQuake/wad.h qpic_t
 */
export interface GLPic {
  width: number;
  height: number;
  image?: D2DImage;
}
