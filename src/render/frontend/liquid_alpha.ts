// Origin: QuakeSpasm Quake/gl_rmisc.c; Ironwail Quake/gl_rmisc.c
// Each kind of liquid's opacity, from the cvars and the map's worldspawn keys.

import { type Model } from "../../sim/model/types.ts";
import {
  SURF_DRAWLAVA,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWWATER,
} from "../../sim/model/types_brush.ts";
import { ComParser } from "../../util/tokenize.ts";
import {
  r_lavaalpha,
  r_slimealpha,
  r_telealpha,
  r_wateralpha,
} from "./refdef.ts";

// Liquid alpha
//
// Deliberate deviation, from QuakeSpasm (gl_rmisc.c, by ericw): lava, slime
// and teleporters can have their own alpha (r_lavaalpha, r_slimealpha,
// r_telealpha; 0 falls back to r_wateralpha), and a map's worldspawn can set
// _wateralpha, _lavaalpha, _slimealpha and _telealpha. GLQuake applies
// r_wateralpha to every liquid, which the defaults keep.
//
// QS reparses the worldspawn in R_NewMap and its cvar callbacks override the
// map's values when a cvar is set. This port's cvars have no callbacks, so the
// values are parsed by the map's first view and a cvar is applied by the
// first view after its value changes.
//
// Ironwail (gl_rmisc.c R_ParseWorldspawn at 3fa96fe) also keeps a liquid
// opaque at map load, whatever the cvars say, when the map's vis can't see
// through it (contentstransparent, from modCheckWaterVis), so the void behind
// it doesn't show. The worldspawn keys apply whatever the vis: the mapper
// asked for them. Setting a cvar during the map still applies it to every
// liquid (Ironwail's callbacks only warn), until the next map load. QS gates
// neither; GLQuake has neither the keys nor the gate.
/** @see Ironwail Quake/gl_rmain.c map_wateralpha */
let mapWaterAlpha = 1;
/** @see Ironwail Quake/gl_rmain.c map_lavaalpha */
let mapLavaAlpha = 0;
/** @see Ironwail Quake/gl_rmain.c map_slimealpha */
let mapSlimeAlpha = 0;
/** @see Ironwail Quake/gl_rmain.c map_telealpha */
let mapTeleAlpha = 0;
/** @see Ironwail Quake/gl_rmain.c map_fallbackalpha */
let mapFallbackAlpha = 1;
let _world: Model | null = null; // the map the map_*alpha values are for
let _parsed = false;
// the cvar values last applied, standing in for QS's cvar callbacks
let _seenWaterAlpha = 1;
let _seenLavaAlpha = 0;
let _seenSlimeAlpha = 0;
let _seenTeleAlpha = 0;

// R_ParseWorldspawn (Ironwail gl_rmisc.c)
/** @see QuakeSpasm Quake/gl_rmisc.c R_ParseWorldspawn */
function rParseWorldspawn(worldmodel: Model | null): void {
  // Ironwail always has a worldmodel here; without one there is no vis to
  // gate on, so the cvars apply as they are.
  const vised = worldmodel !== null ?
    worldmodel.contentstransparent :
    (SURF_DRAWWATER | SURF_DRAWLAVA | SURF_DRAWSLIME | SURF_DRAWTELE);

  mapFallbackAlpha = r_wateralpha.value;
  mapWaterAlpha = (vised & SURF_DRAWWATER) !== 0 ? r_wateralpha.value : 1;
  mapLavaAlpha = (vised & SURF_DRAWLAVA) !== 0 ? r_lavaalpha.value : 1;
  mapTeleAlpha = (vised & SURF_DRAWTELE) !== 0 ? r_telealpha.value : 1;
  mapSlimeAlpha = (vised & SURF_DRAWSLIME) !== 0 ? r_slimealpha.value : 1;

  if (
    worldmodel === null || worldmodel.entities === null ||
    worldmodel.entities === undefined
  ) {
    return;
  }

  const parser = new ComParser(worldmodel.entities);
  if (parser.next() === false) {
    return; // error
  }
  const openBrace = parser.token;
  if (openBrace !== "{") {
    return; // error
  }

  while (true) {
    if (parser.next() === false) {
      return; // error
    }
    const keyToken = parser.token;
    if (keyToken === "}") {
      break; // end of worldspawn
    }
    const key = (keyToken.charAt(0) === "_" ? keyToken.substring(1) : keyToken)
      .replace(/ +$/, "");
    if (parser.next() === false) {
      return; // error
    }
    let value = parseFloat(parser.token);
    if (Number.isNaN(value)) {
      value = 0; // atof
    }

    // whatever the vis (see above)
    if (key === "wateralpha") {
      mapWaterAlpha = value;
    } else if (key === "lavaalpha") {
      mapLavaAlpha = value;
    } else if (key === "telealpha") {
      mapTeleAlpha = value;
    } else if (key === "slimealpha") {
      mapSlimeAlpha = value;
    }
  }
}

/** A new map, whose model is `world`: its worldspawn is parsed again. */
export function liquidAlphaLoad(world: Model | null): void {
  _world = world;
  _parsed = false;
}

/** The map the liquids' alpha is for. */
export function liquidWorld(): Model | null {
  return _world;
}

/** Applies the cvars that changed since the last call, once a view. */
export function liquidAlphaUpdate(): void {
  if (_parsed === false) {
    _parsed = true;
    rParseWorldspawn(_world);
    _seenWaterAlpha = r_wateralpha.value;
    _seenLavaAlpha = r_lavaalpha.value;
    _seenSlimeAlpha = r_slimealpha.value;
    _seenTeleAlpha = r_telealpha.value;
  }

  // R_SetWateralpha_f and its siblings
  if (r_wateralpha.value !== _seenWaterAlpha) {
    _seenWaterAlpha = r_wateralpha.value;
    mapWaterAlpha = _seenWaterAlpha;
    mapFallbackAlpha = _seenWaterAlpha;
  }

  if (r_lavaalpha.value !== _seenLavaAlpha) {
    _seenLavaAlpha = r_lavaalpha.value;
    mapLavaAlpha = _seenLavaAlpha;
  }

  if (r_slimealpha.value !== _seenSlimeAlpha) {
    _seenSlimeAlpha = r_slimealpha.value;
    mapSlimeAlpha = _seenSlimeAlpha;
  }

  if (r_telealpha.value !== _seenTeleAlpha) {
    _seenTeleAlpha = r_telealpha.value;
    mapTeleAlpha = _seenTeleAlpha;
  }
}

/**
 * The opacity of a liquid by its surface flags (SURF_DRAWLAVA and its
 * siblings), as liquidAlphaUpdate left it.
 * @see QuakeSpasm Quake/gl_rmisc.c GL_WaterAlphaForSurface
 */
export function liquidAlpha(flags: number): number {
  if ((flags & SURF_DRAWLAVA) !== 0) {
    return mapLavaAlpha > 0 ? mapLavaAlpha : mapFallbackAlpha;
  } else if ((flags & SURF_DRAWTELE) !== 0) {
    return mapTeleAlpha > 0 ? mapTeleAlpha : mapFallbackAlpha;
  } else if ((flags & SURF_DRAWSLIME) !== 0) {
    return mapSlimeAlpha > 0 ? mapSlimeAlpha : mapFallbackAlpha;
  } else {
    return mapWaterAlpha;
  }
}
