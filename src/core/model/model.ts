// Origin: WinQuake/gl_model.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_texmgr.c; Ironwail Quake/gl_texmgr.c
// The model cache: Mod_Init, Mod_ClearAll, Mod_LoadModel, Mod_ForName,
// Mod_Print; Mod_FindName, the PVS helpers and what the loaders share are in
// mod_shared.ts, which this module re-exports.
// models.c -- model loading and caching
// models are the only shared resource between a client and server running
// on the same machine.
// Where gl_model.c's sections are:
//   mod_types.ts       constants and structs (gl_model.h, modelgen.h,
//                      spritegn.h); it imports nothing from the loaders or
//                      this module, and this module and mod_alias.ts build its
//                      structs at module load
//   model.ts           the model cache: Mod_Init, Mod_ForName, PVS helpers
//   mod_shared.ts      what the loaders and the cache share (Mod_FindName,
//                      Mod_LeafPVS, GL_LoadTexture and the uploader hooks)
//   mod_brush.ts       BRUSHMODEL LOADING (Mod_LoadBrushModel)
//   mod_alias.ts       ALIAS MODELS (Mod_LoadAliasModel, MD5 replacements)
//   mod_sprite.ts      SPRITE MODELS (Mod_LoadSpriteModel)
//   gl_model_upload.ts Three.js textures, sky layers and the gl_warp,
//                      gl_mesh and gl_md5 calls the loaders make

import { URL_SAFE } from "../../platform/trust.ts";
import {
  IDPOLYHEADER,
  IDSPRITEHEADER,
  mod_alias,
  mod_brush,
  mod_sprite,
  r_lavaalpha,
  r_slimealpha,
  r_telealpha,
  texture_t,
} from "./mod_types.ts";
import { MIPLEVELS } from "../bspfile.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { COM_HostError, Con_Printf } from "../common.ts";
import { COM_LoadFile } from "../pak.ts";
import { Cvar_RegisterVariable } from "../console/cvar.ts";
import {
  external_ents,
  external_vis,
  Mod_LoadBrushModel,
} from "./mod_brush.ts";
import { Mod_LoadAliasModel, r_enhancedmodels } from "./mod_alias.ts";
import { Mod_LoadSpriteModel } from "./mod_sprite.ts";
import { model_state } from "./model_state.ts";
import type { mleaf_t, mnode_t, model_t } from "./mod_types.ts";
import type { ModelUploader } from "../render_port.ts";
import {
  GL_CheckAnisotropy,
  GL_LoadTexture,
  Mod_AllocVisBuffers,
  Mod_DecompressVis,
  Mod_FindName,
  Mod_GetFullbright,
  Mod_GetNoLerpList,
  Mod_GetNoVis,
  Mod_HasUploader,
  Mod_InitNoVis,
  Mod_InitSkyHook,
  mod_known,
  Mod_LeafPVS,
  Mod_LoadClientAssets,
  Mod_LoadExternalSkinHook,
  Mod_LoadExternalTextureHook,
  Mod_LoadMD5MeshModelHook,
  Mod_MakeAliasModelDisplayListsHook,
  Mod_SetLoadClientAssets,
  Mod_SubdivideSurfaceHook,
  readString,
} from "./mod_shared.ts";

export {
  GL_CheckAnisotropy,
  GL_LoadTexture,
  Mod_AllocVisBuffers,
  Mod_DecompressVis,
  Mod_FindName,
  Mod_GetFullbright,
  Mod_GetNoLerpList,
  Mod_GetNoVis,
  Mod_HasUploader,
  Mod_InitSkyHook,
  Mod_LeafPVS,
  Mod_LoadClientAssets,
  Mod_LoadExternalSkinHook,
  Mod_LoadExternalTextureHook,
  Mod_LoadMD5MeshModelHook,
  Mod_MakeAliasModelDisplayListsHook,
  Mod_SetLoadClientAssets,
  Mod_SubdivideSurfaceHook,
  readString,
};

// The renderer's ModelUploader is model_state.uploader; the loaders call it
// through mod_shared.ts
let _modInitialized = false;

/**
 * Registers the renderer's GPU upload and mesh-building calls with the model
 * loader (Renderer.init). Passing null resets to pure CPU mode.
 */
