// Origin: WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_rmisc.c; FTEQW engine/gl/gl_alias.c
// R_TranslatePlayerSkin, and a CSQC program's coloured skins, in the core
// front-end (docs/design/stage-6-contracts.md, "Player and custom skins"):
// the skin's pixels are rebuilt in a player's colours here and written to a
// texture handle through SceneResources, which the instance fill puts in the
// alias row's `skin` column (instances.ts). The backend draws the handle's
// texture in place of the model's skin; a program's replacement image stays
// in the backend (render/csqc_skin.ts). Moved from render/player_skin.ts and
// render/csqc_skin.ts, which built three.js textures.
//
// A player's skins are kept per model header and skin, as many as
// MAX_SKINS_PER_PLAYER, not one handle per player: a player's .mdl, its MD5
// replacement and a corpse's head each need their own (deliberate deviation
// from the contract's "a handle per player"). New colours rebuild each one
// into the same handle, with replaceTexture, the next time it's drawn.
//
// The skin is made with createTexture, so it samples as the model's own skin
// does: gl_filter_max (gl_texturemode) both ways, and repeat, not the fixed
// linear filter and clamp of the three.js skin it replaces. Deliberate
// deviation from id, whose live R_TranslatePlayerSkin (the #else branch)
// uploads with a fixed GL_LINEAR; it follows QuakeSpasm, which loads the skin
// through TexMgr (TEXPREF_PAD | TEXPREF_OVERWRITE) so gl_texturemode applies,
// and a coloured player no longer blurs beside an uncoloured one under the
// default GL_NEAREST_MIPMAP_LINEAR. The backend re-filters only mipmapped
// textures, as id does, so a gl_texturemode change rebuilds these
// (playerSkinsRefilter).

import type {
  SceneResources,
  TextureDesc,
} from "../../platform/ports/scene_port.ts";
import type { Entity, EntityCustomSkin } from "../../sim/entity_types.ts";
import { MAX_SCOREBOARD } from "../../sim/limits.ts";
import { type AliasHdr, mod_alias } from "../../sim/model/types.ts";
import { modEnhancedAliasHeader } from "../../sim/model/alias.ts";
import { d8to24table } from "../../platform/vid_state.ts";
import {
  BOTTOM_RANGE,
  gl_nocolors,
  gl_playermip,
  TOP_RANGE,
} from "./refdef.ts";
import { gl_max_size } from "../shared/cvars.ts";

let _resources: SceneResources | null = null;

/**
 * The resources the skins are made with: the backend binds its own when its
 * scene is made (three_scene.ts). Unbound, every entity wears its model's
 * skin.
 */
export function playerSkinsBind(resources: SceneResources | null): void {
  _resources = resources;
}

// Counts the gl_texturemode changes: a skin made before the last one is
// rebuilt, with the new filter, when next drawn
let _filterGeneration = 0;

/** gl_texturemode changed: every coloured skin is rebuilt when next drawn. */
export function playerSkinsRefilter(): void {
  _filterGeneration++;
}

// ---------------------------------------------------------------------------
// The pixels

// Scratch for skinDesc (Golden Rule #4)
const _translate = new Uint8Array(256);
const _translate32 = new Uint32Array(256);

/**
 * Skin `skinnum` of `hdr` with the top and bottom colours of `colors` (the
 * top in the high nibble, the bottom in the low), as RGBA pixels, scaled down
 * by gl_max_size and gl_playermip. Null when the skin has no pixels. Sampled
 * as QuakeSpasm samples it, not with id's fixed GL_LINEAR (file header).
 * @see WinQuake/gl_rmisc.c R_TranslatePlayerSkin
 * @see QuakeSpasm Quake/gl_rmisc.c R_TranslatePlayerSkin
 */
