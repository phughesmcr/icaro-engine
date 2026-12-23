// Origin: Icaro
// The scene port: what the
// three.js backend draws, as numbers, typed arrays and records, with no Quake
// structs. The backend implements Scene and allocates its tables; the
// front-end and fx/ write them. Types, and the instance kinds and flags. Each stage 6 renderer PR adds its
// tables; until the last, the backend still reads old state for the rest.

/** Legacy particles. Allocated once, at the particle limit. */
export interface ParticlePools {
  readonly position: Float32Array; // 3 per particle
  readonly color: Uint8Array; // rgba per particle, sRGB palette bytes
  count: number;
}

/**
 * Written each view; the backend allocates them and only reads them, during
 * its draw. Scripted particles and decals are not in the port: the backend
 * reads them from fx/.
 */
/** Some of the world model's surfaces, by index. */
export interface SurfaceList {
  /** As long as the world model's surfaces. */
  readonly index: Int32Array;
  count: number;
}

/**
 * The world's visibility: the front-end marks the PVS, walks the world and
 * writes it here before each pass. Sized at map load by the backend.
 */
export interface WorldVisibility {
  /** One byte per surface of the world model: 1 when the PVS shows it. */
  readonly surfaceVisible: Uint8Array;
  /**
   * surfaceVisible has changed: the front-end sets it, and the backend clears
   * it once its batches show the change.
   */
  visibleChanged: boolean;
  /** The sky surfaces the walk reached. */
  readonly sky: SurfaceList;
  /**
   * The mirror surfaces the walk reached that are on view.mirrorPlane; none
   * while no mirror reflects. They are drawn with the world too.
   */
  readonly mirror: SurfaceList;
}

/** InstanceTable.kind */
export const INSTANCE_ALIAS = 0;
export const INSTANCE_SKELETAL = 1; // an alias entity drawn from its MD5 or IQM
export const INSTANCE_SPRITE = 2;
export const INSTANCE_BRUSH = 3;

/** InstanceTable.flags bits */
/** EFLAGS_VIEWMODEL, or cl.viewent when the client draws the weapon. */
export const INSTANCE_VIEWMODEL = 1;
/** Casts an r_shadows shadow. */
export const INSTANCE_SHADOW = 2;
/** Only in the mirror's view: the player's own body (rMirror). */
export const INSTANCE_MIRROR_ONLY = 4;
/**
 * cl.viewent, the weapon: Ironwail's fov scale and cl_gun offsets, and the
 * gun's light floors. A CSQC program's RF_VIEWMODEL entities are drawn in
 * front of the world but aren't scaled or moved as the gun is.
 */
export const INSTANCE_GUN = 8;
/**
 * Sprite: SPR_ORIENTED, drawn with a polygon offset (a decal): the backend
 * picks the sprite's material by it.
 */
export const INSTANCE_DECAL = 16;
/** Alias: an MF_HOLEY model, whose skin is alpha-tested. */
export const INSTANCE_HOLEY = 32;
/** Alias: a model gl_doubleeyes draws at double size (the eyes). */
export const INSTANCE_DOUBLESIZE = 64;
/**
 * Sprite: a portal's surface, which shows the portal view in the target
 * `portal` names (frontend/portal_views.ts) where its texels are opaque.
 */
export const INSTANCE_PORTAL = 128;
/** Drawn with additive blending (Entity.additive, EF_ADDITIVE). */
export const INSTANCE_ADDITIVE = 256;

/**
 * The entities a view draws, as parallel columns of MAX_VISEDICTS + 2 rows
 * (the weapon and the mirror's body). The front-end fills it each pass, in
 * draw order: alias and brush entities in visedict order, then sprites, then
 * the viewmodels, then the mirror's body. The backend draws a row from its
 * columns alone, never from the entity.
 */
