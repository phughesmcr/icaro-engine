/**
 * BSP file format constants and design limits for BSP29, BSP2 (`BSP2`), and
 * RMQ BSP2 (`2PSB`), including lump indices, plane types, leaf contents,
 * surface flags, and ambient sound channels.
 *
 * Origin: WinQuake/bspfile.h; Ironwail Quake/bspfile.h
 *
 * @module
 */

// upper design bounds

/** Number of collision hulls stored per brush model (`0` = point, `1` = player, `2` = shambler, `3` = unused). */
export const MAX_MAP_HULLS: number = 4;

/** Maximum number of submodels in a BSP file. */
export const MAX_MAP_MODELS: number = 256;

/** Maximum number of brushes in a BSP file. */
export const MAX_MAP_BRUSHES: number = 4096;

/** Maximum number of entities in a BSP file. */
export const MAX_MAP_ENTITIES: number = 1024;

/** Maximum byte length of the BSP entity string lump. */
export const MAX_MAP_ENTSTRING: number = 65536;

/** Maximum number of planes in a BSP29 file. */
export const MAX_MAP_PLANES: number = 32767;

/** Maximum number of BSP nodes in a BSP29 file (negative shorts encode leaf contents). */
export const MAX_MAP_NODES: number = 32767;

/** Maximum number of clipnodes in a BSP29 file. */
export const MAX_MAP_CLIPNODES: number = 32767;

// Deliberate deviation: QuakeSpasm's BSP29 leaf limit (Mod_ProcessLeafs_S),
// was 8192. Leafs past 8192 are reachable because node children are read
// unsigned (loadNodes); PVS buffers are sized from the loaded model.
/** Maximum number of BSP29 leafs (raised from 8192 per QuakeSpasm `Mod_ProcessLeafs_S`). */
export const MAX_MAP_LEAFS: number = 32767;

/** Maximum number of vertices in a BSP29 file. */
export const MAX_MAP_VERTS: number = 65535;

/** Maximum number of faces in a BSP29 file. */
export const MAX_MAP_FACES: number = 65535;

/** Maximum number of marksurfaces in a BSP29 file. */
export const MAX_MAP_MARKSURFACES: number = 65535;

/** Maximum number of texinfo entries in a BSP29 file. */
export const MAX_MAP_TEXINFO: number = 4096;

/** Maximum number of edges in a BSP29 file. */
export const MAX_MAP_EDGES: number = 256000;

/** Maximum number of surfedges in a BSP29 file. */
export const MAX_MAP_SURFEDGES: number = 512000;

/** Maximum number of textures in a BSP file. */
export const MAX_MAP_TEXTURES: number = 512;

/** Maximum byte size of the miptex lump in a BSP29 file. */
export const MAX_MAP_MIPTEX: number = 0x200000;

/** Maximum byte size of the lighting lump in a BSP29 file. */
export const MAX_MAP_LIGHTING: number = 0x100000;

/** Maximum byte size of the visibility lump in a BSP29 file. */
export const MAX_MAP_VISIBILITY: number = 0x100000;

/** Maximum number of portals used by BSP tooling. */
export const MAX_MAP_PORTALS: number = 65536;

// key / value pair sizes

/** Maximum key string length in an entity key/value pair. */
export const MAX_KEY: number = 32;

/** Maximum value string length in an entity key/value pair. */
export const MAX_VALUE: number = 1024;

// BSP versions

/** Standard Quake BSP29 version identifier. */
export const BSPVERSION = 29 as const;

// Deliberate addition (Ironwail bspfile.h BSP2VERSION_BSP2): the BSP2 format,
// with 32-bit fields where BSP29 has shorts and float bounding boxes. The 2021
// rerelease's dopa, mg1 and mg3 maps and two id1 vault maps use it.
/** BSP2 magic version (`('B' << 0) | ('S' << 8) | ('P' << 16) | ('2' << 24)`). */
export const BSP2VERSION_BSP2 = 0x32505342 as const;