export function Mod_RegisterUploader(uploader: ModelUploader | null): void {
  if (uploader === model_state.uploader) return;
  model_state.uploader = uploader;
  if (uploader === null) return;

  if (_modInitialized === true) {
    uploader.initCvars();
  }
  if (
    model_state.r_notexture_mip !== null &&
    model_state.r_notexture_mip.gl_texture === null
  ) {
    uploader.createFallbackTexture(model_state.r_notexture_mip);
  }
}

// The sky textures (set by R_InitSky during level load when a renderer is
// loaded), r_notexture_mip and loadmodel are the fields of model_state
// (model_state.ts).

// QuakeSpasm gl_texmgr.c anisotropic filtering cvar (live check runs via hook)
export const gl_texture_anisotropy = {
  name: "gl_texture_anisotropy",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};

/**
 * TexMgr_AlphaEdgeFix (Ironwail/QuakeSpasm gl_texmgr.c): "eliminate pink
 * edges". Pure RGBA pixel operation, shared by gl_model_upload.ts and tests.
 */
export function TexMgr_AlphaEdgeFix(
  data: Uint8Array,
  width: number,
  height: number,
): void {
  let n = 0;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let dest = 0;

  for (let i = 0; i < height; i++) {
    const lastrow = width * 4 * ((i === 0) ? height - 1 : i - 1);
    const thisrow = width * 4 * i;
    const nextrow = width * 4 * ((i === height - 1) ? 0 : i + 1);

    for (let j = 0; j < width; j++, dest += 4) {
      if (data[dest + 3] !== 0) continue; // not transparent

      const lastpix = 4 * ((j === 0) ? width - 1 : j - 1);
      const thispix = 4 * j;
      const nextpix = 4 * ((j === width - 1) ? 0 : j + 1);

      // the eight neighbours: three rows by three columns, less this texel
      for (let r = 0; r < 3; r++) {
        const row = r === 0 ? lastrow : (r === 1 ? thisrow : nextrow);
        for (let p = 0; p < 3; p++) {
          if (r === 1 && p === 1) continue;
          const b = row + (p === 0 ? lastpix : (p === 1 ? thispix : nextpix));
          if (data[b + 3] !== 0) {
            c0 += data[b];
            c1 += data[b + 1];
            c2 += data[b + 2];
            n++;
          }
        }
      }

      // average all non-transparent neighbors
      if (n !== 0) {
        data[dest] = (c0 / n) | 0;
        data[dest + 1] = (c1 / n) | 0;
        data[dest + 2] = (c2 / n) | 0;
        n =
          c0 =
          c1 =
          c2 =
            0;
      }
    }
  }
}

// R_InitTextures (CPU fallback descriptor; attaches GPU texture via hook)