export interface InstanceTable {
  count: number;
  readonly kind: Uint8Array; // INSTANCE_ALIAS ... INSTANCE_BRUSH
  readonly flags: Uint16Array; // INSTANCE_VIEWMODEL ... INSTANCE_ADDITIVE
  /** Stable cache id, from 1, dense and not reused within a map. */
  readonly key: Int32Array;
  readonly label: Int32Array; // cl.entities index, 0 none
  /** Alias: the drawn header's mesh handle; -1 none. */
  readonly mesh: Int32Array;
  /**
   * Sprite: the frame's texture handle. Alias: the player's or the CSQC
   * program's coloured skin, in place of the model's; -1 for the model's.
   * The coloured skin and the model's own are in apart columns, since the
   * backend keeps a material an entity for the first and one a model for the
   * second.
   */
  readonly skin: Int32Array;
  /**
   * Alias: the model's own skin for the entity's skinnum, at this frame of the
   * skin's animation; -1 none.
   */
  readonly modelSkin: Int32Array;
  /**
   * Alias: the first frame of that skin, drawn while modelSkin has no texture.
   * Its fullbright layer is the one over a coloured skin.
   */
  readonly modelSkinFirst: Int32Array;
  /**
   * Alias: the image a CSQC program's custom skin names, "" for none. It
   * covers `skin` and `modelSkin` once the backend has loaded it
   * (render/csqc_skin.ts).
   */
  readonly skinImage: string[];
  /** Brush: the model's first row in the WorldDesc; -1 for none */
  readonly firstSurface: Int32Array;
  readonly surfaceCount: Int32Array; // brush
  /** 3 per row; alias: after r_lerpmove. */
  readonly origin: Float32Array;
  readonly angles: Float32Array; // 3 per row
  readonly scale: Float32Array; // ENTSCALE_DECODE
  /** Every kind: the entity's alpha byte, encoded (ENTALPHA_*). */
  readonly alpha: Uint8Array;
  /**
   * Every kind: the entity's `.colormod` as colormodEncode packs it (red,
   * green and blue bytes of 32 for 1.0), 0 for untinted. An alias row's tint
   * is already in `shade`; a brush's and a sprite's is drawn by the backend.
   */
  readonly colormod: Int32Array;
  /** Every kind: the entity's frame. A brush's alternate textures go by it. */
  readonly frame: Int32Array;
  readonly pose1: Int32Array; // alias
  readonly pose2: Int32Array; // alias
  /**
   * Alias, from pose1 to pose2. Doubles, not floats: the shadow lerps its
   * vertices on the CPU in doubles, as it did before.
   */
  readonly blend: Float64Array;
  /**
   * Alias: the pose a CSQC program built for the entity (12 floats a joint), in
   * place of pose1 and pose2; null for the model's poses. The entity keeps its
   * matrices, and the row refers to them (there is no pool of bones with
   * offsets), so nothing is copied.
   */
  readonly bones: (Float32Array | null)[];
  /**
   * Alias: the shadedots row (anorm_dots.h: the entity's yaw in sixteenths of a
   * turn), or -1 for a model drawn with no light (no world). The backend only
   * asks whether there is one: its shader works the dots out.
   */
  readonly shadedots: Int32Array;
  /**
   * Alias, 3 per row: QuakeSpasm's lightcolor, what the shadedots are
   * multiplied by. Doubles, not floats: it is worked out in doubles.
   */
  readonly shade: Float64Array;
  /** Alias, 3 per row: the direction the light is taken to come from. */
  readonly shadeVector: Float32Array;
  /** Alias, 3 per row: lightspot, the floor the shadow is drawn on. */
  readonly shadowSpot: Float32Array;
  /**
   * Alias: the height of the entity's own origin, before r_lerpmove (`origin`
   * is after): the shadow is as far under it as the floor is.
   */
  readonly originZ: Float32Array;
  readonly right: Float32Array; // sprite, 3 per row
  readonly up: Float32Array; // sprite, 3 per row
  /** Sprite: the frame's left, right, up and down edges, unscaled. */
  readonly extents: Float32Array;
  /** INSTANCE_PORTAL: the portal target its surface shows; -1 for none. */
  readonly portal: Int8Array;
  /**
   * INSTANCE_PORTAL: how far behind its plane the surface reaches, a box
   * (render/shared/portal_box.ts), while the view's eye is in its hole; 0 for
   * the flat quad.
   */
  readonly portalDepth: Float32Array;
}

/**
 * The lightmap pages' changes: the front-end's lighting marks them as dynamic
 * lights and stains rewrite texels, and empties a page once the backend has
 * uploaded it. Sized at map load by the backend, one entry a page.
 */
export interface LightmapChanges {
  /** BLOCK_HEIGHT bytes a page: 1 for a row of luxels that changed. */
  readonly rows: Uint8Array;
  /** The planes to upload a page, a bit a plane (1 << 3 is the dlights'). */
  readonly dirty: Uint8Array;
}

/**
 * The world materials' frames (WorldDesc `material`), as texture handles: a
 * material's current frame, and its alternate's (`+a`) for an entity whose
 * frame isn't 0. The backend sizes them and copies each descriptor's
 * (SceneResources.loadWorld, loadBrushModel); the front-end rewrites the
 * animated ones and the liquids' once a view
 * (render/frontend/world_materials.ts).
 */