/** "Q64 ", the Quake 64 maps: BSP29 lumps with their own miptex header and
 * 16-bit RGB lightmaps (@see QuakeSpasm Quake/bspfile.h BSPVERSION_QUAKE64). */
export const BSPVERSION_QUAKE64 = 0x51363420 as const;

// Deliberate addition (Ironwail bspfile.h BSP2VERSION_2PSB): RMQ's first
// version of BSP2, with 32-bit fields like BSP2 but short node and leaf
// bounding boxes (dl1node_t, dl1leaf_t). Old RMQ-era maps use it.
/** RMQ `2PSB` magic version (`('B' << 24) | ('S' << 16) | ('P' << 8) | '2'`). */
export const BSP2VERSION_2PSB = 0x42535032 as const;

/** Supported BSP format version magic numbers. */
export type BspVersion =
  | typeof BSPVERSION
  | typeof BSP2VERSION_BSP2
  | typeof BSPVERSION_QUAKE64
  | typeof BSP2VERSION_2PSB;

/** Version identifier for Quake BSP map compiler tools. */
export const TOOLVERSION: number = 2;

// Lump types

/** Entity text definitions lump index. */
export const LUMP_ENTITIES = 0 as const;

/** Planes lump index. */
export const LUMP_PLANES = 1 as const;

/** Miptex texture directory and pixel data lump index. */
export const LUMP_TEXTURES = 2 as const;

/** Vertex positions lump index. */
export const LUMP_VERTEXES = 3 as const;

/** Compressed PVS visibility data lump index. */
export const LUMP_VISIBILITY = 4 as const;

/** BSP tree nodes lump index. */
export const LUMP_NODES = 5 as const;

/** Texture projection (`texinfo`) lump index. */
export const LUMP_TEXINFO = 6 as const;

/** Faces lump index. */
export const LUMP_FACES = 7 as const;

/** Lightmap samples lump index. */
export const LUMP_LIGHTING = 8 as const;

/** Collision clipnodes lump index. */
export const LUMP_CLIPNODES = 9 as const;

/** BSP tree leafs lump index. */
export const LUMP_LEAFS = 10 as const;

/** Leaf-to-surface index list (`marksurfaces`) lump index. */
export const LUMP_MARKSURFACES = 11 as const;

/** Directed vertex-pair edges lump index. */
export const LUMP_EDGES = 12 as const;

/** Signed edge index list (`surfedges`) lump index. */
export const LUMP_SURFEDGES = 13 as const;

/** Brush submodels (`DModel`) lump index. */
export const LUMP_MODELS = 14 as const;

/** Total number of lumps in a BSP header directory. */
export const HEADER_LUMPS: number = 15;

/** Valid BSP header lump indices (`0..14`). */
export type BspLump =
  | typeof LUMP_ENTITIES
  | typeof LUMP_PLANES
  | typeof LUMP_TEXTURES
  | typeof LUMP_VERTEXES
  | typeof LUMP_VISIBILITY
  | typeof LUMP_NODES
  | typeof LUMP_TEXINFO
  | typeof LUMP_FACES
  | typeof LUMP_LIGHTING
  | typeof LUMP_CLIPNODES
  | typeof LUMP_LEAFS
  | typeof LUMP_MARKSURFACES
  | typeof LUMP_EDGES
  | typeof LUMP_SURFEDGES
  | typeof LUMP_MODELS;

// Plane types
// 0-2 are axial planes

/** Axial plane perpendicular to the X axis. */
export const PLANE_X = 0 as const;

/** Axial plane perpendicular to the Y axis. */
export const PLANE_Y = 1 as const;

/** Axial plane perpendicular to the Z axis. */
export const PLANE_Z = 2 as const;

// 3-5 are non-axial planes snapped to the nearest

