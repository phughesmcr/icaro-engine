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
import { MAX_MODELS } from "../limits.ts";
import type { ModelUploader } from "../../platform/ports/view_port.ts";
import { type AliasHdr, IDPOLYHEADER } from "./types_alias.ts";
import { IDSPRITEHEADER } from "./types_sprite.ts";
import {
  mod_alias,
  mod_brush,
  mod_ext_invalid,
  mod_sprite,
  Model,
  type ModelCacheData,
} from "./types.ts";
import { Texture } from "./types_brush.ts";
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

// Deliberate deviation: 8192 as in Quakespasm-Spiked, "for big maps with many
// many inline models" (QuakeSpasm and Ironwail: 4096; id: 512). A map's
// precache list holds up to MAX_MODELS (4096) models, and the other half of
// the table is for the models of the last map, whose names stay. mg3/secret2
// alone has 525 brush submodels. Only the first 512 slots are allocated up
// front; findName adds the rest on demand, so a bigger table costs nothing
// until a map needs it. The ceiling also bounds the loops over the table
// (clearAll, the texture free), which run to modNumKnown.

/** Maximum number of cached model slots allowed in a `ModelCache`. */
export const MAX_MOD_KNOWN: number = 8192;

/**
 * Most submodels ("*N") one .bsp may have: what the server's precache list
 * (MAX_MODELS, with slot 0 empty) can name, so a map that fits there loads.
 * Each takes a slot in the table, and names repeat from map to map. The
 * largest map I know has 1096.
 * Deliberate deviation: the reference engines stop with Sys_Error at the end
 * of their 4096-slot table, so a map with more submodels than slots left is
 * refused here with a Host_Error before any slot is taken; none that
 * QuakeSpasm or Ironwail can load is refused (the server refuses more than
 * MAX_MODELS - 1 anyway: SV_SpawnServer).
 */
export const MAX_SUBMODELS: number = MAX_MODELS - 1;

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
  /** Decodes a Quake `.bsp` brush model buffer into `mod`, which keeps no view of it: the cache frees it. */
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
 * `modPrint`, `rInitTextures`).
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
      this.state.rNotextureMip.glTexture < 0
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
        this.state.rNotextureMip.glTexture < 0 &&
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

    fallback.glTexture = -1;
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

  /** Delegates to the bound uploader's `loadTexture`: a texture handle, or -1 in CPU-only mode. */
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
  ): number {
    if (this.state.uploader === null) return -1;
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

  /** Delegates to the bound uploader's `loadSpriteRGBA`: a texture handle, or -1 in CPU-only mode. */
  loadSpriteRGBA(
    name: string,
    width: number,
    height: number,
    data: Uint8Array,
  ): number {
    if (this.state.uploader === null) return -1;
    return this.state.uploader.loadSpriteRGBA(name, width, height, data);
  }

  /** Delegates to the bound uploader's `loadExternalTexture` when there is an uploader and a texture handle. */
  loadExternalTexture(
    texture: number,
    base: string,
    glow: string | null,
    mask: boolean,
  ): void {
    if (this.state.uploader === null || texture < 0) return;
    this.state.uploader.loadExternalTexture(texture, base, glow, mask);
  }

  /** Delegates to the bound uploader's `loadExternalSkin` when there is an uploader and a texture handle. */
  loadExternalSkin(texture: number, name: string): void {
    if (this.state.uploader === null || texture < 0) return;
    this.state.uploader.loadExternalSkin(texture, name);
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
   * Returns the decompressed PVS row for leaf number `leaf` in `model`
   * (`modLeafPVS`), returning `#novis` for solid leaf 0. Performs zero
   * allocations once sized.
   */
  leafPVS(leaf: number, model: Model): Uint8Array {
    if (leaf === 0) {
      if (((model.numleafs + 7) >> 3) > this.#novis.length) {
        this.allocVisBuffers(model.numleafs); // model built without loadLeafs
      }
      return this.#novis;
    }
    const visofs = model.leafs!.visofs[leaf]; // the caller has a leaf of it
    return this.decompressVis(
      visofs < 0 ? null : model.visdata,
      visofs,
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
   * Walks the BSP tree of `model` from its root to the leaf containing point
   * `p` (`modPointInLeaf`), and returns the leaf's number. Performs zero
   * per-call allocations.
   */
  pointInLeaf(p: ArrayLike<number>, model: Model | null): number {
    const nodes = model === null ? null : model.nodes;
    if (nodes === null || nodes.length === 0) {
      return this.#sysError("Mod_PointInLeaf: bad model");
    }

    const { normal, dist, children } = nodes;
    let node = 0;
    while (node >= 0) {
      const n = node * 3;
      const d = p[0] * normal[n] + p[1] * normal[n + 1] +
        p[2] * normal[n + 2] - dist[node];
      node = children[node * 2 + (d > 0 ? 0 : 1)];
    }
    return ~node;
  }

  /**
   * Marks non-alias models as needing reload and frees their textures through
   * the uploader's `disposeTexture` (`modClearAll`), which ignores a handle
   * already freed. Alias models are retained across map transitions. With no
   * uploader there are no handles to free. A brush model's slot gets an empty
   * `Model` of the same name, so that the last map's data is collected (the C
   * frees it with the hunk) while whoever still holds the old one sees it whole.
   */
  clearAll(): void {
    const uploader = this.state.uploader;
    const limit = Math.min(this.state.modNumKnown, this.known.length);
    for (let i = 0; i < limit; i++) {
      const mod = this.known[i];
      if (mod.type === mod_alias) continue;

      if (uploader !== null) {
        for (const texture of mod._textures) uploader.disposeTexture(texture);
      }
      mod._textures.clear();

      if (
        mod.type === mod_brush &&
        mod.textures !== null &&
        mod.textures !== undefined
      ) {
        for (let j = 0; j < mod.textures.length; j++) {
          const modelTexture = mod.textures[j];
          if (modelTexture === null || modelTexture === undefined) continue;
          modelTexture.glTexture = -1;
        }
      } else if (mod.type === mod_sprite) {
        mod.cache.data = null;
      }

      const loaded = mod.needload === false;
      mod.needload = true;

      // mod_brush is also the type of a slot no model was loaded in
      if (loaded === true && mod.type === mod_brush) {
        const empty = new Model();
        empty.name = mod.name;
        empty.needload = true;
        this.known[i] = empty;
        this.#byName.set(empty.name, empty);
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

    // Deviation: the loaders raise Host_Error, not Sys_Error, for a fault in the
    // file, so a damaged model ends the game and not the engine.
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
        // the loader copies what it keeps; freed now, not at a later collection
        buf.transfer(0);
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
