// Origin: Icaro
// The scene port (docs/design/stage-6-contracts.md, Rendering): what the
// three.js backend draws, as numbers, typed arrays and records, with no Quake
// structs. The backend implements Scene and allocates its tables; the
// front-end and fx/ write them. Types only. Each stage 6 renderer PR adds its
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
/**
 * The world's visibility: the front-end marks the PVS and writes it here
 * when it changes. Sized at map load by the backend.
 */
export interface WorldVisibility {
  /** One byte per surface of the world model: 1 when the PVS shows it. */
  readonly surfaceVisible: Uint8Array;
}

/**
 * The lightmap pages' changes: the front-end's lighting marks them as dynamic
 * lights and stains rewrite texels, and empties a page once the backend has
 * uploaded it. Sized at map load by the backend, one entry a page.
 */
export interface LightmapChanges {
  /** l, t, w and h a page: the rectangle that changed (w and h 0 for none). */
  readonly rects: Int32Array;
  /** The planes to upload a page, a bit a plane (1 << 3 is the dlights'). */
  readonly dirty: Uint8Array;
}

export interface SceneTables {
  /** Filled by fx.step at the frame's first screen view. */
  readonly particles: ParticlePools;
  readonly world: WorldVisibility;
  readonly lightmaps: LightmapChanges;
  /** The light styles' values, 256 (256 is normal); set once a view. */
  readonly styles: Int32Array;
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
 * Textures and alias meshes by handle (stage 6 PR 2). Creating and disposing
 * may allocate; drawing doesn't. The uploader's alias hooks still give a
 * model its mesh (AliasHdr.mesh); createAliasMesh, the world and the sky come
 * in later PRs.
 */
export interface SceneResources {
  createTexture(desc: TextureDesc): number;
  /**
   * One handle names the base texture and its fullbright layer, if it has
   * one, so disposing it frees both.
   */
  createPalettedTexture(desc: PalettedDesc): number;
  /** Replaces a world texture (and its glow layer) from external images. */
  loadExternalTexture(
    handle: number,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void;
  /** Replaces an alias skin from an external image. */
  loadExternalSkin(handle: number, name: string): void;
  disposeTexture(handle: number): void;
  /** Frees an alias mesh; its handle then names nothing. */
  disposeMesh(handle: number): void;
}

export interface Scene {
  readonly resources: SceneResources;
  /** Allocated by the backend. */
  readonly tables: SceneTables;
  /**
   * WebXR: writes this frame's eye frusta and the head origin they give,
   * once the backend has posed the rig. frusta: per eye, 4 planes of normal
   * x, y, z and dist, in world units (32 floats for 2 eyes). origin: 3
   * floats, kept when there is no head yet. Returns the eye count: -1
   * outside XR, 0 in XR before the first pose.
   */
  readHeadPose(origin: Float32Array, frusta: Float32Array): number;
}