export interface MaterialFrames {
  readonly texture: Int32Array;
  readonly alternate: Int32Array;
  /**
   * A liquid's opacity (r_wateralpha, its siblings and the map's keys); 1 for
   * another material. Float64: the backend buckets it by `alpha * 255`.
   */
  readonly alpha: Float64Array;
  /**
   * 1 for a liquid that r_waterstyle 2 refracts (water and slime, as in
   * FTEQW's defaults), else 0.
   */
  readonly refracts: Uint8Array;
}

/**
 * The view being drawn: one record, reused, which the front-end
 * (render/frontend/view_record.ts) fills from the client's frame before each
 * view and the backend only reads. Stage 6 PR 5, first part: the client's
 * per-view scalars, the clock and the fog; second part: the refdef and the
 * fov; third part: the skyroom and the mirror; seventh part: the blend and
 * the wireframe.
 */
export interface ViewRecord {
  /** The view's rectangle in virtual 2D coordinates: x, y, width, height. */
  readonly vrect: Int32Array;
  /** Backing pixels per virtual 2D coordinate (refdef_t.vrectScale). */
  vrectScale: number;
  /** r_refdef.vieworg: the body's eye, before WebXR's head. */
  readonly origin: Float32Array;
  /** r_refdef.viewangles */
  readonly angles: Float32Array;
  /**
   * r_refdef.fov_x and fov_y, without r_waterwarp 2's wobble: the gun's fov
   * scale and the particles' pixel size read them so.
   */
  fovX: number;
  fovY: number;
  /** r_refdef.viewWiden: how much an upright view widened them, else 1 */
  viewWiden: number;
  /**
   * How much r_waterwarp 2 scales tan(fov / 2), across and up, in this pass
   * (mathlib.ts scaleFov): 1 and 1 when the view isn't warped.
   * @see Ironwail Quake/gl_rmain.c r_fovx, r_fovy
   */
  fovScaleX: number;
  fovScaleY: number;
  /**
   * Where the pass is drawn from, and its axes: the view's `origin` and
   * `angles`, except that in WebXR `eye` is the head's.
   */
  readonly eye: Float32Array;
  readonly forward: Float32Array;
  readonly right: Float32Array;
  readonly up: Float32Array;
  /**
   * The view's eye is in water, slime or lava: the screen warp's choice. The
   * view's own in its skyroom pass too, whose camera is elsewhere.
   */
  inLiquid: boolean;
  /** The map has lit liquids and r_litwater is on: they take their lightmaps. */
  litWater: boolean;
  /** r_waterstyle is 2 or more: see-through liquids bend what is behind them. */
  refractWater: boolean;
  /** VF_DRAWWORLD: false for a CSQC view that draws only its entities. */
  drawworld: boolean;
  /**
   * The world's surfaces show: false with r_drawworld 0 in single player,
   * whose view still draws its entities.
   */
  showWorld: boolean;
  /**
   * Nothing of this view is drawn (no world loaded, r_norefresh): its pass
   * only presents the view before it and draws the 2D since.
   */
  refused: boolean;
  /**
   * The light every surface takes, 0 to 1, in place of its lightmap
   * (r_fullbright, a world with no light data); 0 for the lightmaps.
   */
  fullLight: number;
  /** This view's dynamic lights are in the lightmaps' dlight plane. */
  dynamicLightmaps: boolean;
  /**
   * r_dlightpixel: the map was built for dynamic lights per pixel, so the
   * dlight plane holds a mask of lights and the world's shader adds them.
   */
  dlightPixel: boolean;
  /** Screen views already drawn this frame. 0 clears colour. */
  viewsdrawn: number;
  /** A 2D target page id (VF_RT_DESTCOLOUR0), or -1 for the screen. */
  viewtarget: number;
  /**
   * A skyroom pass is under this one: the sky surfaces only mask it, and the
   * pass goes on from it without clearing. Set by the passes
   * (frontend/view_passes.ts), as the skyroom's camera in origin and angles.
   */
  skyMask: boolean;
  /**
   * The plane of the mirror this view saw (window02_1, r_mirroralpha below
   * 1): its normal and dist. Left from the last one when it saw none.
   */
  readonly mirrorPlane: Float32Array; // 4
  /**
   * A "portal" pass: the target it draws into (frontend/portal_views.ts),
   * else -1. Set by the passes, as the camera behind the portal in origin and
   * angles.
   */
  portalTarget: number;
  /**
   * A "portal" pass: the far portal's plane (normal and dist, the open side
   * in front), which clips what is behind it.
   */
  readonly portalPlane: Float32Array; // 4
  /** A "portal" pass: its target's size, as a share of the view's. */
  portalScale: number;
  /** Signed on to a map; written at the end of each frame too. */
  signon: boolean;
  /**
   * The loaded world has no .lit, which software emulation's lookup table is
   * made for; false with no world. Written with signon.
   */
  unlitMap: boolean;
  /** VF_VRBASEORIENTATION: where a CSQC program puts the headset's room. */
  readonly vrbaseangles: Float32Array; // 3
  readonly vrbaseorigin: Float32Array; // 3
  vrbaseknown: boolean;
  /**
   * v_blend: the client's colour shifts, with the blend of the gl_flashblend
   * lights around the eye (AddLightBlend); r, g, b, a. The view's own in its
   * skyroom pass too.
   */
  readonly vBlend: Float32Array; // 4
  /** r_showtris: 0 off, 1 through walls, 2 visible lines only. */
  showTris: 0 | 1 | 2;
  gamma: number; // the gamma cvar
  contrast: number; // the contrast cvar
  /**
   * r_speeds' count of brush polygons, the skyroom's with the view's; written
   * before the "view" pass.
   */
  brushPolys: number;
  /** The server forces the underwater look (the screen warp). */
  forceunderwater: boolean;
  /** cl.time: the screen and sky warp, texture animation. */
  time: number;
  /** Host realtime: the water surface warp. */
  waterTime: number;
  fogDensity: number; // 0 = off
  readonly fogColor: Float32Array; // 4: r, g, b, 1
  skyfog: number;
  /** r_fastsky: the sky is one flat colour. */
  fastSky: boolean;
  /** r_skyalpha: the cloud layer's opacity. */
  skyAlpha: number;
  /** 4: the skybox wind's direction and phase (skySetupFrame), all 0 if still */
  readonly skyWind: Float32Array;
  /**
   * r_oldwater 1's wave, in radians per texel; 0 is r_oldwater 0's warp, per
   * pixel.
   */
  oldWaterWave: number;
}

