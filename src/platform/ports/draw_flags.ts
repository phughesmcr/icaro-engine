// Origin: Icaro; Ironwail Quake/pr_cmds.c
// The 2D flags that the client's CSQC shares with the draw code: QuakeC's
// picture flags and the draw list's blend modes (src/ui/draw2d.ts D2DList).

// pr_cmds.c PICFLAG_*
export const PICFLAG_AUTO = 0;
export const PICFLAG_WAD = 1; // name matches that of a wad lump
export const PICFLAG_WRAP = 4; // accepted; the port does not wrap
export const PICFLAG_MIPMAP = 8; // accepted; the port has no mipmaps
export const PICFLAG_BLOCK = 512; // loading is synchronous: for the caller
export const PICFLAG_NOLOAD = 0x80000000;

/** The blend modes. Src is the pixel drawn, dst the one under it. */
/** src by its alpha, dst by one minus it */
export const D2D_BLEND_ALPHA = 0;
/** src times src alpha, plus dst (FTE's DRAWFLAG_ADDITIVE) */
export const D2D_BLEND_ADD = 1;
/** src times dst (DRAWFLAG_MODULATE) */
export const D2D_BLEND_MODULATE = 2;
