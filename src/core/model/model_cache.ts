/**
 * Instantiable Quake model cache (`ModelCache`) owning the known-model table,
 * O(1) name index, grow-only PVS decompression buffers, BSP point-in-leaf
 * traversal, texture fallback initialization, and format-loader dispatch.
 *
 * Imports no ambient singletons so tests and multi-instance hosts can create
 * isolated caches without touching `defaultModelCache` or global `model_state`.
 *
 * Origin: WinQuake/gl_model.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c
 *
 * @module
 */

import { MAX_MAP_HULLS, MIPLEVELS } from "../bspfile.ts";
import type { GpuTexture, ModelUploader } from "../render_port.ts";
import {
  type aliashdr_t,
  hull_t,
  IDPOLYHEADER,
  IDSPRITEHEADER,
  isLeafNode,
  MD5_UNTRIED,
  type mleaf_t,
  type mnode_t,
  mod_alias,
  mod_brush,
  mod_sprite,
  model_t,
  type ModelCacheData,
  type mplane_t,
  type msurface_t,
  ST_SYNC,
  texture_t,
} from "./mod_types.ts";
import { createModelState, type model_state_t } from "./model_state.ts";

export type * from "./mod_types.ts";
export type { model_state_t, ModelUploader };

// Deliberate deviation: 2048 (id: 512; Ironwail's is 4096). mg3/secret2 alone
// has 525 brush submodels. Only the first 512 are allocated up front; findName
// adds the rest on demand.

/** Maximum number of cached model slots allowed in a `ModelCache`. */
export const MAX_MOD_KNOWN: number = 2048;

/** Number of `model_t` slots pre-allocated when a `ModelCache` is constructed. */
const INITIAL_MOD_KNOWN = 512;

/** File reader and format-specific decoders invoked by `ModelCache.loadModel`. */
export interface ModelLoaders {
  /** Reads a virtual file path into an `ArrayBuffer`, or `null` if absent. */
  loadFile: (name: string) => ArrayBuffer | null;
  /** Decodes a Quake `.mdl` alias model buffer into `mod`. */
  loadAlias: (mod: model_t, buf: ArrayBuffer) => void;
  /** Decodes a Quake `.spr` sprite model buffer into `mod`. */
  loadSprite: (mod: model_t, buf: ArrayBuffer) => void;
  /** Decodes a Quake `.bsp` brush model buffer into `mod`. */
  loadBrush: (mod: model_t, buf: ArrayBuffer) => void;
}

/** Construction options for `ModelCache`. */
export interface ModelCacheOptions {
  /** Backing model-loading state (defaults to a fresh `createModelState()`). */
  state?: model_state_t;
  /** Initial client-asset loading flag (defaults to `true`). */
  loadClientAssets?: boolean;
  /** File reader and format decoders used by `loadModel` / `forName` / `extraData`. */
  loaders?: Partial<ModelLoaders>;
  /** Console diagnostic sink for `decompressVis` warnings and `print` (defaults to no-op). */
  printf?: (msg: string) => void;
  /** Fatal error callback matching `Sys_Error` (defaults to throwing `Error`). */
  sysError?: (msg: string) => never;
  /** Recoverable error callback matching `COM_HostError` (defaults to throwing `Error`). */
  hostError?: (msg: string) => never;
}

function defaultPrintf(): void {}

function defaultSysError(msg: string): never {
  throw new Error("Sys_Error: " + msg);
}

function defaultHostError(msg: string): never {
  throw new Error("Host_Error: " + msg);
}

/**
 * Reads a NUL-terminated Latin-1 string of at most `maxLen` bytes starting at
 * `offset` in `bytes`, stopping early at `0` or the end of `bytes`.
 */