/** gl_flashblend's dynamic lights, one entry a light (MAX_DLIGHTS at most). */
export interface CoronaList {
  readonly origin: Float32Array; // 3 per entry
  readonly radius: Float32Array;
  readonly color: Float32Array; // sRGB, 3 per entry
  count: number;
}

/**
 * The dynamic lights the world's shader lights per pixel, packed one after the
 * other (a `data` entry per light, MAX_DLIGHTS at most), and the clusters of
 * the view's frustum they reach (shared/dlight_clusters.ts).
 */
export interface DlightList {
  /** The number of lights listed; 0 when none is lit (r_dynamic 0, flashblend). */
  count: number;
  /**
   * 8 floats a light: origin, radius, then colour and minlight. The places
   * from `count` on have radius 0.
   */
  readonly data: Float32Array;
  /**
   * 32 * 16 * 32 clusters (x fastest), two words each: bit n of word w is
   * the light at place w * 32 + n of `data`. Empty until a view's clusters are first built
   * (r_dlightpixel off never makes it).
   */
  clusters: Uint32Array;
}

/**
 * Debug line segments, drawn over the view with no depth test. The arrays
 * grow only when a debug view asks for more.
 */
export interface LineList {
  readonly position: Float32Array; // 6 per segment
  /** RGBA bytes a segment, red in the low one (Ironwail's debug colours). */
  readonly color: Uint32Array;
  count: number;
  /** Grows both arrays to hold n segments, keeping the first `count`. */
  reserve(n: number): void;
}

/** The most runs a frame's scene polygons hold */
export const SCENE_POLY_MAX_RUNS = 64;

/** Int32s a run takes in ScenePolyList.runs */
export const SCENE_POLY_RUN_INTS = 5;
/** The picture's page (D2DTexture.id), or -1 for a flat colour */
export const SPR_PAGE = 0;
/** A D2D_BLEND_* mode */
export const SPR_BLEND = 1;
/** 1 draws both faces */
export const SPR_TWOSIDED = 2;
/** The first vertex, and how many */
export const SPR_START = 3;
export const SPR_COUNT = 4;

/**
 * The scene's polygons, triangles in runs that share a picture, blend and
 * culling. The arrays are filled up to verts and runCount.
 */
export interface ScenePolyList {
  /** x, y, z of a vertex, in world units */
  readonly pos: Float32Array;
  /** u, v of a vertex, in 0..1 of its page */
  readonly uv: Float32Array;
  /** r, g, b, a of a vertex, bytes */
  readonly color: Uint8Array;
  readonly runs: Int32Array;
  verts: number;
  runCount: number;
  /** Raised each time the list changes */
  serial: number;
}

