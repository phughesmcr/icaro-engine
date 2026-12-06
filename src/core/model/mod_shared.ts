// Origin: WinQuake/gl_model.c; QuakeSpasm Quake/gl_model.c; Ironwail Quake/gl_model.c
// what the model cache (model.ts) and the
// per-format loaders (mod_brush.ts, mod_alias.ts, mod_sprite.ts) share: the
// known-model table (Mod_FindName), the PVS rows (Mod_AllocVisBuffers,
// Mod_DecompressVis, Mod_LeafPVS), the calls into the renderer's
// ModelUploader, the client-asset flag and readString. Split out of model.ts,
// which re-exports them, so the loaders need not import model.ts (it imports
// them, to call the loader for each format).

import { model_t } from "./mod_types.ts";
import type {
  aliashdr_t,
  mleaf_t,
  msurface_t,
  texture_t,
} from "./mod_types.ts";
import type { GpuTexture } from "../render_port.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { Con_Printf } from "../common.ts";
import { model_state } from "./model_state.ts";

// Whether to load client-only assets: external skins and textures, MD5
// replacements, .lit files. The dedicated and headless hosts set it false
// before Host_Init (was isDedicated, cls.state === ca_dedicated).
let _loadClientAssets = true;

export function Mod_SetLoadClientAssets(load: boolean): void {
  _loadClientAssets = load;
}

export function Mod_LoadClientAssets(): boolean {
  return _loadClientAssets;
}

/** Whether a renderer will draw what loads: build draw data (was !isDedicated). */
export function Mod_HasUploader(): boolean {
  return model_state.uploader !== null;
}