export function readString(
  bytes: ArrayLike<number>,
  offset: number,
  maxLen: number,
): string {
  const limit = Math.min(maxLen, Math.max(0, bytes.length - offset));
  let s = "";
  for (let i = 0; i < limit; i++) {
    const c = bytes[offset + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }

  return s;
}

function resetModelSlot(mod: model_t): void {
  mod.type = mod_brush;
  mod.numframes = 0;
  mod.synctype = ST_SYNC;

  mod.flags = 0;
  mod.doublesize = false;
  mod.fulllight = false;
  mod.extraflags_list = null;

  mod.md5state = MD5_UNTRIED;
  mod.md5hdr = null;

  mod.mins.fill(0);
  mod.maxs.fill(0);
  mod.radius = 0;

  mod.clipbox = false;
  mod.clipmins.fill(0);
  mod.clipmaxs.fill(0);

  mod.firstmodelsurface = 0;
  mod.nummodelsurfaces = 0;

  mod.numsubmodels = 0;
  mod.submodels = null;

  mod.numplanes = 0;
  mod.planes = null;

  mod.numleafs = 0;
  mod.leafs = null;

  mod.numvertexes = 0;
  mod.vertexes = null;

  mod.numedges = 0;
  mod.edges = null;

  mod.numnodes = 0;
  mod.nodes = null;

  mod.numtexinfo = 0;
  mod.texinfo = null;

  mod.numsurfaces = 0;
  mod.surfaces = null;

  mod.numsurfedges = 0;
  mod.surfedges = null;

  mod.numclipnodes = 0;
  mod.clipnodes = null;

  mod.nummarksurfaces = 0;
  mod.marksurfaces = null;

  for (let i = 0; i < MAX_MAP_HULLS; i++) {
    const hull = mod.hulls[i];
    if (hull === undefined) {
      mod.hulls[i] = new hull_t();
    } else {
      hull.clipnodes = null;
      hull.planes = null;
      hull.firstclipnode = 0;
      hull.lastclipnode = 0;
      hull.clip_mins.fill(0);
      hull.clip_maxs.fill(0);
    }
  }
  mod.hulls.length = MAX_MAP_HULLS;

  mod.numtextures = 0;
  mod.textures = null;

  mod.visdata = null;
  mod.viswarn = false;
  mod.lightdata = null;
  mod.litfile = false;
  mod.haslitwater = false;
  mod.entities = null;
  mod.contentstransparent = 0;

  mod.cache.data = null;
  mod._threeTextures.clear();
}

/**
 * Instantiable Quake model cache owning the `known` model table, O(1) name
 * lookup index, grow-only PVS decompression buffers, client-asset flag, and
 * model lifecycle operations (`Mod_Init`, `Mod_FindName`, `Mod_LoadModel`,
 * `Mod_ForName`, `Mod_Extradata`, `Mod_PointInLeaf`, `Mod_ClearAll`,
 * `Mod_TouchModel`, `Mod_Print`, `R_InitTextures`).
 */
export class ModelCache {
  /** Shared model-loading state backing this cache (`loadmodel`, `mod_numknown`, `uploader`, etc.). */
  readonly state: model_state_t;
  /** Pre-allocated `model_t` slot table (`INITIAL_MOD_KNOWN` up front, growing up to `MAX_MOD_KNOWN`). */
  readonly known: model_t[];

  #nameIndex: Map<string, number> = new Map<string, number>();
  #indexedCount = 0;

  // Deliberate deviation (QuakeSpasm Mod_NoVisPVS / Mod_DecompressVis): the C
  // sizes both PVS rows at MAX_MAP_LEAFS/8. Here they grow to fit the loaded
  // model's leaf count in Mod_LoadLeafs (allocVisBuffers), never per frame.
  #novis: Uint8Array = new Uint8Array(0);
  #decompressed: Uint8Array = new Uint8Array(0);

  #loadClientAssets: boolean;
  #initialized = false;

  #loaders: Partial<ModelLoaders>;
  #printf: (msg: string) => void;
  #sysError: (msg: string) => never;
  #hostError: (msg: string) => never;

  /** Creates a `ModelCache` with 512 pre-allocated `model_t` slots and fresh or injected state. */
  constructor(options: ModelCacheOptions = {}) {
    this.state = options.state !== undefined ?
      options.state :
      createModelState();
    this.#loadClientAssets = options.loadClientAssets !== undefined ?
      options.loadClientAssets :
      true;
    this.#loaders = options.loaders !== undefined ? { ...options.loaders } : {};
    this.#printf = options.printf !== undefined ?
      options.printf :
      defaultPrintf;
    this.#sysError = options.sysError !== undefined ?
      options.sysError :
      defaultSysError;
    this.#hostError = options.hostError !== undefined ?
      options.hostError :
      defaultHostError;

    this.known = new Array<model_t>(INITIAL_MOD_KNOWN);
    for (let i = 0; i < INITIAL_MOD_KNOWN; i++) {
      this.known[i] = new model_t();
    }
    this.#resyncIndex();
  }

  /** Whether client-only assets (external textures/skins, MD5 replacements, `.lit`) are loaded. */
  get loadClientAssets(): boolean {
    return this.#loadClientAssets;
  }

  /** Sets whether client-only assets are loaded (`Mod_SetLoadClientAssets`). */
  setLoadClientAssets(load: boolean): void {
    this.#loadClientAssets = load;
  }

  /** Whether `init()` has been called on this model cache. */
  get initialized(): boolean {
    return this.#initialized;
  }

  /** Number of live model names currently indexed in `#nameIndex` for O(1) lookup. */
  get nameIndexSize(): number {
    return this.#nameIndex.size;
  }

  /** Merges file-reading and format-decoding callbacks used by `loadModel`. */
  setLoaders(loaders: Partial<ModelLoaders>): void {
    if (loaders.loadFile !== undefined) {
      this.#loaders.loadFile = loaders.loadFile;
    }
    if (loaders.loadAlias !== undefined) {
      this.#loaders.loadAlias = loaders.loadAlias;
    }
    if (loaders.loadSprite !== undefined) {
      this.#loaders.loadSprite = loaders.loadSprite;
    }
    if (loaders.loadBrush !== undefined) {
      this.#loaders.loadBrush = loaders.loadBrush;
    }
  }

  /**
   * Registers the renderer's GPU upload and mesh-building port (`Mod_RegisterUploader`).
   * Passing `null` resets to pure CPU mode.
   */
  registerUploader(uploader: ModelUploader | null): void {
    if (uploader === this.state.uploader) return;
    this.state.uploader = uploader;
    if (uploader === null) return;

    if (this.#initialized === true) {
      uploader.initCvars();
    }
    if (
      this.state.r_notexture_mip !== null &&
      this.state.r_notexture_mip.gl_texture === null
    ) {
      uploader.createFallbackTexture(this.state.r_notexture_mip);
    }
  }

  /** Marks the cache initialized, initializes uploader cvars if bound, and fills `#novis` (`Mod_Init`). */
  init(): void {
    this.#initialized = true;
    if (this.state.uploader !== null) {
      this.state.uploader.initCvars();
    }
    this.initNoVis();
  }

  /**
   * Creates or returns the 16x16 checkerboard fallback `texture_t` (`R_InitTextures`),
   * attaching its GPU texture via the registered uploader when present.
   */
  initFallbackTexture(): texture_t {
    if (this.state.r_notexture_mip !== null) {
      if (
        this.state.r_notexture_mip.gl_texture === null &&
        this.state.uploader !== null
      ) {
        this.state.uploader.createFallbackTexture(this.state.r_notexture_mip);
      }
      return this.state.r_notexture_mip;
    }

    const fallback = new texture_t();
    fallback.name = "notexture";
    fallback.width = 16;
    fallback.height = 16;

    const totalSize = 16 * 16 + 8 * 8 + 4 * 4 + 2 * 2;
    fallback.pixels = new Uint8Array(totalSize);
    fallback.offsets[0] = 0;
    fallback.offsets[1] = 16 * 16;
    fallback.offsets[2] = fallback.offsets[1] + 8 * 8;
    fallback.offsets[3] = fallback.offsets[2] + 4 * 4;

    for (let m = 0; m < MIPLEVELS; m++) {
      const size = 16 >> m;
      const half = 8 >> m;
      let offset = fallback.offsets[m];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const alternate = (y < half) !== (x < half);
          fallback.pixels[offset++] = alternate === true ? 0 : 0xff;
        }
      }
    }

    fallback.gl_texture = null;
    if (this.state.uploader !== null) {
      this.state.uploader.createFallbackTexture(fallback);
    }

    this.state.r_notexture_mip = fallback;
    return this.state.r_notexture_mip;
  }

  /** Whether a renderer `ModelUploader` is bound to this cache (`Mod_HasUploader`). */
  hasUploader(): boolean {
    return this.state.uploader !== null;
  }

  /** Delegates to the bound uploader's `loadTexture`, or returns `null` in CPU-only mode. */
  loadTexture(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
    mipmap: boolean,
    alpha: boolean,
    splitFullbright: boolean,
    keepBase = false,
    fence = false,
  ): GpuTexture | null {
    if (this.state.uploader === null) return null;
    return this.state.uploader.loadTexture(
      name,
      width,
      height,
      data,
      mipmap,
      alpha,
      splitFullbright,
      keepBase,
      fence,
    );
  }

  /** Delegates to the bound uploader's `checkAnisotropy` (`GL_CheckAnisotropy`). */
  checkAnisotropy(maxAnisotropy: number): void {
    if (this.state.uploader === null) return;
    this.state.uploader.checkAnisotropy(maxAnisotropy);
  }

  /** Delegates to the bound uploader's `loadExternalTexture` when both uploader and texture are non-null. */
  loadExternalTexture(
    texture: GpuTexture | null,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void {
    if (this.state.uploader === null || texture === null) return;
    this.state.uploader.loadExternalTexture(texture, base, glow, mask);
  }

  /** Delegates to the bound uploader's `loadExternalSkin` when both uploader and texture are non-null. */
  loadExternalSkin(texture: GpuTexture | null, name: string): void {
    if (this.state.uploader === null || texture === null) return;
    this.state.uploader.loadExternalSkin(texture, name);
  }

  /** Delegates to the bound uploader's `subdivideSurface` (`Mod_SubdivideSurfaceHook`). */
  subdivideSurface(s: msurface_t): void {
    if (this.state.uploader === null) return;
    this.state.uploader.subdivideSurface(s);
  }

  /** Delegates to the bound uploader's `makeAliasModelDisplayLists`. */
  makeAliasModelDisplayLists(mod: model_t, hdr: aliashdr_t): void {
    if (this.state.uploader === null) return;
    this.state.uploader.makeAliasModelDisplayLists(mod, hdr);
  }

  /** Delegates to the bound uploader's `loadMD5MeshModel`, or returns `null` when unbound. */
  loadMD5MeshModel(
    mod: model_t,
    meshText: string,
    animText: string | null,
  ): aliashdr_t | null {
    if (this.state.uploader === null) return null;
    return this.state.uploader.loadMD5MeshModel(mod, meshText, animText);
  }

  /** Delegates to the bound uploader's `initSky` (`Mod_InitSkyHook`). */
  initSky(tx: texture_t): void {
    if (this.state.uploader === null) return;
    this.state.uploader.initSky(tx);
  }

  /** Returns the bound uploader's `r_novis` value, or `0` in CPU-only mode. */
  getNoVis(): number {
    return this.state.uploader !== null ? this.state.uploader.novis() : 0;
  }

  /** Returns the bound uploader's fullbright palette start index, or `0` in CPU-only mode. */
  getFullbright(): number {
    return this.state.uploader !== null ? this.state.uploader.fullbright() : 0;
  }

  /** Returns the bound uploader's `r_nolerp_list` string, or `""` in CPU-only mode. */
  getNoLerpList(): string {
    return this.state.uploader !== null ? this.state.uploader.nolerpList() : "";
  }

  /** Fills the all-visible PVS fallback buffer with `0xff` (`Mod_Init`'s memset of `mod_novis`). */
  initNoVis(): void {
    this.#novis.fill(0xff);
  }

  /**
   * Grows the reusable `#novis` and `#decompressed` PVS row buffers to hold at
   * least `numleafs` visibility bits (`Mod_AllocVisBuffers`). Buffers only grow
   * so rows handed out for earlier models remain valid in length.
   */
  allocVisBuffers(numleafs: number): void {
    const row = (numleafs + 7) >> 3;
    if (row > this.#decompressed.length) {
      this.#decompressed = new Uint8Array(row);
    }
    if (row > this.#novis.length) {
      this.#novis = new Uint8Array(row);
      this.#novis.fill(0xff);
    }
  }

  /**
   * Decompresses an RLE-encoded PVS row into the reusable `#decompressed`
   * buffer (`Mod_DecompressVis`). Performs zero allocations once sized.
   */
  decompressVis(
    inVis: Uint8Array | null,
    inOffset: number,
    model: model_t,
    numleafs: number = model.numleafs,
  ): Uint8Array {
    const row = (numleafs + 7) >> 3;
    let outIdx = 0;

    if (row > this.#decompressed.length) {
      this.allocVisBuffers(numleafs); // model built without Mod_LoadLeafs
    }

    const decompressed = this.#decompressed;

    if (inVis === null) {
      // no vis info, so make all visible
      for (let i = 0; i < row; i++) {
        decompressed[i] = 0xff;
      }
      return decompressed;
    }

    let pos = inOffset;
    const inend = inVis.length;

    while (outIdx < row) {
      // Deliberate deviation: C reads on past the end of the vis lump. A
      // typed array returns undefined there and this loop never advanced,
      // so truncated vis data hung the client and server. Stop at the end
      // of the data and leave the rest of the row not visible.
      if (pos < 0 || pos >= inend) {
        if (model.viswarn !== true) {
          model.viswarn = true;
          this.#printf(
            'Mod_DecompressVis: input underrun on model "' + model.name + '"\n',
          );
        }

        decompressed.fill(0, outIdx, row);
        break;
      }

      const byte = inVis[pos];
      if (byte !== 0) {
        decompressed[outIdx] = byte;
        outIdx++;
        pos++;
        continue;
      }

      // a zero run past the end of the data counts as an empty run
      let c = pos + 1 < inend ? inVis[pos + 1] : 0;
      pos += 2;

      // QuakeSpasm clamps a run past the end of the row so it can't write
      // past the buffer. Deliberate deviation: QuakeSpasm and Ironwail
      // clamp silently (their overrun warning can't be reached after the
      // clamp); the port warns once, as the vis data is bad.
      if (c > row - outIdx) {
        if (model.viswarn !== true) {
          model.viswarn = true;
          this.#printf(
            'Mod_DecompressVis: output overrun on model "' + model.name + '"\n',
          );
        }

        c = row - outIdx;
      }

      for (let j = 0; j < c; j++) {
        decompressed[outIdx] = 0;
        outIdx++;
      }
    }

    return decompressed;
  }

  /**
   * Returns the decompressed PVS row for `leaf` in `model` (`Mod_LeafPVS`),
   * returning `#novis` for solid leaf 0. Performs zero allocations once sized.
   */
  leafPVS(leaf: mleaf_t, model: model_t): Uint8Array {
    if (
      model.leafs !== null &&
      model.leafs.length > 0 &&
      leaf === model.leafs[0]
    ) {
      if (((model.numleafs + 7) >> 3) > this.#novis.length) {
        this.allocVisBuffers(model.numleafs); // model built without Mod_LoadLeafs
      }
      return this.#novis;
    }
    return this.decompressVis(
      leaf.compressed_vis,
      leaf.compressed_vis_offset,
      model,
    );
  }

  /**
   * Finds an existing `model_t` slot by exact name in O(1) or allocates a slot
   * (`Mod_FindName`), preserving QuakeSpasm/Ironwail empty-name slot reuse and
   * `MAX_MOD_KNOWN` overflow checks while resyncing if `state.mod_numknown` or
   * slot names were mutated externally.
   */
  findName(name: string): model_t {
    if (typeof name !== "string" || name.length === 0) {
      this.#sysError("Mod_ForName: NULL name");
    }

    if (this.state.mod_numknown !== this.#indexedCount) {
      this.#resyncIndex();
    }

    const cachedIndex = this.#nameIndex.get(name);
    if (cachedIndex !== undefined) {
      if (
        cachedIndex < this.state.mod_numknown &&
        cachedIndex < this.known.length
      ) {
        const entry = this.known[cachedIndex];
        if (entry !== undefined && entry.name === name) {
          return entry;
        }
      }
      // Slot was renamed, cleared, or out of range; drop stale key and rebuild.
      this.#nameIndex.delete(name);
      this.#resyncIndex();
      const resyncedIndex = this.#nameIndex.get(name);
      if (resyncedIndex !== undefined) {
        return this.known[resyncedIndex];
      }
    }

    // Miss path: scan active slots to catch any externally renamed slot and
    // locate the first empty-name slot (`avail`) for C slot-reuse parity.
    const numKnown = this.state.mod_numknown;
    const scanLimit = Math.min(numKnown, this.known.length);
    let availIndex = -1;
    for (let i = 0; i < scanLimit; i++) {
      const entry = this.known[i];
      if (entry === undefined) continue;
      if (entry.name === name) {
        this.#resyncIndex();
        return entry;
      }
      if (entry.name.length === 0 && availIndex === -1) {
        availIndex = i;
      }
    }

    let slotIndex: number;
    if (availIndex !== -1) {
      slotIndex = availIndex;
    } else {
      if (numKnown >= MAX_MOD_KNOWN) {
        this.#sysError("mod_numknown == MAX_MOD_KNOWN");
      }
      slotIndex = numKnown;
      while (this.known.length <= slotIndex) {
        this.known.push(new model_t());
      }
      this.state.mod_numknown = numKnown + 1;
      this.#indexedCount = this.state.mod_numknown;
    }

    const mod = this.known[slotIndex];
    if (availIndex !== -1 || mod.name.length > 0 || mod.cache.data !== null) {
      resetModelSlot(mod);
    }
    mod.name = name;
    mod.needload = true;
    if (
      availIndex !== -1 ||
      this.#nameIndex.size >= this.state.mod_numknown
    ) {
      this.#resyncIndex();
    } else {
      this.#nameIndex.set(name, slotIndex);
    }
    return mod;
  }

  /**
   * Walks the BSP tree of `model` from root node `0` to the leaf containing
   * point `p` (`Mod_PointInLeaf`). Performs zero per-call allocations.
   */
  pointInLeaf(p: ArrayLike<number>, model: model_t | null): mleaf_t {
    if (
      model === null ||
      model === undefined ||
      model.nodes === null ||
      model.nodes === undefined ||
      model.nodes.length === 0
    ) {
      return this.#sysError("Mod_PointInLeaf: bad model");
    }

    let node: mnode_t | mleaf_t = model.nodes[0];

    while (true) {
      if (isLeafNode(node)) {
        return node;
      }

      const plane: mplane_t | null = node.plane;
      if (plane === null) {
        return this.#sysError("Mod_PointInLeaf: node without plane");
      }
      const n: Float32Array = plane.normal;
      const d: number = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - plane.dist;
      const next: mnode_t | mleaf_t | null = d > 0 ?
        node.children[0] :
        node.children[1];
      if (next === null) {
        return this.#sysError("Mod_PointInLeaf: null child");
      }
      node = next;
    }
  }

  /**
   * Marks non-alias models as needing reload and disposes their GPU textures
   * (`Mod_ClearAll`). Alias models are retained across map transitions.
   */
  clearAll(freeTexture?: (texture: GpuTexture) => void): void {
    const disposedTextures = new Set<GpuTexture>();
    const limit = Math.min(this.state.mod_numknown, this.known.length);
    for (let i = 0; i < limit; i++) {
      const mod = this.known[i];
      if (mod.type === mod_alias) continue;

      for (const texture of mod._threeTextures) {
        if (this.state.uploader !== null) {
          this.state.uploader.unregisterTexture(texture);
        }
        if (disposedTextures.has(texture) === false) {
          disposedTextures.add(texture);
          if (freeTexture !== undefined) {
            freeTexture(texture);
          } else {
            texture.dispose();
          }
        }
      }
      mod._threeTextures.clear();

      if (
        mod.type === mod_brush &&
        mod.textures !== null &&
        mod.textures !== undefined
      ) {
        for (let j = 0; j < mod.textures.length; j++) {
          const modelTexture = mod.textures[j];
          if (
            modelTexture === null ||
            modelTexture === undefined ||
            modelTexture.gl_texture === null ||
            modelTexture.gl_texture === undefined
          ) {
            continue;
          }
          modelTexture.gl_texture._fullbright = null;
          modelTexture.gl_texture = null;
        }
      } else if (mod.type === mod_sprite) {
        mod.cache.data = null;
      }

      mod.needload = true;
    }

    this.state.solidskytexture = null;
    this.state.alphaskytexture = null;
    this.#resyncIndex();
  }

  /** Ensures a slot exists for `name` and touches its cached alias data if loaded (`Mod_TouchModel`). */
  touchModel(name: string): void {
    const mod = this.findName(name);

    if (mod.needload === false) {
      if (mod.type === mod_alias) {
        // Cache_Check equivalent - just check if data exists
        // (JS has GC, so we just check the reference)
      }
    }
  }

  /** Loads a model into the cache if needed, throwing on missing/truncated files when `crash` is `true` (`Mod_LoadModel`). */
  loadModel(
    mod: model_t,
    crash: true,
    loaders?: Partial<ModelLoaders>,
  ): model_t;
  /** Loads a model into the cache if needed, returning `null` when missing/truncated and `crash` is `false` (`Mod_LoadModel`). */
  loadModel(
    mod: model_t,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): model_t | null;
  loadModel(
    mod: model_t,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): model_t | null {
    if (mod.needload === false) {
      if (mod.type === mod_alias) {
        const d = mod.cache.data;
        if (d !== null && d !== undefined) {
          return mod;
        }
      } else {
        return mod; // not cached at all
      }
    }

    const loadFile = loaders !== undefined && loaders.loadFile !== undefined ?
      loaders.loadFile :
      this.#loaders.loadFile;
    if (loadFile === undefined) {
      this.#sysError("Mod_LoadModel: no file loader registered");
    }

    // load the file
    const buf = loadFile(mod.name);
    if (buf === null) {
      // Deliberate deviation (QuakeSpasm/Ironwail): Host_Error, not
      // Sys_Error, so a missing model (QuakeC precache_model, a bolt
      // model absent from the pak) drops to the console instead of
      // wiping the page or killing the room's game server.
      if (crash === true) {
        this.#hostError("Mod_LoadModel: " + mod.name + " not found");
      }
      return null;
    }

    if (buf.byteLength < 4) {
      if (crash === true) {
        this.#hostError(
          "Mod_LoadModel: " + mod.name + " is truncated (" + buf.byteLength +
            " bytes)",
        );
      }
      return null;
    }

    // allocate a new model
    this.state.loadmodel = mod;

    // fill it in; call the appropriate loader
    mod.needload = false;

    const view = new DataView(buf);
    const magic = view.getInt32(0, true);

    if (magic === IDPOLYHEADER) {
      const loadAlias =
        loaders !== undefined && loaders.loadAlias !== undefined ?
          loaders.loadAlias :
          this.#loaders.loadAlias;
      if (loadAlias === undefined) {
        this.#sysError("Mod_LoadModel: no alias loader registered");
      }
      loadAlias(mod, buf);
    } else if (magic === IDSPRITEHEADER) {
      const loadSprite =
        loaders !== undefined && loaders.loadSprite !== undefined ?
          loaders.loadSprite :
          this.#loaders.loadSprite;
      if (loadSprite === undefined) {
        this.#sysError("Mod_LoadModel: no sprite loader registered");
      }
      loadSprite(mod, buf);
    } else {
      const loadBrush =
        loaders !== undefined && loaders.loadBrush !== undefined ?
          loaders.loadBrush :
          this.#loaders.loadBrush;
      if (loadBrush === undefined) {
        this.#sysError("Mod_LoadModel: no brush loader registered");
      }
      loadBrush(mod, buf);
    }

    return mod;
  }

  /** Finds and loads a model by virtual path, throwing when `crash` is `true` (`Mod_ForName`). */
  forName(name: string, crash: true, loaders?: Partial<ModelLoaders>): model_t;
  /** Finds and loads a model by virtual path, returning `null` when absent and `crash` is `false` (`Mod_ForName`). */
  forName(
    name: string,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): model_t | null;
  forName(
    name: string,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): model_t | null {
    const mod = this.findName(name);
    return this.loadModel(mod, crash, loaders);
  }

  /** Returns cached alias/sprite payload for `mod`, loading it on demand if evicted (`Mod_Extradata`). */
  extraData(
    mod: model_t,
    loaders?: Partial<ModelLoaders>,
  ): NonNullable<ModelCacheData> {
    const cached = mod.cache.data;
    if (mod.needload !== true && cached !== null && cached !== undefined) {
      return cached;
    }

    this.loadModel(mod, true, loaders);

    const loaded = mod.cache.data;
    if (loaded === null || loaded === undefined) {
      this.#sysError("Mod_Extradata: caching failed");
    }
    return loaded;
  }

  /** Lists all active model slots and their cache status to the console sink (`Mod_Print`). */
  print(): void {
    this.#printf("Cached models:\n");
    const limit = Math.min(this.state.mod_numknown, this.known.length);
    for (let i = 0; i < limit; i++) {
      const mod = this.known[i];
      const status = mod.cache.data !== null && mod.cache.data !== undefined ?
        "[cached]" :
        "[empty]";
      this.#printf("  " + status + " : " + mod.name + "\n");
    }
  }

  #resyncIndex(): void {
    this.#nameIndex.clear();
    const limit = Math.min(this.state.mod_numknown, this.known.length);
    for (let i = 0; i < limit; i++) {
      const entry = this.known[i];
      if (
        entry !== undefined &&
        entry.name.length > 0 &&
        this.#nameIndex.has(entry.name) === false
      ) {
        this.#nameIndex.set(entry.name, i);
      }
    }
    this.#indexedCount = this.state.mod_numknown;
  }
}
