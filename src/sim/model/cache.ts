/**
 * Instantiable Quake model cache (`ModelCache`) owning the known-model table,
 * O(1) name index, grow-only PVS decompression buffers, BSP point-in-leaf
 * traversal, texture fallback initialization, and format-loader dispatch.
 *
 * Imports no ambient singletons so tests and multi-instance hosts can create
 * isolated caches without touching `defaultModelCache` or global `modelState`.
 *
 * Origin: WinQuake/gl_model.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c
 *
 * @module
 */

import { MIPLEVELS } from "./bspfile.ts";
import type {
  GpuTexture,
  ModelUploader,
} from "../../platform/ports/render_port.ts";
import {
  type AliasHdr,
  IDPOLYHEADER,
  IDSPRITEHEADER,
  isLeafNode,
  type MLeaf,
  type MNode,
  mod_alias,
  mod_brush,
  mod_ext_invalid,
  mod_sprite,
  Model,
  type ModelCacheData,
  type MPlane,
  type MSurface,
  Texture,
} from "./types.ts";
import { createModelState, type ModelState } from "./model_state.ts";

// Model formats Quakespasm-Spiked knows and this engine doesn't load, by
// their first four bytes (Quake/gl_model.c Mod_LoadModel)
const UNSUPPORTED_FORMATS = new Map<number, string>(
  ([
    ["MD16", "16-bit mdl"],
    ["IDP2", "md2"],
    ["IDP3", "md3"],
    ["MD5V", "md5mesh"],
    // loaded by iqm.ts once a loadIQM loader is registered (load.ts)
    ["INTE", "iqm"],
    ["RAPO", "Hexen II mission pack model"],
    ["DARK", "dpm"],
    ["ACTR", "psk"],
    ["IBSP", "Quake II or III bsp"],
  ] as const).map(([tag, name]) => [
    tag.charCodeAt(0) | tag.charCodeAt(1) << 8 | tag.charCodeAt(2) << 16 |
    tag.charCodeAt(3) << 24,
    name,
  ]),
);

/** The first four bytes of an Inter-Quake Model ("INTE") as an int32 */
const IQMHEADER = 0x45544e49;

// Deliberate deviation: 2048 (id: 512; Ironwail's is 4096). mg3/secret2 alone
// has 525 brush submodels. Only the first 512 are allocated up front; findName
// adds the rest on demand.

/** Maximum number of cached model slots allowed in a `ModelCache`. */
export const MAX_MOD_KNOWN: number = 2048;

/** Number of `Model` slots pre-allocated when a `ModelCache` is constructed. */
const INITIAL_MOD_KNOWN = 512;

/** File reader and format-specific decoders invoked by `ModelCache.loadModel`. */
export interface ModelLoaders {
  /** Reads a virtual file path into an `ArrayBuffer`, or `null` if absent. */
  loadFile: (name: string) => ArrayBuffer | null;
  /** Decodes a Quake `.mdl` alias model buffer into `mod`. */
  loadAlias: (mod: Model, buf: ArrayBuffer) => void;
  /** Decodes an Inter-Quake Model (`.iqm`) buffer into `mod`. */
  loadIQM: (mod: Model, buf: ArrayBuffer) => void;
  /** Decodes a Quake `.spr` sprite model buffer into `mod`. */
  loadSprite: (mod: Model, buf: ArrayBuffer) => void;
  /** Decodes a Quake `.bsp` brush model buffer into `mod`. */
  loadBrush: (mod: Model, buf: ArrayBuffer) => void;
}

/** Construction options for `ModelCache`. */
interface ModelCacheOptions {
  /** Backing model-loading state (defaults to a fresh `createModelState()`). */
  state?: ModelState;
  /** Initial client-asset loading flag (defaults to `true`). */
  loadClientAssets?: boolean;
  /** File reader and format decoders used by `loadModel` / `forName` / `extraData`. */
  loaders?: Partial<ModelLoaders>;
  /** Console diagnostic sink for `decompressVis` warnings and `print` (defaults to no-op). */
  printf?: (msg: string) => void;
  /** Fatal error callback matching `sysError` (defaults to throwing `Error`). */
  sysError?: (msg: string) => never;
  /** Recoverable error callback matching `comHostError` (defaults to throwing `Error`). */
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

/**
 * Instantiable Quake model cache owning the `known` model table, O(1) name
 * lookup index, grow-only PVS decompression buffers, client-asset flag, and
 * model lifecycle operations (`modInit`, `modFindName`, `modLoadModel`,
 * `modForName`, `modExtradata`, `modPointInLeaf`, `modClearAll`,
 * `modTouchModel`, `modPrint`, `rInitTextures`).
 */
export class ModelCache {
  /** Shared model-loading state backing this cache (`loadmodel`, `modNumKnown`, `uploader`, etc.). */
  readonly state: ModelState;
  /** Pre-allocated `Model` slot table (`INITIAL_MOD_KNOWN` up front, growing up to `MAX_MOD_KNOWN`). */
  readonly known: Model[];

