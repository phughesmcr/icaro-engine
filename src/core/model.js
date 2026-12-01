// Ported from: WinQuake/gl_model.c (the model cache: Mod_Init, Mod_ClearAll,
// Mod_FindName, Mod_LoadModel, Mod_ForName, the PVS helpers, Mod_Print)
// models.c -- model loading and caching
// models are the only shared resource between a client and server running
// on the same machine.
// Split out of gl_model.js, which re-exports it. The loaders live in
// mod_brush.js, mod_alias.js and mod_sprite.js; texture and GPU work in
// gl_model_upload.js.

import { URL_SAFE } from "../platform/trust.ts";
import {
  IDPOLYHEADER,
  IDSPRITEHEADER,
  mod_alias,
  mod_brush,
  mod_sprite,
  model_t,
  r_lavaalpha,
  r_slimealpha,
  r_telealpha,
  texture_t,
} from "./mod_types.ts";
import { MIPLEVELS } from "./bspfile.ts";
import { Sys_Error } from "../platform/sys.ts";
import { COM_HostError, Con_Printf } from "./common.js";
import { COM_LoadFile } from "./pak.js";
import { Cvar_RegisterVariable } from "./cvar.js";
import { Mod_LoadBrushModel } from "./mod_brush.js";
import { Mod_LoadAliasModel, r_enhancedmodels } from "./mod_alias.js";
import { Mod_LoadSpriteModel } from "./mod_sprite.js";

// Renderer upload hooks registered by gl_model_upload.js when the WebGL
// renderer is loaded. Dedicated servers and headless runs without a renderer
// leave these null so model loading builds pure CPU data without pulling
// three or gl_* modules.
let _rendererHooks = {
  initCvars: null,
  unregisterTexture: null,
  createFallbackTexture: null,
  loadTexture: null,
  loadExternalTexture: null,
  loadExternalSkin: null,
  subdivideSurface: null,
  makeAliasModelDisplayLists: null,
  loadMD5MeshModel: null,
  initSky: null,
  checkAnisotropy: null,
  getNoVis: null,
  getFullbright: null,
  getNoLerpList: null,
};
let _rendererRegistered = false;
let _modInitialized = false;

/**
 * Registers the renderer's GPU upload and mesh-building hooks with the model
 * loader (called by gl_model_upload.js). Passing null resets to pure CPU mode.
 */
export function Mod_SetRendererHooks(hooks) {
  if (hooks === null) {
    _rendererHooks = {
      initCvars: null,
      unregisterTexture: null,
      createFallbackTexture: null,
      loadTexture: null,
      loadExternalTexture: null,
      loadExternalSkin: null,
      subdivideSurface: null,
      makeAliasModelDisplayLists: null,
      loadMD5MeshModel: null,
      initSky: null,
      checkAnisotropy: null,
      getNoVis: null,
      getFullbright: null,
      getNoLerpList: null,
    };
    _rendererRegistered = false;
    return;
  }

  _rendererHooks = { ..._rendererHooks, ...hooks };
  _rendererRegistered = true;

  if (_modInitialized === true && _rendererHooks.initCvars !== null) {
    _rendererHooks.initCvars();
  }
  if (
    r_notexture_mip !== null && r_notexture_mip.gl_texture === null &&
    _rendererHooks.createFallbackTexture !== null
  ) {
    _rendererHooks.createFallbackTexture(r_notexture_mip);
  }
}

export function Mod_HasRendererHooks() {
  return _rendererRegistered;
}

// Sky textures (set by R_InitSky during level load when a renderer is loaded)
export let solidskytexture = null;
export let alphaskytexture = null;

/** Sets both sky layers (Mod_ClearAll clears them for the next map). */
export function set_skytextures(solid, alpha) {
  solidskytexture = solid;
  alphaskytexture = alpha;
}

// GL texture placeholder (CPU mip pixels always built; gl_texture attached by
// the renderer hook when present)
export let r_notexture_mip = null;

// QuakeSpasm gl_texmgr.c anisotropic filtering cvar (live check runs via hook)
export const gl_texture_anisotropy = {
  name: "gl_texture_anisotropy",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};