export interface SceneTables {
  /** Filled by the front-end before each view (frontend/view_record.ts). */
  readonly view: ViewRecord;
  /** Filled by fx.step at the frame's first screen view. */
  readonly particles: ParticlePools;
  readonly world: WorldVisibility;
  /** Filled by the front-end (render/frontend/instances.ts) each pass. */
  readonly instances: InstanceTable;
  readonly lightmaps: LightmapChanges;
  readonly materials: MaterialFrames;
  /** The light styles' values, 256 (256 is normal); set once a view. */
  readonly styles: Int32Array;
  /** gl_flashblend's, filled by the front-end (render/frontend/coronas.ts). */
  readonly coronas: CoronaList;
  /** The lit dynamic lights (render/frontend/dynamic_light.ts dlightsFill). */
  readonly dlights: DlightList;
  /** Core's one list (render/frontend/scene_poly.ts), which the CSQC builtins fill. */
  readonly polys: ScenePolyList;
  /** r_showbboxes' boxes (render/frontend/debug_view.ts); empty while it is off. */
  readonly lines: LineList;
}

// A texture handle is a non-negative integer; -1 is none. The backend never
// reuses one, so a late external image for a disposed handle finds nothing.

/** RGBA pixels (a 32-bit sprite frame, an external image). */
export interface TextureDesc {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array; // RGBA, width * height * 4
  readonly mipmap: boolean;
  /**
   * The filter, both ways, of a texture with one level (`mipmap` false) that
   * gl_texturemode never changes. Left out, the texture follows
   * gl_texturemode.
   */
  readonly filter?: "nearest" | "linear";
  /** The pixels are plain values; left out, they are sRGB colours. */
  readonly raw?: boolean;
}

/** 8-bit palette indexes, with the upload flags the model loaders pass. */
export interface PalettedDesc {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array; // palette indexes, width * height
  readonly mipmap: boolean;
  readonly alpha: boolean;
  readonly splitFullbright: boolean;
  readonly keepBase: boolean;
  readonly fence: boolean;
}

/**
 * Sentinel `lightnormalindex` byte marking a vertex referenced by a display
 * list that is missing from a malformed pose: `glDrawAliasFrame` places it
 * at the origin, matching C's null-vertex behavior. Real normal indices are
 * under 162.
 */
export const POSEVERT_MISSING = 255;

/**
 * An .mdl's streams, made by the front-end (frontend/alias_mesh.ts). Its
 * poses are the header's packed vertexes, decoded by the backend the first
 * time each is drawn: every pose as floats up front costs about 26 MB on
 * lq_e1m1 (a deliberate deviation from a float position and normal per
 * pose).
 */
export interface MdlMeshDesc {
  readonly kind: "mdl";
  readonly numVerts: number;
  readonly numPoses: number;
  readonly indices: Uint32Array; // triangle list
  readonly uv: Float32Array; // 2 per vertex
  /** Per pose, 4 bytes per vertex: x, y, z, normal index (POSEVERT_MISSING). */
  readonly poses: readonly Uint8Array[];
  readonly scale: ArrayLike<number>; // 3
  readonly scaleOrigin: ArrayLike<number>; // 3
  /** Model space, holding every vertex of every pose */
  readonly cullCenter: Float64Array; // 3
  readonly cullRadius: number;
}

/**
 * A skeletal model's streams (an MD5 replacement or an IQM), made by the
 * front-end (render/frontend/md5_mesh.ts skelMakeMesh): the bind pose, each
 * vertex's four joints and weights, and every pose's skin matrices, which the
 * backend draws from as they are (a bone texture) and skins on the CPU for a
 * pose's template (the shadow) the first time it is drawn.
 */
export interface SkelMeshDesc {
  readonly kind: "skeletal";
  readonly numVerts: number;
  readonly numPoses: number;
  readonly numJoints: number;
  readonly indices: Uint32Array; // triangle list, wound as an .mdl's
  readonly uv: Float32Array; // 2 per vertex
  readonly position: Float32Array; // bind pose, 3 per vertex
  readonly normal: Float32Array; // as position
  readonly joints: Uint16Array; // 4 per vertex
  readonly weights: Float32Array; // 4 per vertex, summing to 1
  /** Skin matrices, numPoses * numJoints * 12 floats. */
  readonly poses: Float32Array;
  /** Model space, holding every vertex of every pose */
  readonly cullCenter: Float64Array; // 3
  readonly cullRadius: number;
}

/** One model's streams, decoded by the front-end. */
export type AliasMeshDesc = MdlMeshDesc | SkelMeshDesc;

/** A lightmap page's size in luxels, and in bytes of one plane (RGBA). */
export const BLOCK_WIDTH = 256;
export const BLOCK_HEIGHT = 256;
export const BLOCK_BYTES = BLOCK_WIDTH * BLOCK_HEIGHT * 4;
/** The most lightmap pages a map may have. */
export const MAX_SANITY_LIGHTMAPS = 1 << 20;
/**
 * The dynamic lights' plane of a page (materials.ts), after the style planes
 * 0 to 2, of which a map has lightmapPlanes.
 */