export function R_InitTextures(): texture_t {
  if (model_state.r_notexture_mip !== null) {
    if (
      model_state.r_notexture_mip.gl_texture === null &&
      model_state.uploader !== null
    ) {
      model_state.uploader.createFallbackTexture(model_state.r_notexture_mip);
    }
    return model_state.r_notexture_mip;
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
  if (model_state.uploader !== null) {
    model_state.uploader.createFallbackTexture(fallback);
  }

  model_state.r_notexture_mip = fallback;
  return model_state.r_notexture_mip;
}

// Mod_Init

export function Mod_Init(): void {
  _modInitialized = true;
  if (model_state.uploader !== null) {
    model_state.uploader.initCvars();
  }
  Cvar_RegisterVariable(gl_texture_anisotropy);
  Cvar_RegisterVariable(r_lavaalpha);
  Cvar_RegisterVariable(r_slimealpha);
  Cvar_RegisterVariable(r_telealpha);
  Cvar_RegisterVariable(r_enhancedmodels);
  Cvar_RegisterVariable(external_vis);
  Cvar_RegisterVariable(external_ents);
  Mod_InitNoVis();
}

// Mod_Extradata
//
// Caches the data if needed

export function Mod_Extradata(
  mod: model_t,
): NonNullable<model_t["cache"]["data"]> {
  const r = mod.cache.data;
  if (r) {
    return r;
  }

  Mod_LoadModel(mod, true);

  if (!mod.cache.data) {
    Sys_Error("Mod_Extradata: caching failed");
  }
  return mod.cache.data;
}

// Mod_PointInLeaf

export function Mod_PointInLeaf(
  p: ArrayLike<number>,
  model: model_t | null,
): mleaf_t {
  if (!model || !model.nodes) {
    Sys_Error("Mod_PointInLeaf: bad model");
  }

  let node: mnode_t | mleaf_t = model.nodes[0];

  while (true) {
    if (node.contents < 0) {
      // This is actually a leaf
      // In C: return (mleaf_t *)node
      // In JS: nodes and leafs are separate arrays, so leafs
      // are pointed to via children as negative indices
      return node as mleaf_t;
    }

    const plane = (node as mnode_t).plane!;
    const n = plane.normal;
    const d = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - plane.dist;
    if (d > 0) {
      node = (node as mnode_t).children[0]!;
    } else {
      node = (node as mnode_t).children[1]!;
    }
  }
}

// Mod_ClearAll

export function Mod_ClearAll(): void {
  const disposedTextures = new Set();
  for (let i = 0; i < model_state.mod_numknown; i++) {
    const mod = mod_known[i];
    if (mod.type === mod_alias) continue;

    for (const texture of mod._threeTextures) {
      if (model_state.uploader !== null) {
        model_state.uploader.unregisterTexture(texture);
      }
      if (disposedTextures.has(texture) === false) {
        disposedTextures.add(texture);
        texture.dispose();
      }
    }
    mod._threeTextures.clear();

    if (mod.type === mod_brush && mod.textures != null) {
      for (let j = 0; j < mod.textures.length; j++) {
        const modelTexture = mod.textures[j];
        if (modelTexture == null || modelTexture.gl_texture == null) continue;
        modelTexture.gl_texture._fullbright = null;
        modelTexture.gl_texture = null;
      }
    } else if (mod.type === mod_sprite) {
      mod.cache.data = null;
    }

    mod.needload = true;
  }

  model_state.solidskytexture = null;
  model_state.alphaskytexture = null;
}

// Mod_TouchModel

export function Mod_TouchModel(name: string): void {
  const mod = Mod_FindName(name);

  if (!mod.needload) {
    if (mod.type === mod_alias) {
      // Cache_Check equivalent - just check if data exists
      // (JS has GC, so we just check the reference)
    }
  }
}

// Mod_LoadModel
//
// Loads a model into the cache

export function Mod_LoadModel(mod: model_t, crash: true): model_t;
export function Mod_LoadModel(mod: model_t, crash: boolean): model_t | null;
export function Mod_LoadModel(mod: model_t, crash: boolean): model_t | null {
  if (!mod.needload) {
    if (mod.type === mod_alias) {
      const d = mod.cache.data;
      if (d) {
        return mod;
      }
    } else {
      return mod; // not cached at all
    }
  }

  // load the file
  const buf = COM_LoadFile(mod.name);
  if (!buf) {
    // Deliberate deviation (QuakeSpasm/Ironwail): Host_Error, not
    // Sys_Error, so a missing model (QuakeC precache_model, a bolt
    // model absent from the pak) drops to the console instead of
    // wiping the page or killing the room's game server.
    if (crash) {
      COM_HostError("Mod_LoadModel: " + mod.name + " not found");
    }
    return null;
  }

  // allocate a new model

  model_state.loadmodel = mod;

  // fill it in

  // call the appropriate loader
  mod.needload = false;

  const view = new DataView(buf);
  const magic = view.getInt32(0, true);

  if (magic === IDPOLYHEADER) {
    Mod_LoadAliasModel(mod, buf);
  } else if (magic === IDSPRITEHEADER) {
    Mod_LoadSpriteModel(mod, buf);
  } else {
    Mod_LoadBrushModel(mod, buf);
  }

  return mod;
}

// Mod_ForName
//
// Loads in a model for the given name

export function Mod_ForName(name: string, crash: true): model_t;
export function Mod_ForName(name: string, crash: boolean): model_t | null;
export function Mod_ForName(name: string, crash: boolean): model_t | null {
  const mod = Mod_FindName(name);

  return Mod_LoadModel(mod, crash);
}

// Mod_Print

export function Mod_Print(): void {
  Con_Printf("Cached models:\n");
  for (let i = 0; i < model_state.mod_numknown; i++) {
    const mod = mod_known[i];
    Con_Printf(
      "  " + (mod.cache.data ? "[cached]" : "[empty]") + " : " + mod.name +
        "\n",
    );
  }
}