/** Delegates to the registered renderer's GL_LoadTexture, or null on CPU-only. */
export function GL_LoadTexture(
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
  if (model_state.uploader === null) return null;
  return model_state.uploader.loadTexture(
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

/** Delegates to the registered renderer's GL_CheckAnisotropy. */
export function GL_CheckAnisotropy(maxAnisotropy: number): void {
  if (model_state.uploader === null) return;
  model_state.uploader.checkAnisotropy(maxAnisotropy);
}

export function Mod_LoadExternalTextureHook(
  texture: GpuTexture | null,
  base: string,
  glow: string | null,
  mask: boolean,
): void {
  if (model_state.uploader === null || texture === null) return;
  model_state.uploader.loadExternalTexture(texture, base, glow, mask);
}

export function Mod_LoadExternalSkinHook(
  texture: GpuTexture | null,
  name: string,
): void {
  if (model_state.uploader === null || texture === null) return;
  model_state.uploader.loadExternalSkin(texture, name);
}

export function Mod_SubdivideSurfaceHook(s: msurface_t): void {
  if (model_state.uploader === null) return;
  model_state.uploader.subdivideSurface(s);
}

export function Mod_MakeAliasModelDisplayListsHook(
  mod: model_t,
  hdr: aliashdr_t,
): void {
  if (model_state.uploader === null) return;
  model_state.uploader.makeAliasModelDisplayLists(mod, hdr);
}

export function Mod_LoadMD5MeshModelHook(
  mod: model_t,
  meshText: string,
  animText: string | null,
): aliashdr_t | null {
  if (model_state.uploader === null) return null;
  return model_state.uploader.loadMD5MeshModel(mod, meshText, animText);
}

export function Mod_InitSkyHook(tx: texture_t): void {
  if (model_state.uploader === null) return;
  model_state.uploader.initSky(tx);
}

export function Mod_GetNoVis(): number {
  return model_state.uploader !== null ? model_state.uploader.novis() : 0;
}

export function Mod_GetFullbright(): number {
  return model_state.uploader !== null ? model_state.uploader.fullbright() : 0;
}

export function Mod_GetNoLerpList(): string {
  return model_state.uploader !== null ? model_state.uploader.nolerpList() : "";
}

// Deliberate deviation (QuakeSpasm Mod_NoVisPVS / Mod_DecompressVis): the C
// sizes both PVS rows at MAX_MAP_LEAFS/8. Here they grow to fit the loaded
// model's leaf count in Mod_LoadLeafs (Mod_AllocVisBuffers), never per frame.
let mod_novis = new Uint8Array(0);

// Deliberate deviation: 2048 (id: 512; Ironwail's is 4096). mg3/secret2 alone has
// 525 brush submodels. Only the first 512 are allocated up front; Mod_FindName
// adds the rest on demand.
const MAX_MOD_KNOWN = 2048;
export const mod_known: model_t[] = [];
// mod_numknown is model_state's (model_state.ts)

// Initialize mod_known array
for (let i = 0; i < 512; i++) {
  mod_known[i] = new model_t();
}

// Decompressed visibility buffer (reused; sized by Mod_AllocVisBuffers)
let decompressed = new Uint8Array(0);

/** Mod_Init's memset of mod_novis */
export function Mod_InitNoVis(): void {
  mod_novis.fill(0xff);
}

// Mod_AllocVisBuffers
//
// Grows mod_novis and decompressed to hold one PVS row for numleafs leafs.
// The rows only grow, so a row handed out for an earlier model stays valid
// in length. Called at load time from Mod_LoadLeafs.

export function Mod_AllocVisBuffers(numleafs: number): void {
  const row = (numleafs + 7) >> 3;
  if (row > decompressed.length) {
    decompressed = new Uint8Array(row);
  }
  if (row > mod_novis.length) {
    mod_novis = new Uint8Array(row);
    mod_novis.fill(0xff);
  }
}

// Mod_DecompressVis
//
// numleafs sizes the row. It defaults to model.numleafs as in the C;
// Mod_CheckWaterVis passes the visleafs count (see there).

export function Mod_DecompressVis(
  _in: Uint8Array | null,
  inOffset: number,
  model: model_t,
  numleafs: number = model.numleafs,
): Uint8Array {
  const row = (numleafs + 7) >> 3;
  let outIdx = 0;

  if (row > decompressed.length) {
    Mod_AllocVisBuffers(numleafs); // model built without Mod_LoadLeafs
  }

  if (_in === null) {
    // no vis info, so make all visible
    for (let i = 0; i < row; i++) {
      decompressed[i] = 0xff;
    }
    return decompressed;
  }

  let pos = inOffset;
  const inend = _in.length;

  while (outIdx < row) {
    // Deliberate deviation: C reads on past the end of the vis lump. A
    // typed array returns undefined there and this loop never advanced,
    // so truncated vis data hung the client and server. Stop at the end
    // of the data and leave the rest of the row not visible.
    if (pos >= inend) {
      if (model.viswarn !== true) {
        model.viswarn = true;
        Con_Printf(
          'Mod_DecompressVis: input underrun on model "' + model.name + '"\n',
        );
      }

      decompressed.fill(0, outIdx, row);
      break;
    }

    if (_in[pos]) {
      decompressed[outIdx] = _in[pos];
      outIdx++;
      pos++;
      continue;
    }

    // a zero run past the end of the data counts as an empty run
    let c = pos + 1 < inend ? _in[pos + 1] : 0;
    pos += 2;

    // QuakeSpasm clamps a run past the end of the row so it can't write
    // past the buffer. Deliberate deviation: QuakeSpasm and Ironwail
    // clamp silently (their overrun warning can't be reached after the
    // clamp); the port warns once, as the vis data is bad.
    if (c > row - outIdx) {
      if (model.viswarn !== true) {
        model.viswarn = true;
        Con_Printf(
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

// Mod_LeafPVS

export function Mod_LeafPVS(leaf: mleaf_t, model: model_t): Uint8Array {
  if (leaf === model.leafs![0]) {
    if (((model.numleafs + 7) >> 3) > mod_novis.length) {
      Mod_AllocVisBuffers(model.numleafs); // model built without Mod_LoadLeafs
    }
    return mod_novis;
  }
  return Mod_DecompressVis(
    leaf.compressed_vis,
    leaf.compressed_vis_offset,
    model,
  );
}

// Mod_FindName

export function Mod_FindName(name: string): model_t {
  if (!name || name.length === 0) {
    Sys_Error("Mod_ForName: NULL name");
  }

  // search the currently loaded models
  let i;
  for (i = 0; i < model_state.mod_numknown; i++) {
    if (mod_known[i].name === name) {
      break;
    }
  }

  if (i === model_state.mod_numknown) {
    if (model_state.mod_numknown === MAX_MOD_KNOWN) {
      Sys_Error("mod_numknown == MAX_MOD_KNOWN");
    }
    if (i === mod_known.length) {
      mod_known.push(new model_t());
    }
    mod_known[i].name = name;
    mod_known[i].needload = true;
    model_state.mod_numknown++;
  }

  return mod_known[i];
}

// Helper: read a null-terminated string from Uint8Array

export function readString(
  bytes: ArrayLike<number>,
  offset: number,
  maxLen: number,
): string {
  let s = "";
  for (let i = 0; i < maxLen; i++) {
    const c = bytes[offset + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }

  return s;
}