export const LM_DLIGHT = 3;

/**
 * The front-end's side of dropping the style planes, which only stains write
 * after the load: the backend releases them once the card has them, and has
 * them filled again from the map's light data to upload them anew.
 */
export interface StylePlaneSource {
  /** The planes' bytes exist (stains fill them again). */
  resident(): boolean;
  /** Stains may write them: don't release them. */
  wanted(): boolean;
  /** The planes, filled again first if they were released. */
  fill(): readonly Uint8Array[];
  /**
   * Writes page `page`'s surfaces into one zeroed block a plane, leaving the
   * planes released.
   */
  fillBlock(page: number, blocks: readonly Uint8Array[]): void;
  /** The front-end drops its planes' bytes. */
  release(): void;
}

/** WorldDesc.flags: a sky surface: positions only, the shader works out s/t. */
export const WORLD_SURF_SKY = 1;
/** WorldDesc.flags: a liquid, whose vertices are its warp polygons'. */
export const WORLD_SURF_WATER = 2;
/** WorldDesc.flags: under a liquid, so its batch warps (SURF_UNDERWATER). */
export const WORLD_SURF_UNDERWATER = 4;
/** WorldDesc.flags: a liquid drawn without a lightmap (SURF_DRAWTILED). */
export const WORLD_SURF_TILED = 8;

/** MaterialRows.materialFlags: its frame cycles with the time (`+0` to `+9`). */
export const WORLD_MATERIAL_CYCLE = 1;
/** MaterialRows.materialFlags: it has alternate frames (`+a` to `+j`). */
export const WORLD_MATERIAL_ALTERNATE = 2;
/** MaterialRows.materialFlags: GLQuake's mirror texture (window02_1). */
export const WORLD_MATERIAL_MIRROR = 4;

/**
 * Brush model surfaces as a triangle list, a row a surface: the world's
 * (WorldDesc) or one model's loaded after it (BrushModelDesc).
 */
export interface SurfaceRows {
  readonly numVerts: number; // triangle list
  readonly numSurfaces: number;
  readonly position: Float32Array; // 3 per vertex
  /** The surface's plane normal, flipped for SURF_PLANEBACK; 3 per vertex */
  readonly normal: Float32Array;
  readonly uv: Float32Array; // 2 per vertex
  readonly lmUv: Float32Array; // 2 per vertex
  /** The surface's 4 light styles, 255 from the first 255 on; 4 per vertex */
  readonly lmStyles: Uint8Array;
  /** Per surface, as are the next five. 0 vertices: nothing to draw. */
  readonly firstVertex: Int32Array;
  readonly vertexCount: Int32Array;
  readonly lmPage: Int32Array; // -1 none
  readonly flags: Uint8Array; // WORLD_SURF_*
  /** The surface's texture, a row of the material table; -1 for none. */
  readonly material: Int32Array;
  /**
   * 4 per surface: the plane's normal and distance, negated for
   * SURF_PLANEBACK, so the side it faces is the positive one.
   */
  readonly plane: Float32Array;
}

/**
 * Textures the surface rows name, numbered in the order the rows first name
 * them: the material table's rows from the descriptor's first on.
 */
export interface MaterialRows {
  readonly numMaterials: number;
  readonly materialTexture: Int32Array; // the base texture's handle
  readonly materialFlags: Uint8Array; // WORLD_MATERIAL_*
  readonly materialName: readonly string[];
  /** The textures its cycle shows, its own first (only that one if still). */
  readonly materialCycle: readonly Int32Array[];
  /** Its row of Scene.tables.materials at the time of the load. */
  readonly materialFrames: MaterialFrames;
}

/**
 * The map's brush surfaces, written by the front-end at map load
 * (frontend/world_desc.ts) and given to SceneResources.loadWorld, from which
 * the backend builds its world batches and brush models. Row k is the world
 * model's surface k, so the indices match surfaceVisible; the external brush
 * models' surfaces (an ammo box's `.bsp`) follow, a file after another.
 * Stage 6 PR 3c; the materials, the lightmap pages and the planes come in
 * later parts.
 */