export function skinDesc(
  hdr: AliasHdr,
  skinnum: number,
  colors: number,
): TextureDesc | null {
  const original = hdr.texels[skinnum];
  if (!(original instanceof Uint8Array)) {
    return null; // checked first: this runs every frame for such a skin
  }

  const top = colors & 0xf0;
  const bottom = (colors & 15) << 4;

  for (let i = 0; i < 256; i++) _translate[i] = i;
  for (let i = 0; i < 16; i++) {
    if (top < 128) { // the artists made some backwards ranges. sigh.
      _translate[TOP_RANGE + i] = top + i;
    } else {
      _translate[TOP_RANGE + i] = top + 15 - i;
    }

    if (bottom < 128) {
      _translate[BOTTOM_RANGE + i] = bottom + i;
    } else {
      _translate[BOTTOM_RANGE + i] = bottom + 15 - i;
    }
  }
  for (let i = 0; i < 256; i++) _translate32[i] = d8to24table[_translate[i]];

  const inwidth = hdr.skinwidth;
  const inheight = hdr.skinheight;

  // gl_rmisc.c clamps to gl_max_size (capped at 512x256) and then shifts by
  // gl_playermip. It starts from 512x256 and stretches smaller skins up; the
  // port starts from the skin size and only ever shrinks.
  let scaledWidth = Math.min(
    inwidth,
    gl_max_size.value > 0 && gl_max_size.value < 512 ? gl_max_size.value : 512,
  );
  let scaledHeight = Math.min(
    inheight,
    gl_max_size.value > 0 && gl_max_size.value < 256 ? gl_max_size.value : 256,
  );

  // allow users to crunch sizes down even more if they want
  const playermip = Math.max(0, gl_playermip.value | 0);
  scaledWidth = Math.max(1, (scaledWidth | 0) >> playermip);
  scaledHeight = Math.max(1, (scaledHeight | 0) >> playermip);

  // the backend keeps the pixels, so each skin has its own
  const pixels = new Uint8Array(scaledWidth * scaledHeight * 4);
  const fracstep = (inwidth * 0x10000 / scaledWidth) | 0;

  for (let i = 0; i < scaledHeight; i++) {
    const inrowOffset = inwidth * ((i * inheight / scaledHeight) | 0);
    let frac = fracstep >> 1;
    for (let j = 0; j < scaledWidth; j++) {
      const rgba = _translate32[original[inrowOffset + (frac >> 16)]];
      const pixIdx = (i * scaledWidth + j) * 4;
      pixels[pixIdx] = rgba & 0xff;
      pixels[pixIdx + 1] = (rgba >> 8) & 0xff;
      pixels[pixIdx + 2] = (rgba >> 16) & 0xff;
      pixels[pixIdx + 3] = 255;
      frac += fracstep;
    }
  }

  return {
    name: "playerskin",
    width: scaledWidth,
    height: scaledHeight,
    pixels,
    mipmap: false,
  };
}

// ---------------------------------------------------------------------------
// Players' skins

interface PlayerSkin {
  hdr: AliasHdr;
  skinnum: number;
  handle: number;
  /** The player's generation it was built for */
  generation: number;
  /** _filterGeneration when it was built */
  filter: number;
}

/** Most translated skins one player keeps: a player model has one or two. */
const MAX_SKINS_PER_PLAYER = 8;

const _playerSkins: PlayerSkin[][] = Array.from(
  { length: MAX_SCOREBOARD },
  () => [],
);

// The colours each slot was last translated with (cl.scores[].colors, passed
// in by the client). They stay when the player leaves: QuakeWorld keeps a
// leaver's corpses coloured, and the server no longer resets them.
const _playerSkinColors = new Uint8Array(MAX_SCOREBOARD);

// Counts each player's translations: a skin built for an older one is
// rebuilt when next drawn (new colours, palette or gl_playermip)
const _playerSkinGeneration = new Uint32Array(MAX_SCOREBOARD);

/**
 * The handle of player `playernum`'s skin `skinnum` of `hdr`, in the
 * player's colours: made on first use and rebuilt in place when the colours
 * have changed since. -1 when the model has no skin to translate (an MD5 can
 * have none) or no resources are bound.
 * @see Quakespasm-Spiked Quake/r_alias.c R_DrawAliasModel
 */
export function playerSkinHandle(
  playernum: number,
  hdr: AliasHdr,
  skinnum: number,
): number {
  const resources = _resources;
  if (resources === null || hdr.numskins === 0) return -1;
  if (skinnum < 0 || skinnum >= hdr.numskins) skinnum = 0;
  const generation = _playerSkinGeneration[playernum];
  const skins = _playerSkins[playernum];
  for (let i = 0; i < skins.length; i++) {
    const skin = skins[i];
    if (skin.hdr !== hdr || skin.skinnum !== skinnum) continue;
    if (skin.generation !== generation || skin.filter !== _filterGeneration) {
      const desc = skinDesc(hdr, skinnum, _playerSkinColors[playernum]);
      if (desc === null) return -1;
      resources.replaceTexture(skin.handle, desc);
      skin.generation = generation;
      skin.filter = _filterGeneration;
    }
    return skin.handle;
  }
  const desc = skinDesc(hdr, skinnum, _playerSkinColors[playernum]);
  if (desc === null) return -1;
  if (skins.length >= MAX_SKINS_PER_PLAYER) {
    resources.disposeTexture(skins.shift()!.handle);
  }
  const handle = resources.createTexture(desc);
  skins.push({ hdr, skinnum, handle, generation, filter: _filterGeneration });
  return handle;
}

/**
 * RenderSession.translatePlayerSkin: the player's colours changed (or the
 * palette or gl_playermip did). `colors` is cl.scores[playernum].colors,
 * which the client passes in. Every skin made for the player is rebuilt when
 * next drawn; the player's own entity's (`entities[1 + playernum]`) now.
 * @see WinQuake/gl_rmisc.c R_TranslatePlayerSkin
 */