  #byName: Map<string, Model> = new Map<string, Model>();

  // Deliberate deviation (QuakeSpasm Mod_NoVisPVS / Mod_DecompressVis): the C
  // sizes both PVS rows at MAX_MAP_LEAFS/8. Here they grow to fit the loaded
  // model's leaf count in loadLeafs (allocVisBuffers), never per frame.
  #novis: Uint8Array = new Uint8Array(0);
  #decompressed: Uint8Array = new Uint8Array(0);

  #loadClientAssets: boolean;
  #initialized = false;

  #loaders: Partial<ModelLoaders>;
  #printf: (msg: string) => void;
  #sysError: (msg: string) => never;
  #hostError: (msg: string) => never;

  /** Creates a `ModelCache` with 512 pre-allocated `Model` slots and fresh or injected state. */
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

    this.known = new Array<Model>(INITIAL_MOD_KNOWN);
    for (let i = 0; i < INITIAL_MOD_KNOWN; i++) {
      this.known[i] = new Model();
    }
  }

  /** Whether client-only assets (external textures/skins, MD5 replacements, `.lit`) are loaded. */
  get loadClientAssets(): boolean {
    return this.#loadClientAssets;
  }

  /** Sets whether client-only assets are loaded (`modSetLoadClientAssets`). */
  setLoadClientAssets(load: boolean): void {
    this.#loadClientAssets = load;
  }

  /** Whether `init()` has been called on this model cache. */
  get initialized(): boolean {
    return this.#initialized;
  }

  /** The callbacks `setLoaders` merged, for tools/wiring_snapshot.ts. */
  get loaders(): Readonly<Partial<ModelLoaders>> {
    return this.#loaders;
  }

  /** Merges file-reading and format-decoding callbacks used by `loadModel`. */
  setLoaders(loaders: Partial<ModelLoaders>): void {
    if (loaders.loadFile !== undefined) {
      this.#loaders.loadFile = loaders.loadFile;
    }
    if (loaders.loadAlias !== undefined) {
      this.#loaders.loadAlias = loaders.loadAlias;
    }
    if (loaders.loadIQM !== undefined) {
      this.#loaders.loadIQM = loaders.loadIQM;
    }
    if (loaders.loadSprite !== undefined) {
      this.#loaders.loadSprite = loaders.loadSprite;
    }
    if (loaders.loadBrush !== undefined) {
      this.#loaders.loadBrush = loaders.loadBrush;
    }
  }

  /**
   * Registers the renderer's GPU upload and mesh-building port (`modRegisterUploader`).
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
      this.state.rNotextureMip !== null &&
      this.state.rNotextureMip.glTexture === null
    ) {
      uploader.createFallbackTexture(this.state.rNotextureMip);
    }
  }

  /** Marks the cache initialized, initializes uploader cvars if bound, and fills `#novis` (`modInit`). */
  init(): void {
    this.#initialized = true;
    if (this.state.uploader !== null) {
      this.state.uploader.initCvars();
    }
    this.initNoVis();
  }

  /**
   * Creates or returns the 16x16 checkerboard fallback `Texture` (`rInitTextures`),
   * attaching its GPU texture via the registered uploader when present.
   */
  initFallbackTexture(): Texture {
    if (this.state.rNotextureMip !== null) {
      if (
        this.state.rNotextureMip.glTexture === null &&
        this.state.uploader !== null
      ) {
        this.state.uploader.createFallbackTexture(this.state.rNotextureMip);
      }
      return this.state.rNotextureMip;
    }

    const fallback = new Texture();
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

    fallback.glTexture = null;
    if (this.state.uploader !== null) {
      this.state.uploader.createFallbackTexture(fallback);
    }

    this.state.rNotextureMip = fallback;
    return this.state.rNotextureMip;
  }

  /** Whether a renderer `ModelUploader` is bound to this cache (`modHasUploader`). */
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

  /** Delegates to the bound uploader's `loadSpriteRGBA`, or returns `null` in CPU-only mode. */
  loadSpriteRGBA(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
  ): GpuTexture | null {
    if (this.state.uploader === null) return null;
    return this.state.uploader.loadSpriteRGBA(name, width, height, data);
  }

  /** Delegates to the bound uploader's `checkAnisotropy` (`glCheckAnisotropy`). */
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

  /** Delegates to the bound uploader's `subdivideSurface` (`modSubdivideSurfaceHook`). */
  subdivideSurface(s: MSurface): void {
    if (this.state.uploader === null) return;
    this.state.uploader.subdivideSurface(s);
  }