export interface WorldDesc extends SurfaceRows, MaterialRows {
  /**
   * The batch sort: the surface's first leaf times 2^24, plus its index; -1
   * in no leaf (a brush model's surface). Float64: it passes 2^31.
   */
  readonly order: Float64Array;
  /**
   * The brush models whose surfaces these rows are: 0 the world, then its
   * inline submodels (`*1`, `*2`, ...) in submodel order, then the external
   * models. A brush entity's model is the one whose first row is its
   * instance's `firstSurface` (frontend/brush_models.ts brushModelFirstRow).
   */
  readonly numModels: number;
  readonly modelFirstSurface: Int32Array; // per model, a row
  readonly modelSurfaceCount: Int32Array;
  /** The lightmap pages (lmPage's range): BLOCK_WIDTH x BLOCK_HEIGHT each. */
  readonly numPages: number;
  /** The pages hold one light a texel (no .lit, no stains), not three. */
  readonly monoLight: boolean;
  /**
   * The map's 1 to 3 light style planes: 256 x 256 x 4 bytes per page, page
   * after page; none without pages. The front-end owns and keeps writing
   * these and dlightPlane (dynamic lights, stains), and marks what changed in
   * Scene.tables.lightmaps: the backend keeps them and uploads from them, and
   * releases the style planes once uploaded (styleSource).
   */
  readonly stylePlanes: readonly Uint8Array[];
  /** Lets the backend drop stylePlanes' bytes and have them filled again. */
  readonly styleSource: StylePlaneSource;
  /** The dynamic lights' plane, laid out as a style plane; empty without pages. */
  readonly dlightPlane: Uint8Array;
  /**
   * For the warm-up: the first of the map's liquid textures (`*` names) with
   * one, drawn or not, or -1; and whether it has a sky texture.
   */
  readonly waterTexture: number;
  readonly hasSky: boolean;
}

/**
 * One brush model the map's WorldDesc has no shared geometry for: a model
 * precached during the map, or the world itself drawn as an entity. Its rows
 * and its new materials follow every one before them.
 */
export interface BrushModelDesc extends SurfaceRows, MaterialRows {
  /** The instance table's `firstSurface` for the model. */
  readonly firstSurface: number;
  /** The material table's row of this descriptor's first material. */
  readonly firstMaterial: number;
}

/**
 * Textures and alias meshes by handle (stage 6 PR 2). Creating and disposing
 * may allocate; drawing doesn't. An alias model's mesh is made from the
 * front-end's streams (createAliasMesh), the world's batches from a WorldDesc
 * (loadWorld).
 */