/** Delegates to the registered renderer's GL_LoadTexture, or null on CPU-only. */
export function GL_LoadTexture(
  name,
  width,
  height,
  data,
  mipmap,
  alpha,
  splitFullbright,
  keepBase = false,
  fence = false,
) {
  if (_rendererHooks.loadTexture === null) return null;
  return _rendererHooks.loadTexture(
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
export function GL_CheckAnisotropy(maxAnisotropy) {
  if (_rendererHooks.checkAnisotropy === null) return;
  _rendererHooks.checkAnisotropy(maxAnisotropy);
}

export function Mod_LoadExternalTextureHook(texture, base, glow, mask) {
  if (_rendererHooks.loadExternalTexture === null || texture === null) return;
  _rendererHooks.loadExternalTexture(texture, base, glow, mask);
}

export function Mod_LoadExternalSkinHook(texture, name) {
  if (_rendererHooks.loadExternalSkin === null || texture === null) return;
  _rendererHooks.loadExternalSkin(texture, name);
}

export function Mod_SubdivideSurfaceHook(s) {
  if (_rendererHooks.subdivideSurface === null) return;
  _rendererHooks.subdivideSurface(s);
}

export function Mod_MakeAliasModelDisplayListsHook(mod, hdr) {
  if (_rendererHooks.makeAliasModelDisplayLists === null) return;
  _rendererHooks.makeAliasModelDisplayLists(mod, hdr);
}

export function Mod_LoadMD5MeshModelHook(mod, meshText, animText) {
  if (_rendererHooks.loadMD5MeshModel === null) return null;
  return _rendererHooks.loadMD5MeshModel(mod, meshText, animText);
}

export function Mod_InitSkyHook(tx) {
  if (_rendererHooks.initSky === null) return;
  _rendererHooks.initSky(tx);
}

export function Mod_GetNoVis() {
  return _rendererHooks.getNoVis !== null ? _rendererHooks.getNoVis() : 0;
}

export function Mod_GetFullbright() {
  return _rendererHooks.getFullbright !== null ?
    _rendererHooks.getFullbright() :
    0;
}

export function Mod_GetNoLerpList() {
  return _rendererHooks.getNoLerpList !== null ?
    _rendererHooks.getNoLerpList() :
    "";
}

/**
 * TexMgr_AlphaEdgeFix (Ironwail/QuakeSpasm gl_texmgr.c): "eliminate pink
 * edges". Pure RGBA pixel operation, shared by gl_model_upload.js and tests.
 */
export function TexMgr_AlphaEdgeFix(data, width, height) {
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

export function R_InitTextures() {
  if (r_notexture_mip !== null) {
    if (
      r_notexture_mip.gl_texture === null &&
      _rendererHooks.createFallbackTexture !== null
    ) {
      _rendererHooks.createFallbackTexture(r_notexture_mip);
    }
    return r_notexture_mip;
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
  if (_rendererHooks.createFallbackTexture !== null) {
    _rendererHooks.createFallbackTexture(fallback);
  }

  r_notexture_mip = fallback;
  return r_notexture_mip;
}

// Module-level state (mirrors C globals)

export let loadmodel = null;

/** Sets loadmodel; the loaders (mod_brush.js, mod_alias.js) switch it. */
export function set_loadmodel(m) {
  loadmodel = m;
}

// Deliberate deviation (QuakeSpasm Mod_NoVisPVS / Mod_DecompressVis): the C
// sizes both PVS rows at MAX_MAP_LEAFS/8. Here they grow to fit the loaded
// model's leaf count in Mod_LoadLeafs (Mod_AllocVisBuffers), never per frame.
let mod_novis = new Uint8Array(0);

// Deliberate deviation: 2048 (id: 512; Ironwail's is 4096). mg3/secret2 alone has
// 525 brush submodels. Only the first 512 are allocated up front; Mod_FindName
// adds the rest on demand.
const MAX_MOD_KNOWN = 2048;
const mod_known = [];
let mod_numknown = 0;

// Initialize mod_known array
for (let i = 0; i < 512; i++) {
  mod_known[i] = new model_t();
}

// Decompressed visibility buffer (reused; sized by Mod_AllocVisBuffers)
let decompressed = new Uint8Array(0);

// Mod_Init

export function Mod_Init() {
  _modInitialized = true;
  if (_rendererHooks.initCvars !== null) {
    _rendererHooks.initCvars();
  }
  Cvar_RegisterVariable(gl_texture_anisotropy);
  Cvar_RegisterVariable(r_lavaalpha);
  Cvar_RegisterVariable(r_slimealpha);
  Cvar_RegisterVariable(r_telealpha);
  Cvar_RegisterVariable(r_enhancedmodels);
  mod_novis.fill(0xff);
}

// Mod_AllocVisBuffers
//
// Grows mod_novis and decompressed to hold one PVS row for numleafs leafs.
// The rows only grow, so a row handed out for an earlier model stays valid
// in length. Called at load time from Mod_LoadLeafs.

export function Mod_AllocVisBuffers(numleafs) {
  const row = (numleafs + 7) >> 3;
  if (row > decompressed.length) {
    decompressed = new Uint8Array(row);
  }
  if (row > mod_novis.length) {
    mod_novis = new Uint8Array(row);
    mod_novis.fill(0xff);
  }
}

// Mod_Extradata
//
// Caches the data if needed

export function Mod_Extradata(mod) {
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

export function Mod_PointInLeaf(p, model) {
  if (!model || !model.nodes) {
    Sys_Error("Mod_PointInLeaf: bad model");
  }

  let node = model.nodes[0];

  while (true) {
    if (node.contents < 0) {
      // This is actually a leaf
      // In C: return (mleaf_t *)node
      // In JS: nodes and leafs are separate arrays, so leafs
      // are pointed to via children as negative indices
      return node;
    }

    const plane = node.plane;
    const n = plane.normal;
    const d = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - plane.dist;
    if (d > 0) {
      node = node.children[0];
    } else {
      node = node.children[1];
    }
  }
}

// Mod_DecompressVis
//
// numleafs sizes the row. It defaults to model.numleafs as in the C;
// Mod_CheckWaterVis passes the visleafs count (see there).

export function Mod_DecompressVis(
  _in,
  inOffset,
  model,
  numleafs = model.numleafs,
) {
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

export function Mod_LeafPVS(leaf, model) {
  if (leaf === model.leafs[0]) {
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

// Mod_ClearAll

export function Mod_ClearAll() {
  const disposedTextures = new Set();
  for (let i = 0; i < mod_numknown; i++) {
    const mod = mod_known[i];
    if (mod.type === mod_alias) continue;

    for (const texture of mod._threeTextures) {
      if (_rendererHooks.unregisterTexture !== null) {
        _rendererHooks.unregisterTexture(texture);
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

  set_skytextures(null, null);
}

// Mod_FindName

export function Mod_FindName(name) {
  if (!name || name.length === 0) {
    Sys_Error("Mod_ForName: NULL name");
  }

  // search the currently loaded models
  let i;
  for (i = 0; i < mod_numknown; i++) {
    if (mod_known[i].name === name) {
      break;
    }
  }

  if (i === mod_numknown) {
    if (mod_numknown === MAX_MOD_KNOWN) {
      Sys_Error("mod_numknown == MAX_MOD_KNOWN");
    }
    if (i === mod_known.length) {
      mod_known.push(new model_t());
    }
    mod_known[i].name = name;
    mod_known[i].needload = true;
    mod_numknown++;
  }

  return mod_known[i];
}

// Mod_TouchModel

export function Mod_TouchModel(name) {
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

export function Mod_LoadModel(mod, crash) {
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

  loadmodel = mod;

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

export function Mod_ForName(name, crash) {
  const mod = Mod_FindName(name);

  return Mod_LoadModel(mod, crash);
}

// Helper: read a null-terminated string from Uint8Array

export function readString(bytes, offset, maxLen) {
  let s = "";
  for (let i = 0; i < maxLen; i++) {
    const c = bytes[offset + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }

  return s;
}

// Mod_Print

export function Mod_Print() {
  Con_Printf("Cached models:\n");
  for (let i = 0; i < mod_numknown; i++) {
    const mod = mod_known[i];
    Con_Printf(
      "  " + (mod.cache.data ? "[cached]" : "[empty]") + " : " + mod.name +
        "\n",
    );
  }
}