  /** Delegates to the bound uploader's `polyForUnlitSurface` (`modPolyForUnlitSurfaceHook`). */
  polyForUnlitSurface(s: MSurface): void {
    if (this.state.uploader === null) return;
    this.state.uploader.polyForUnlitSurface(s);
  }

  /** Delegates to the bound uploader's `makeAliasModelDisplayLists`. */
  makeAliasModelDisplayLists(mod: Model, hdr: AliasHdr): void {
    if (this.state.uploader === null) return;
    this.state.uploader.makeAliasModelDisplayLists(mod, hdr);
  }

  /** Delegates to the bound uploader's `loadSkelModel`. */
  loadSkelModel(mod: Model, hdr: AliasHdr): void {
    if (this.state.uploader === null) return;
    this.state.uploader.loadSkelModel(mod, hdr);
  }

  /** Delegates to the bound uploader's `loadMD5MeshModel`, or returns `null` when unbound. */
  loadMD5MeshModel(
    mod: Model,
    meshText: string,
    animText: string | null,
  ): AliasHdr | null {
    if (this.state.uploader === null) return null;
    return this.state.uploader.loadMD5MeshModel(mod, meshText, animText);
  }

  /** Delegates to the bound uploader's `initSky` (`modInitSkyHook`). */
  initSky(tx: Texture): void {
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

  /** Returns the bound uploader's `r_noshadow_list` string, or `""` in CPU-only mode. */
  getNoShadowList(): string {
    return this.state.uploader !== null ?
      this.state.uploader.noshadowList() :
      "";
  }

  /** Fills the all-visible PVS fallback buffer with `0xff` (`modInit`'s memset of `mod_novis`). */
  initNoVis(): void {
    this.#novis.fill(0xff);
  }

  /**
   * Grows the reusable `#novis` and `#decompressed` PVS row buffers to hold at
   * least `numleafs` visibility bits (`modAllocVisBuffers`). Buffers only grow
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
   * buffer (`modDecompressVis`). Performs zero allocations once sized.
   */
  decompressVis(
    inVis: Uint8Array | null,
    inOffset: number,
    model: Model,
    numleafs: number = model.numleafs,
  ): Uint8Array {
    const row = (numleafs + 7) >> 3;
    let outIdx = 0;

    if (row > this.#decompressed.length) {
      this.allocVisBuffers(numleafs); // model built without loadLeafs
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
   * Returns the decompressed PVS row for `leaf` in `model` (`modLeafPVS`),
   * returning `#novis` for solid leaf 0. Performs zero allocations once sized.
   */
  leafPVS(leaf: MLeaf, model: Model): Uint8Array {
    if (
      model.leafs !== null &&
      model.leafs.length > 0 &&
      leaf === model.leafs[0]
    ) {
      if (((model.numleafs + 7) >> 3) > this.#novis.length) {
        this.allocVisBuffers(model.numleafs); // model built without loadLeafs
      }
      return this.#novis;
    }
    return this.decompressVis(
      leaf.compressedVis,
      leaf.compressedVisOffset,
      model,
    );
  }

  /**
   * Finds the `Model` slot with this exact name, or takes the next free one
   * (`modFindName`). Only this function names slots or raises `modNumKnown`,
   * so `#byName` always matches `known`.
   */
  findName(name: string): Model {
    if (typeof name !== "string" || name.length === 0) {
      this.#sysError("Mod_ForName: NULL name");
    }

    const found = this.#byName.get(name);
    if (found !== undefined) return found;

    const slot = this.state.modNumKnown;
    if (slot === MAX_MOD_KNOWN) {
      this.#sysError("mod_numknown == MAX_MOD_KNOWN");
    }
    if (slot === this.known.length) {
      this.known.push(new Model());
    }

    const mod = this.known[slot];
    mod.name = name;
    mod.needload = true;
    this.state.modNumKnown = slot + 1;
    this.#byName.set(name, mod);
    return mod;
  }

  /**
   * Walks the BSP tree of `model` from root node `0` to the leaf containing
   * point `p` (`modPointInLeaf`). Performs zero per-call allocations.
   */
  pointInLeaf(p: ArrayLike<number>, model: Model | null): MLeaf {
    if (
      model === null ||
      model === undefined ||
      model.nodes === null ||
      model.nodes === undefined ||
      model.nodes.length === 0
    ) {
      return this.#sysError("Mod_PointInLeaf: bad model");
    }

    let node: MNode | MLeaf = model.nodes[0];

    while (true) {
      if (isLeafNode(node)) {
        return node;
      }

      const plane: MPlane | null = node.plane;
      if (plane === null) {
        return this.#sysError("Mod_PointInLeaf: node without plane");
      }
      const n: Float32Array = plane.normal;
      const d: number = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - plane.dist;
      const next: MNode | MLeaf | null = d > 0 ?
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
   * (`modClearAll`). Alias models are retained across map transitions.
   */
  clearAll(freeTexture?: (texture: GpuTexture) => void): void {
    const disposedTextures = new Set<GpuTexture>();
    const limit = Math.min(this.state.modNumKnown, this.known.length);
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
            modelTexture.glTexture === null ||
            modelTexture.glTexture === undefined
          ) {
            continue;
          }
          modelTexture.glTexture._fullbright = null;
          modelTexture.glTexture = null;
        }
      } else if (mod.type === mod_sprite) {
        mod.cache.data = null;
      }

      mod.needload = true;
    }

    this.state.solidskytexture = null;
    this.state.alphaskytexture = null;
  }

  /** Ensures a slot exists for `name` and touches its cached alias data if loaded (`modTouchModel`). */
  touchModel(name: string): void {
    const mod = this.findName(name);

    if (mod.needload === false) {
      if (mod.type === mod_alias) {
        // Cache_Check equivalent - just check if data exists
        // (JS has GC, so we just check the reference)
      }
    }
  }

  /** Loads a model into the cache if needed, throwing on missing/truncated files when `crash` is `true` (`modLoadModel`). */
  loadModel(
    mod: Model,
    crash: true,
    loaders?: Partial<ModelLoaders>,
  ): Model;
  /** Loads a model into the cache if needed, returning `null` when missing/truncated and `crash` is `false` (`modLoadModel`). */
  loadModel(
    mod: Model,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): Model | null;
  loadModel(
    mod: Model,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): Model | null {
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
      // sysError, so a missing model (QuakeC precache_model, a bolt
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

    const view = new DataView(buf);
    const magic = view.getInt32(0, true);

    // Quakespasm-Spiked: fatal only where the caller needs the model (a
    // server's world); a mod's precache of one warns and goes on
    const iqm = magic === IQMHEADER &&
      (loaders?.loadIQM ?? this.#loaders.loadIQM) !== undefined;
    const unsupported = iqm ? undefined : UNSUPPORTED_FORMATS.get(magic);
    if (unsupported !== undefined) {
      if (crash === true) {
        this.#hostError(
          "Mod_LoadModel: " + mod.name + " is an unsupported " + unsupported,
        );
      }
      this.#printf(
        "Warning: " + mod.name + " is an unsupported " + unsupported + "\n",
      );
      mod.type = mod_ext_invalid;
      mod.needload = false;
      return mod;
    }

    // allocate a new model
    this.state.loadmodel = mod;

    // fill it in; call the appropriate loader
    mod.needload = false;

    // Not in C, which keeps a half-built model marked as loaded: a Host_Error
    // for a damaged file returns to the console, so the next use tries again
    let loaded = false;
    try {
      if (magic === IDPOLYHEADER) {
        const loadAlias =
          loaders !== undefined && loaders.loadAlias !== undefined ?
            loaders.loadAlias :
            this.#loaders.loadAlias;
        if (loadAlias === undefined) {
          this.#sysError("Mod_LoadModel: no alias loader registered");
        }
        loadAlias(mod, buf);
      } else if (magic === IQMHEADER) {
        // checked above to have a loader
        (loaders?.loadIQM ?? this.#loaders.loadIQM)!(mod, buf);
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
      loaded = true;
    } finally {
      if (loaded === false) mod.needload = true;
    }

    return mod;
  }

  /** Finds and loads a model by virtual path, throwing when `crash` is `true` (`modForName`). */
  forName(name: string, crash: true, loaders?: Partial<ModelLoaders>): Model;
  /** Finds and loads a model by virtual path, returning `null` when absent and `crash` is `false` (`modForName`). */
  forName(
    name: string,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): Model | null;
  forName(
    name: string,
    crash: boolean,
    loaders?: Partial<ModelLoaders>,
  ): Model | null {
    const mod = this.findName(name);
    return this.loadModel(mod, crash, loaders);
  }

  /** Returns cached alias/sprite payload for `mod`, loading it on demand if evicted (`modExtradata`). */
  extraData(
    mod: Model,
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

  /** Lists all active model slots and their cache status to the console sink (`modPrint`). */
  print(): void {
    this.#printf("Cached models:\n");
    const limit = Math.min(this.state.modNumKnown, this.known.length);
    for (let i = 0; i < limit; i++) {
      const mod = this.known[i];
      const status = mod.cache.data !== null && mod.cache.data !== undefined ?
        "[cached]" :
        "[empty]";
      this.#printf("  " + status + " : " + mod.name + "\n");
    }
  }
}