export interface SceneResources {
  createTexture(desc: TextureDesc): number;
  /**
   * One handle names the base texture and its fullbright layer, if it has
   * one, so disposing it frees both.
   */
  createPalettedTexture(desc: PalettedDesc): number;
  /**
   * Replaces the contents of `handle`, and maybe its size; the handle stays
   * valid. A freed or unknown handle drops the pixels.
   */
  replaceTexture(handle: number, desc: TextureDesc | PalettedDesc): void;
  /** Replaces a world texture (and its glow layer) from external images. */
  loadExternalTexture(
    handle: number,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  /** Replaces an alias skin from an external image. */
  loadExternalSkin(handle: number, name: string): void;
  /**
   * Null when no replacement image's size is being read, else a promise for
   * when they all are known: the world's texture arrays are sized by them
   * (loadExternalTexture starts each read), so loadWorld is best called after.
   */
  externalSizesReady(): Promise<void> | null;
  /** Ends the size reads and the wait for them: nobody waits for them now. */
  cancelExternalSizes(): void;
  /**
   * A skybox's cube: six RGBA faces of `size` by `size`, top row first, in
   * the order +X, -X, +Y, -Y, +Z, -Z. A null face is black. It is always
   * mipmapped and linear, whatever gl_texturemode is.
   */
  createCubeTexture(
    size: number,
    faces: readonly (Uint8Array | null)[],
  ): number;
  disposeTexture(handle: number): void;
  /**
   * gl_texturemode changed the filters: gives them to the textures made with
   * the mode, and the anisotropy.
   */
  textureModeChanged(): void;
  /** A model's mesh from its streams; the handle is the header's `mesh`. */
  createAliasMesh(desc: AliasMeshDesc): number;
  /** Frees an alias mesh; its handle then names nothing. */
  disposeMesh(handle: number): void;
  /**
   * The map's world surfaces, once a map, after its lightmaps are built
   * (frontend/world_desc.ts worldDescBuild). The backend builds its world
   * batches, the liquids' and sky's geometry and the inline brush models'
   * from them, and the lightmap pages' textures over its planes. Of `world`
   * it keeps only `stylePlanes` and `dlightPlane`, which the front-end goes on
   * writing: the front-end frees the vertex arrays as soon as it returns. It
   * sizes `tables.world` and `tables.lightmaps` for the map, so take those from
   * `tables` again after it.
   */
  loadWorld(world: WorldDesc): void;
  /**
   * A brush model the loaded world's descriptor doesn't have
   * (frontend/brush_models.ts), the first time one of its entities is drawn.
   * The backend builds its shared geometry and adds its materials to the
   * table; clearWorld frees them. It keeps nothing of `model`, whose vertex
   * arrays are freed as soon as it returns.
   */
  loadBrushModel(model: BrushModelDesc): void;
  /**
   * Frees what the last map built: what each entity keeps by its render key
   * (the keys start again, so the records go too), the sprites' materials, the
   * world batches, the liquids and sky, the brush entities' meshes and the
   * lightmap pages' textures. Before the next map's lightmaps.
   */
  clearWorld(): void;
  /**
   * The scrolling sky's two layers (texture handles). The backend keeps the
   * handles and makes the sky's materials from them at the next draw or
   * warm-up after clearWorld. Disposing a layer leaves the sky without it, so
   * a map with no sky needs no call.
   */
  setSkyLayers(
    solid: number,
    alpha: number,
    flat: readonly [number, number, number],
  ): void;
  /**
   * The box (createCubeTexture) drawn in place of both sky layers, or -1 for
   * the scrolling sky.
   */
  setSkyBox(cube: number): void;
}

/**
 * Web-only (Icaro, no C counterpart): the 3D view's depth and entity labels,
 * row by row from the top left. Each array has width * height items.
 */
export interface ViewBuffers {
  width: number;
  height: number;
  /** Distance along the view axis, Quake units; 0 where nothing was drawn */
  depth: Float32Array;
  /** The entity's index in clEntities; 0 for the world and for nothing */
  labels: Uint16Array;
}

/**
 * One pass of a view: the view behind a portal, into a target of its own;
 * the skyroom behind its sky; or the view itself (frontend/view_passes.ts).
 */
export type ScenePass = "portal" | "skyroom" | "view";

/** Eyes Scene.readHeadPose may give: stereo and quad-view headsets. */
export const XR_MAX_VIEWS = 4;

export interface Scene {
  readonly resources: SceneResources;
  /** Allocated by the backend. */
  readonly tables: SceneTables;
  /** Once, before any other call but the resources': cvars, scene, camera. */
  init(): void;
  /**
   * Once a frame, before any view: the canvas's resolution (the pixel ratio,
   * and the dynamic resolution, which maxfps and timedemo hold) and the GPU
   * timer.
   */
  beginFrame(maxfps: number, timedemo: boolean, now: number): void;
  /**
   * Draws the tables now, as one pass. A view's first pass presents the view
   * before it, when there is one this frame, and draws the 2D since under
   * itself; a "view" pass over a skyroom (view.skyMask) goes on from it. A
   * "portal" pass draws into its own target (view.portalTarget) before them,
   * and presents nothing.
   */
  draw(pass: ScenePass): void;
  /**
   * The end of the frame: warp, then gamma, on the last view if it has not
   * been presented. Runs on frames with no view too.
   */
  present(): void;
  /**
   * The 2D drawn since the last view (ui/draw2d.ts), over it: the HUD, the
   * menus and the console.
   */
  draw2D(): void;
  /**
   * Starts compiling what the loaded map's first frames will draw with, in
   * the view record's fog. After loadWorld; a warm-up still running is
   * dropped.
   */
  warmup(): void;
  /** Calls back once the warm-up has ended or timed out, or at once. */
  whenWarm(callback: () => void): void;
  cancelWarmup(): void;
  /**
   * The last view's colour, depth and entity labels, drawn again at this size
   * (Renderer.readViewBuffers). Null when nothing can be drawn.
   */
  readViewBuffers(width: number, height: number): Promise<ViewBuffers> | null;
  /**
   * Waits until the GPU has drawn all it was sent (glFinish), for
   * timerefresh. Nothing on WebGPU, which can't wait.
   */
  finish(): void;
  /** The GPU timer (r_gputime): 0 off, 1 timing, 2 it can't. */
  readonly gpuStatus: number;
  /** Frames with a GPU time, and their sum: they only grow. */
  readonly gpuSamples: number;
  readonly gpuTotalMs: number;
  /**
   * WebXR: poses the rig at the view record's camera and writes this frame's
   * eye frusta, before the pass is culled and drawn. frusta: per eye, 4
   * planes of normal x, y, z and dist, in world units (32 floats for 2
   * eyes). Returns the eye count: -1 outside XR, 0 in XR before the first
   * pose. The head origin the next frame's view leaf uses is the WebXR
   * driver's (vid_state.ts xrGetHeadOrigin).
   */
  readHeadPose(frusta: Float32Array): number;
}