export function playerSkinsTranslate(
  playernum: number,
  colors: number,
  entities: readonly (Entity | null)[] | null,
): void {
  // before anything can return: playerSkinHandle makes the skins from it
  _playerSkinColors[playernum] = colors;
  _playerSkinGeneration[playernum]++;

  if (entities === null) return;
  // locate the original skin pixels
  const entity = entities[1 + playernum];
  if (entity == null || entity.model === null) {
    return; // player doesn't have a model yet
  }
  const model = entity.model;
  if (model.type !== mod_alias) {
    return; // only translate skins on alias models
  }
  // the skin of the header that is drawn: the .mdl's or its MD5's
  const hdr = model.cache != null ? modEnhancedAliasHeader(model) : null;
  if (hdr === null) return;
  playerSkinHandle(playernum, hdr, entity.skinnum);
}

// ---------------------------------------------------------------------------
// A CSQC program's coloured skins (client/csqc/skin.ts)

/** Quake's colour 0 to 13 nearest to 0xRRGGBB, by the middle of its row */
function nearestColor(rgb: number): number {
  const r = (rgb >> 16) & 255;
  const g = (rgb >> 8) & 255;
  const b = rgb & 255;
  let best = 0;
  let bestDist = Infinity;
  for (let c = 0; c < 14; c++) {
    const p = d8to24table[c * 16 + 8];
    const dr = (p & 255) - r;
    const dg = ((p >> 8) & 255) - g;
    const db = ((p >> 16) & 255) - b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return best;
}

function colorIndex(c: number, unchanged: number): number {
  if (c < 0) return unchanged;
  // SKIN_RGB (skin.ts) marks a 0xRRGGBB colour
  return c >= 0x1000000 ? nearestColor(c & 0xffffff) : Math.min(c, 13);
}

/** Most coloured copies of one model's skin kept */
const MAX_COLORED = 16;

interface ColoredSkin {
  handle: number;
  /** _filterGeneration when it was built */
  filter: number;
}

// By header, then by skin * 256 + colours
const _colored = new WeakMap<AliasHdr, Map<number, ColoredSkin>>();

/**
 * The handle of the skin a CSQC custom skin's `q1upper` and `q1lower`
 * colours make an entity of `hdr` wear, or -1 for the model's own (no
 * colours, no skin, a replacement image, or no resources bound). The colours
 * are in the key, so only gl_texturemode has a coloured skin rebuilt.
 */
export function customSkinHandle(
  skin: EntityCustomSkin,
  hdr: AliasHdr,
  skinnum: number,
): number {
  const resources = _resources;
  if (resources === null || skin.image !== "") return -1;
  if (skin.upper < 0 && skin.lower < 0) return -1;
  if (hdr.numskins === 0) return -1;
  if (skinnum < 0 || skinnum >= hdr.numskins) skinnum = 0;
  // the top range 16 is colour 1 and the bottom range 96 colour 6: unchanged
  const colors = (colorIndex(skin.upper, 1) << 4) |
    colorIndex(skin.lower, 6);
  const key = skinnum * 256 + colors;
  let map = _colored.get(hdr);
  if (map === undefined) {
    map = new Map();
    _colored.set(hdr, map);
  }
  const known = map.get(key);
  if (known !== undefined && known.filter === _filterGeneration) {
    return known.handle;
  }
  const desc = skinDesc(hdr, skinnum, colors);
  if (desc === null) return -1;
  if (known !== undefined) {
    resources.replaceTexture(known.handle, desc);
    known.filter = _filterGeneration;
    return known.handle;
  }
  if (map.size >= MAX_COLORED) {
    const oldest = map.keys().next().value as number;
    resources.disposeTexture(map.get(oldest)!.handle);
    map.delete(oldest);
  }
  const handle = resources.createTexture(desc);
  map.set(key, { handle, filter: _filterGeneration });
  return handle;
}

// ---------------------------------------------------------------------------
// The alias row's skin

/**
 * The handle an alias entity wears in place of its model's skin (the row's
 * `skin` column), or -1 for the model's own. A CSQC program's colours come
 * first; then an entity whose colormap names a player wears that player's
 * colours: the player's own entity and the corpses the progs copy it to.
 * Quakespasm-Spiked's R_DrawAliasModel colours by the entity's colormap (id,
 * QuakeSpasm and Ironwail only the player slots, so corpses lost their
 * colours: Quake Info Pool bug #126). A program's replacement image is the
 * backend's (render/csqc_skin.ts): it covers this handle once it has loaded.
 * @see Quakespasm-Spiked Quake/r_alias.c R_DrawAliasModel
 */
export function aliasSkinHandle(
  e: Entity,
  hdr: AliasHdr,
  maxclients: number,
): number {
  let handle = -1;
  const custom = e.customSkin;
  if (custom !== null) handle = customSkinHandle(custom, hdr, e.skinnum);
  if (
    handle === -1 && e.colormap >= 1 && e.colormap <= maxclients &&
    gl_nocolors.value === 0
  ) {
    handle = playerSkinHandle(e.colormap - 1, hdr, e.skinnum);
  }
  return handle;
}