/** Non-axial plane whose normal is closest to the X axis. */
export const PLANE_ANYX = 3 as const;

/** Non-axial plane whose normal is closest to the Y axis. */
export const PLANE_ANYY = 4 as const;

/** Non-axial plane whose normal is closest to the Z axis. */
export const PLANE_ANYZ = 5 as const;

/** BSP plane axial classification (`0..5`). */
export type PlaneType =
  | typeof PLANE_X
  | typeof PLANE_Y
  | typeof PLANE_Z
  | typeof PLANE_ANYX
  | typeof PLANE_ANYY
  | typeof PLANE_ANYZ;

// Contents

/** Open air / empty leaf contents. */
export const CONTENTS_EMPTY: number = -1;

/** Solid opaque leaf contents. */
export const CONTENTS_SOLID: number = -2;

/** Water liquid leaf contents. */
export const CONTENTS_WATER: number = -3;

/** Slime liquid leaf contents. */
export const CONTENTS_SLIME: number = -4;

/** Lava liquid leaf contents. */
export const CONTENTS_LAVA: number = -5;

/** Sky brush leaf contents. */
export const CONTENTS_SKY: number = -6;

/** Origin brush contents (removed at CSG compile time). */
export const CONTENTS_ORIGIN: number = -7;

/** Clip brush contents (converted to `CONTENTS_SOLID` during compile). */
export const CONTENTS_CLIP: number = -8;
/** @see Quakespasm-Spiked Quake/bspfile.h CONTENTS_LADDER */
export const CONTENTS_LADDER: number = -16;

/** Water current flowing along 0 degrees. */
export const CONTENTS_CURRENT_0: number = -9;

/** Water current flowing along 90 degrees. */
export const CONTENTS_CURRENT_90: number = -10;

/** Water current flowing along 180 degrees. */
export const CONTENTS_CURRENT_180: number = -11;

/** Water current flowing along 270 degrees. */
export const CONTENTS_CURRENT_270: number = -12;

/** Water current flowing upward. */
export const CONTENTS_CURRENT_UP: number = -13;

/** Water current flowing downward. */
export const CONTENTS_CURRENT_DOWN: number = -14;

/** BSP leaf / point contents classification (`-1..-14`). */
export type Contents =
  | -1
  | -2
  | -3
  | -4
  | -5
  | -6
  | -7
  | -8
  | -9
  | -10
  | -11
  | -12
  | -13
  | -14;

// Texture flags

/** Special surface flag: sky or liquid, no lightmap or 256-unit subdivision. */
export const TEX_SPECIAL: number = 1;

/** Number of mipmap levels stored per BSP miptex texture. */
export const MIPLEVELS: number = 4;

/** Maximum number of lightstyle layers per BSP surface. */
export const MAXLIGHTMAPS: number = 4;

// Ambient sounds

/** Water ambient sound channel index. */
export const AMBIENT_WATER = 0 as const;

/** Sky ambient sound channel index. */
export const AMBIENT_SKY = 1 as const;

/** Slime ambient sound channel index. */
export const AMBIENT_SLIME = 2 as const;

/** Lava ambient sound channel index. */
export const AMBIENT_LAVA = 3 as const;

/** Total number of BSP leaf ambient sound channels. */
export const NUM_AMBIENTS: number = 4;

/** BSP leaf ambient sound channel indices (`0..3`). */
export type AmbientSound =
  | typeof AMBIENT_WATER
  | typeof AMBIENT_SKY
  | typeof AMBIENT_SLIME
  | typeof AMBIENT_LAVA;

/** Special entity angle constant meaning straight up (`-1`). */
export const ANGLE_UP: number = -1;

/** Special entity angle constant meaning straight down (`-2`). */
export const ANGLE_DOWN: number = -2;

/**
 * Bytes of a version 29 dleaf_t on disk.
 * @see WinQuake/bspfile.h dleaf_t
 */
export const SIZEOF_DLEAF = 28;
