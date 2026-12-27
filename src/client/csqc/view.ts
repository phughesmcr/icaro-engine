// Origin: Quakespasm-Spiked Quake/pr_ext.c
/**
 * The view a client program draws with: its `VF_*` properties, the scene the
 * engine hands it (`clearscene`, `addentities`), `renderscene`, and `project`
 * and `unproject`. The builtins in program.ts are thin callers of this, and
 * keep the trust checks. It holds no QuakeC state: only a few `setproperty`
 * properties (`VF_VIEWPORT`, `VF_SKYROOM_CAMERA`, `VF_RT_DESTCOLOUR0`,
 * `VF_VRBASEORIENTATION`) read the call's arguments or their count from the
 * program's globals, so the rest is tested without a program.
 * @module
 */
import { conPrintf } from "../../console/print.ts";
import { angleVectors } from "../../sim/mathlib.ts";
import { cvarVariableValue } from "../../console/cvar.ts";
import { fogGetState, fogUpdate } from "../../render/frontend/fog.ts";
import { rRefdef } from "../../render/frontend/refdef.ts";
import { scenePolyClear } from "../../render/frontend/scene_poly.ts";
import { gameClientState } from "../../host/game_client.ts";
import { vid } from "../../platform/vid_state.ts";
import { cl, clEntities, clVisedicts } from "../session.ts";
import {
  EFLAGS_EXTERIORMODEL,
  EFLAGS_VIEWMODEL,
  MAX_VISEDICTS,
} from "../../sim/limits.ts";
import { clAttachedUnder } from "../attach.ts";
import { type Entity } from "../../sim/entity_types.ts";
import { clFrame } from "../frame.ts";
import { clState } from "../client_state.ts";
import {
  type CsqcTarget,
  csqcTargetFind,
  csqcTargetSet,
  VF_ENVMAP,
  VF_RT_DESTCOLOUR0,
  VF_RT_SOURCECOLOUR,
} from "./target.ts";
import { OFS_PARM1, OFS_PARM2, OFS_PARM3 } from "../../vm/opcodes.ts";
import { prGlobalFloat, prGlobalVector, qcvm } from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { vCalcViewRefdef, vDrawViewModel, vRenderScene } from "../view/view.ts";
import { csqcDraw } from "./draw_calls.ts";
import { clientScreen } from "../screen_calls.ts";

/**
 * `VF_*`: the numbers of `setproperty` and `getproperty`, shared by every
 * engine (QSS pr_ext.c; FTE's pr_common.h has the same ones).
 */
export const VF_MIN = 1;
export const VF_MIN_X = 2;
export const VF_MIN_Y = 3;
export const VF_SIZE = 4;
export const VF_SIZE_X = 5;
export const VF_SIZE_Y = 6;
export const VF_VIEWPORT = 7;
export const VF_FOV = 8;
export const VF_FOV_X = 9;
export const VF_FOV_Y = 10;
export const VF_ORIGIN = 11;
export const VF_ORIGIN_X = 12;
export const VF_ORIGIN_Y = 13;
export const VF_ORIGIN_Z = 14;
export const VF_ANGLES = 15;
export const VF_ANGLES_X = 16;
export const VF_ANGLES_Y = 17;
export const VF_ANGLES_Z = 18;
export const VF_DRAWWORLD = 19;
export const VF_DRAWENGINESBAR = 20;
export const VF_DRAWCROSSHAIR = 21;
export const VF_MINDIST = 23;
export const VF_MAXDIST = 24;
export const VF_CL_VIEWANGLES = 33;
export const VF_CL_VIEWANGLES_X = 34;
export const VF_CL_VIEWANGLES_Y = 35;
export const VF_CL_VIEWANGLES_Z = 36;
export const VF_ACTIVESEAT = 202;
export const VF_AFOV = 203;
export const VF_SCREENVSIZE = 204;
export const VF_SCREENPSIZE = 205;
export const VF_VIEWENTITY = 206;
export const VF_SKYROOM_CAMERA = 222;
export const VF_VRBASEORIENTATION = 225;

/**
 * DarkPlaces' `VF_*`, for a program built against its header: it numbers
 * the fog 202 to 211, where FTE's header has `VF_ACTIVESEAT` to `VF_RT_*`
 * there (the header decides, as FTE does with `csqc_isdarkplaces`).
 * @see DarkPlaces csprogs.h VF_CLEARSCREEN
 */
export const VF_CLEARSCREEN = 201;
export const VF_FOG_DENSITY = 202;
export const VF_FOG_COLOR = 203;
export const VF_FOG_COLOR_R = 204;
export const VF_FOG_COLOR_G = 205;
export const VF_FOG_COLOR_B = 206;
export const VF_FOG_ALPHA = 207;
export const VF_FOG_START = 208;
export const VF_FOG_END = 209;
export const VF_FOG_HEIGHT = 210;
export const VF_FOG_FADEDEPTH = 211;
export const VF_MAINVIEW = 400;
export const VF_MINFPS_QUALITY = 401;

/**
 * What a DarkPlaces program sets that the engine keeps for it. The density
 * and colour of its fog are the engine's own (fog.ts); the rest is held
 * for `getproperty` and drawn with nothing, as the fog is exponential here:
 * DarkPlaces' alpha, range and height are not.
 * @see DarkPlaces cl_parse.c CL_ParseServerInfo r_refdef.fog_start
 */
export const dpView = {
  alpha: 1,
  start: 0,
  end: 16384,
  height: 1 << 30,
  fadedepth: 128,
  /** `VF_CLEARSCREEN` is DarkPlaces' `!view.isoverlay` */
  overlay: false,
};

/** A new program's view properties */
export function csqcViewResetDarkplaces(): void {
  dpView.alpha = 1;
  dpView.start = 0;
  dpView.end = 16384;
  dpView.height = 1 << 30;
  dpView.fadedepth = 128;
  dpView.overlay = false;
}

/**
 * `setproperty` of a number DarkPlaces' header gives a meaning; false for the
 * others. Deviation: `VF_MAINVIEW` is read-only here, as DarkPlaces' setter
 * only answers it, and `VF_MINFPS_QUALITY` is 1 (there is no `cl_minfps`).
 * @see DarkPlaces clvm_cmds.c VM_CL_R_SetView
 */
export function csqcViewSetDarkplaces(prop: number, v: Float32Array): boolean {
  const k = v[0];
  const fog = fogGetState();
  switch (prop) {
    case VF_CLEARSCREEN:
      dpView.overlay = k === 0;
      return true;
    case VF_MAINVIEW:
    case VF_MINFPS_QUALITY:
      return true;
    case VF_FOG_DENSITY:
      fogUpdate(k, fog.red, fog.green, fog.blue, 0);
      return true;
    case VF_FOG_COLOR:
      fogUpdate(fog.density, v[0], v[1], v[2], 0);
      return true;
    case VF_FOG_COLOR_R:
      fogUpdate(fog.density, k, fog.green, fog.blue, 0);
      return true;
    case VF_FOG_COLOR_G:
      fogUpdate(fog.density, fog.red, k, fog.blue, 0);
      return true;
    case VF_FOG_COLOR_B:
      fogUpdate(fog.density, fog.red, fog.green, k, 0);
      return true;
    case VF_FOG_ALPHA:
      dpView.alpha = k;
      return true;
    case VF_FOG_START:
      dpView.start = k;
      return true;
    case VF_FOG_END:
      dpView.end = k;
      return true;
    case VF_FOG_HEIGHT:
      dpView.height = k;
      return true;
    case VF_FOG_FADEDEPTH:
      dpView.fadedepth = k;
      return true;
    default:
      return false;
  }
}

/**
 * `getproperty` of a number DarkPlaces' header gives a meaning, in ret; false
 * for the others.
 * @see DarkPlaces clvm_cmds.c VM_CL_R_GetView
 */
export function csqcViewGetDarkplaces(
  prop: number,
  ret: Float32Array,
): boolean {
  const fog = fogGetState();
  switch (prop) {
    case VF_CLEARSCREEN:
      ret[0] = dpView.overlay ? 1 : 0;
      return true;
    case VF_MAINVIEW:
    case VF_MINFPS_QUALITY:
      ret[0] = 1;
      return true;
    case VF_FOG_DENSITY:
      ret[0] = fog.density;
      return true;
    case VF_FOG_COLOR:
      ret[0] = fog.red;
      ret[1] = fog.green;
      ret[2] = fog.blue;
      return true;
    case VF_FOG_COLOR_R:
      ret[0] = fog.red;
      return true;
    case VF_FOG_COLOR_G:
      ret[1] = fog.green;
      return true;
    case VF_FOG_COLOR_B:
      ret[2] = fog.blue;
      return true;
    case VF_FOG_ALPHA:
      ret[0] = dpView.alpha;
      return true;
    case VF_FOG_START:
      ret[0] = dpView.start;
      return true;
    case VF_FOG_END:
      ret[0] = dpView.end;
      return true;
    case VF_FOG_HEIGHT:
      ret[0] = dpView.height;
      return true;
    case VF_FOG_FADEDEPTH:
      ret[0] = dpView.fadedepth;
      return true;
    default:
      return false;
  }
}

/**
 * `setproperty` of an FTE or QSS `VF_*` number: a, the first argument, and
 * the call's further arguments where the property takes them.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setproperty
 */
export function csqcViewSet(prop: number, a: Float32Array): void {
  const v = csqcView;
  const f = a[0];

  switch (prop) {
    case VF_MIN:
      v.minX = a[0];
      v.minY = a[1];
      break;
    case VF_MIN_X:
      v.minX = f;
      break;
    case VF_MIN_Y:
      v.minY = f;
      break;
    case VF_SIZE:
      v.sizeX = a[0];
      v.sizeY = a[1];
      break;
    case VF_SIZE_X:
      v.sizeX = f;
      break;
    case VF_SIZE_Y:
      v.sizeY = f;
      break;
    case VF_VIEWPORT: {
      const size = prGlobalVector(OFS_PARM2);
      v.minX = a[0];
      v.minY = a[1];
      v.sizeX = size[0];
      v.sizeY = size[1];
      break;
    }
    case VF_FOV:
      v.fovX = a[0];
      v.fovY = a[1];
      break;
    case VF_FOV_X:
      v.fovX = f;
      break;
    case VF_FOV_Y:
      v.fovY = f;
      break;
    case VF_ORIGIN:
      v.origin.set(a);
      break;
    case VF_ORIGIN_X:
    case VF_ORIGIN_X + 1:
    case VF_ORIGIN_Z:
      v.origin[prop - VF_ORIGIN_X] = f;
      break;
    case VF_ANGLES:
      v.angles.set(a);
      break;
    case VF_ANGLES_X:
    case VF_ANGLES_X + 1:
    case VF_ANGLES_Z:
      v.angles[prop - VF_ANGLES_X] = f;
      break;
    case VF_DRAWWORLD:
      clFrame.drawworld = f !== 0;
      break;
    case VF_DRAWENGINESBAR:
      v.drawsbar = f !== 0;
      break;
    case VF_DRAWCROSSHAIR:
      v.drawcrosshair = f !== 0;
      break;
    case VF_CL_VIEWANGLES:
      cl.viewangles.set(a);
      break;
    case VF_CL_VIEWANGLES_X:
    case VF_CL_VIEWANGLES_X + 1:
    case VF_CL_VIEWANGLES_Z:
      cl.viewangles[prop - VF_CL_VIEWANGLES_X] = f;
      break;
    case VF_ACTIVESEAT:
      if (f !== 0) conPrintf("VF_ACTIVESEAT: splitscreen not supported\n");
      break;
    case VF_AFOV:
      v.afov = f;
      break;
    case VF_VIEWENTITY:
      csqcViewFrom(Math.trunc(f));
      break;
    case VF_SKYROOM_CAMERA:
      // FTEQW: the skyroom is drawn from this place, whatever the map says,
      // turned by an optional axis and angle
      clFrame.skycamera.set(a);
      if (qcvm.prArgc >= 4) {
        clFrame.skyspin.set(prGlobalVector(OFS_PARM2));
        clFrame.skyspin[3] = prGlobalFloat(OFS_PARM3);
      } else {
        clFrame.skyspin.fill(0);
      }
      clFrame.skycameraon = true;
      break;
    case VF_RT_DESTCOLOUR0:
      csqcViewBindTarget(
        prGlobalString(OFS_PARM1),
        qcvm.prArgc >= 4,
        qcvm.prArgc >= 3 ? prGlobalFloat(OFS_PARM2) : 1,
        qcvm.prArgc >= 4 ? prGlobalVector(OFS_PARM3)[0] : 0,
        qcvm.prArgc >= 4 ? prGlobalVector(OFS_PARM3)[1] : 0,
      );
      break;
    case VF_VRBASEORIENTATION:
      clFrame.vrbaseangles.set(a);
      clFrame.vrbaseorigin.set(prGlobalVector(OFS_PARM2));
      clFrame.vrbaseknown = true;
      break;
    default:
      if (prop >= VF_RT_SOURCECOLOUR && prop <= VF_ENVMAP) {
        // nothing here samples them, or draws into more than one target
        if (v.targetsIgnored === false) {
          v.targetsIgnored = true;
          conPrintf(
            "setviewprop: only VF_RT_DESTCOLOUR0 is drawn into or from\n",
          );
        }
        break;
      }
      conPrintf("PF_m_setproperty: unsupported property %i\n", prop);
      break;
  }
}

/**
 * `getproperty` of an FTE or QSS `VF_*` number, in ret, which the caller has
 * zeroed: a property writes only what it answers.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getproperty
 */
export function csqcViewGet(prop: number, ret: Float32Array): void {
  const v = csqcView;

  switch (prop) {
    case VF_MIN:
      ret[0] = v.minX;
      ret[1] = v.minY;
      break;
    case VF_MIN_X:
      ret[0] = v.minX;
      break;
    case VF_MIN_Y:
      ret[0] = v.minY;
      break;
    case VF_SIZE:
      ret[0] = v.sizeX;
      ret[1] = v.sizeY;
      break;
    case VF_SIZE_X:
      ret[0] = v.sizeX;
      break;
    case VF_SIZE_Y:
      ret[0] = v.sizeY;
      break;
    case VF_FOV:
      ret[0] = v.fovX;
      ret[1] = v.fovY;
      break;
    case VF_FOV_X:
      ret[0] = v.fovX;
      break;
    case VF_FOV_Y:
      ret[0] = v.fovY;
      break;
    case VF_ORIGIN:
      ret.set(v.origin);
      break;
    case VF_ORIGIN_X:
    case VF_ORIGIN_X + 1:
    case VF_ORIGIN_Z:
      ret[0] = v.origin[prop - VF_ORIGIN_X];
      break;
    case VF_ANGLES:
      ret.set(v.angles);
      break;
    case VF_ANGLES_X:
    case VF_ANGLES_X + 1:
    case VF_ANGLES_Z:
      ret[0] = v.angles[prop - VF_ANGLES_X];
      break;
    case VF_DRAWWORLD:
      ret[0] = clFrame.drawworld ? 1 : 0;
      break;
    case VF_DRAWENGINESBAR:
      ret[0] = v.drawsbar ? 1 : 0;
      break;
    case VF_DRAWCROSSHAIR:
      ret[0] = v.drawcrosshair ? 1 : 0;
      break;
    case VF_MINDIST:
      ret[0] = 4; // NEARCLIP
      break;
    case VF_MAXDIST:
      ret[0] = cvarVariableValue("gl_farclip");
      break;
    case VF_SKYROOM_CAMERA:
      if (clFrame.skycameraon) ret.set(clFrame.skycamera);
      break;
    case VF_VRBASEORIENTATION:
      if (clFrame.vrbaseknown) ret.set(clFrame.vrbaseangles);
      break;
    case VF_CL_VIEWANGLES:
      ret.set(cl.viewangles);
      break;
    case VF_CL_VIEWANGLES_X:
    case VF_CL_VIEWANGLES_X + 1:
    case VF_CL_VIEWANGLES_Z:
      ret[0] = cl.viewangles[prop - VF_CL_VIEWANGLES_X];
      break;
    case VF_ACTIVESEAT:
      break;
    case VF_AFOV:
      ret[0] = v.afov;
      break;
    case VF_SCREENVSIZE:
      ret[0] = csqcDraw.drawGetVirtualWidth();
      ret[1] = csqcDraw.drawGetVirtualHeight();
      break;
    case VF_SCREENPSIZE: {
      // the canvas is the program's while it draws
      const s = csqcViewScale();
      ret[0] = csqcDraw.drawGetVirtualWidth() * s;
      ret[1] = csqcDraw.drawGetVirtualHeight() * s;
      break;
    }
    default:
      conPrintf("PF_getproperty(%i): unsupported property\n", prop);
      break;
  }
}

/** `addentities`' masks: the engine's entities, and the weapon model */
export const MASK_ENGINE = 1;
export const MASK_VIEWMODEL = 2;

/**
 * The views a frame draws. Icaro draws each `renderscene` as it is called, so
 * this is a cap on the cost of a frame (a render of the world each), not a
 * pool of slots.
 */
export const CSQC_MAX_SCENES = 4;
/** The views a frame may draw into render targets (a render each, too) */
export const CSQC_MAX_TARGET_SCENES = 4;

/** QSS gl_rmain.c NEARCLIP */
const NEARCLIP = 4;

/**
 * The program's view, reset by `clearscene` (zeroed, as QSS's `viewprops`:
 * a program asks for the engine's status bar and crosshair with
 * `VF_DRAWENGINESBAR` and `VF_DRAWCROSSHAIR`).
 * @see Quakespasm-Spiked Quake/pr_ext.c viewprops
 */
export const csqcView = {
  /** `VF_MIN`, in the program's pixels */
  minX: 0,
  minY: 0,
  /** `VF_SIZE` */
  sizeX: 0,
  sizeY: 0,
  fovX: 0,
  fovY: 0,
  /** `VF_AFOV`: the fov at 4:3, 0 for the `fov` cvar */
  afov: 0,
  origin: new Float32Array(3),
  angles: new Float32Array(3),
  drawsbar: false,
  drawcrosshair: false,
  /** `MASK_ENGINE` was added to the scene */
  engine: false,
  /** `MASK_VIEWMODEL` was added to the scene */
  viewmodel: false,
  /** the views `renderscene` has drawn this frame */
  scenes: 0,
  /** a view past CSQC_MAX_SCENES was refused: said once */
  warned: false,
  /** `VF_RT_DESTCOLOUR0`: the target the next view draws into */
  target: null as CsqcTarget | null,
  /** a name is bound: a view whose target is not there is not drawn */
  targetWanted: false,
  /** the views drawn into targets this frame */
  targetScenes: 0,
  targetWarned: false,
  /** another `VF_RT_*` was set: said once */
  targetsIgnored: false,
  /** `clNumvisedicts` as the engine's relink left it, restored after the frame */
  engineCount: 0,
};

/**
 * The scale of the program's canvas, in physical pixels per program pixel
 * (QSS PR_GetVMScale): the status bar's, which scr_sbarscale sets.
 */
export function csqcViewScale(): number {
  return csqcDraw.drawGetCanvasScale(cvarVariableValue("scr_sbarscale"));
}

// the engine's list as the relink made it, which a scene's own entities
// overwrite in clVisedicts
const engineList: (Entity | null)[] = new Array(MAX_VISEDICTS).fill(null);
// and their eflags, which VF_VIEWENTITY changes for a scene
const engineFlags = new Int32Array(MAX_VISEDICTS);

/**
 * Start of the frame's scene: keeps the engine's entity list, which
 * `addentities` offers, and allows CSQC_MAX_SCENES `renderscene`s.
 */
export function csqcViewBeginFrame(): void {
  const count = clState.clNumvisedicts;
  csqcView.engineCount = count;
  for (let i = 0; i < count; i++) {
    engineList[i] = clVisedicts[i];
    engineFlags[i] = clVisedicts[i]?.eflags ?? 0;
  }
  csqcView.scenes = 0;
  clFrame.viewsdrawn = 0;
  // Deviation: a target is bound for one frame, so a program that forgets to
  // unbind it still draws the screen the next
  csqcView.target = null;
  csqcView.targetWanted = false;
  csqcView.targetScenes = 0;
  clFrame.viewtarget = null;
}

/**
 * An entity of the program's, to the scene.
 * @returns false when the list is full
 * @see Quakespasm-Spiked Quake/cl_tent.c CL_NewTempEntity
 */
export function csqcViewAdd(ent: Entity): boolean {
  const n = clState.clNumvisedicts;
  if (n >= MAX_VISEDICTS) return false;
  clVisedicts[n] = ent;
  clState.clNumvisedicts = n + 1;
  return true;
}

/** The engine's entities as the relink left them, after a VF_VIEWENTITY. */
function restoreEngineFlags(): void {
  const body = clEntities[cl.viewentity];
  if (body !== undefined) body.eflags = 0; // not in the list: no flag of its own
  for (let i = 0; i < csqcView.engineCount; i++) {
    const e = engineList[i];
    if (e !== null) e.eflags = engineFlags[i];
  }
}

/**
 * End of the frame's scene: the engine's list is back as the relink left
 * it, for the next frame's, and the world is drawn again unless a program
 * says otherwise.
 */
export function csqcViewEndFrame(): void {
  const used = clState.clNumvisedicts;
  const count = csqcView.engineCount;
  restoreEngineFlags();
  for (let i = 0; i < count; i++) {
    clVisedicts[i] = engineList[i];
    engineList[i] = null; // or a level change would leave the last map in it
  }
  for (let i = count; i < used; i++) clVisedicts[i] = null;
  clState.clNumvisedicts = count;
  clFrame.drawworld = true;
  clFrame.viewsdrawn = 0;
  clFrame.skycameraon = false;
  clFrame.viewtarget = null;
  csqcView.target = null;
  csqcView.targetWanted = false;
  scenePolyClear();
}

/**
 * clearscene #300: forgets the scene, gives every property its default and
 * the engine's view origin and angles.
 * @param width the program's canvas, in its pixels
 * @param height likewise
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_clearscene
 */
export function csqcViewClearScene(width: number, height: number): void {
  clState.clNumvisedicts = 0;
  scenePolyClear();

  csqcView.minX = 0;
  csqcView.minY = 0;
  csqcView.sizeX = width;
  csqcView.sizeY = height;
  csqcView.fovX = 0;
  csqcView.fovY = 0;
  csqcView.afov = 0;
  csqcView.drawsbar = false;
  csqcView.drawcrosshair = false;
  csqcView.engine = false;
  csqcView.viewmodel = false;
  restoreEngineFlags();

  clFrame.drawworld = true;
  clFrame.skycameraon = false;
  // paused too, as FTEQW's PF_R_ClearScene: rRefdef has the last view drawn
  vCalcViewRefdef(false);
  csqcView.origin.set(rRefdef.vieworg);
  csqcView.angles.set(rRefdef.viewangles);
  weaponViewOrigin.set(rRefdef.vieworg);
  weaponViewAngles.set(rRefdef.viewangles);
}

/**
 * addentities #301: the engine's entities, and the weapon model, to the scene.
 * Deviation: the engine's entities are the list the client's relink made this
 * frame (the player's own left out unless chase_active is on, as QSS), not
 * walked from cl.entities again.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_addentities
 */
export function csqcViewAddEntities(mask: number): void {
  if ((mask & MASK_ENGINE) !== 0) {
    csqcView.engine = true;
    const count = csqcView.engineCount;
    for (let i = 0; i < count; i++) {
      if (csqcViewAdd(engineList[i]!) === false) break;
    }
  }
  if ((mask & MASK_VIEWMODEL) !== 0) csqcView.viewmodel = true;
}

/**
 * `setproperty(VF_VIEWENTITY, num)`: the scene so far is seen from entity num
 * (0 for none), which is not drawn, nor what is attached to it. Every other
 * entity is, the player's own body too, and the weapon models are taken out:
 * a program that wants one adds it again. What is added afterwards isn't
 * changed. With chase_active no entity is left out, as V_ApplyRefdef.
 * Deviations: the engine's list has no body of the player's (the relink's), so
 * it is added here if `addentities` added the others; and an entity left out
 * has no reflection, as any `RF_EXTERNALMODEL` one.
 * @see FTEQW engine/client/view.c V_EditExternalModels
 */
function csqcViewFrom(num: number): void {
  if (cvarVariableValue("chase_active") !== 0) num = 0;
  csqcView.viewmodel = false;

  const body = cl.viewentity > 0 ? clEntities[cl.viewentity] : undefined;
  let hasBody = false;
  let kept = 0;
  const count = clState.clNumvisedicts;
  for (let i = 0; i < count; i++) {
    const e = clVisedicts[i];
    if (e === null || (e.eflags & EFLAGS_VIEWMODEL) !== 0) continue;
    if (e === body) hasBody = true;
    const key = e.csqcKey !== 0 ? e.csqcKey : e._entityIndex ?? 0;
    e.eflags = num !== 0 && (key === num || clAttachedUnder(e, num)) ?
      EFLAGS_EXTERIORMODEL :
      0;
    clVisedicts[kept++] = e;
  }
  for (let i = kept; i < count; i++) clVisedicts[i] = null;
  clState.clNumvisedicts = kept;

  if (
    csqcView.engine && hasBody === false && num !== cl.viewentity &&
    body !== undefined && body.model !== null &&
    clAttachedUnder(body, num) === false
  ) {
    csqcViewAdd(body);
  }
}

/**
 * The rectangle, angles and fov of the program's view in rRefdef, in the
 * canvas's pixels: vrect in pixels, so vrectScale is 1.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_computerefdef
 */
export function csqcViewComputeRefdef(): void {
  const s = csqcViewScale();
  const v = csqcView;

  rRefdef.vieworg.set(v.origin);
  rRefdef.viewangles.set(v.angles);
  rRefdef.vrectScale = 1;
  rRefdef.viewWiden = 1; // a program's view is as it asks
  rRefdef.vrect.x = Math.trunc(v.minX * s);
  rRefdef.vrect.y = Math.trunc(v.minY * s);
  rRefdef.vrect.width = Math.trunc(v.sizeX * s);
  rRefdef.vrect.height = Math.trunc(v.sizeY * s);

  if (v.fovX !== 0 && v.fovY !== 0) {
    rRefdef.fovX = v.fovX;
    rRefdef.fovY = v.fovY;
    return;
  }

  if (v.afov === 0) v.afov = cvarVariableValue("fov");
  const w = rRefdef.vrect.width;
  const h = rRefdef.vrect.height;
  // QSS compares with `4/3`, which is 1 in C's integer division: a view
  // narrower than it is tall takes the fov for its height
  if (w / h < 1) {
    rRefdef.fovY = v.afov;
    const x = h / Math.tan(v.afov / 360 * Math.PI);
    rRefdef.fovX = Math.atan(w / x) * 360 / Math.PI; // QSS CalcFovy(afov, h, w)
  } else {
    // Hor+: the fov is the 4:3 view's, the width follows the aspect ratio
    let fovY = Math.tan(v.afov * Math.PI / 360) * (3 / 4);
    let fovX = fovY * w / h;
    fovX = Math.atan(fovX) * (360 / Math.PI);
    fovY = Math.atan(fovY) * (360 / Math.PI);
    rRefdef.fovX = fovX;
    rRefdef.fovY = fovY;
  }
}

/**
 * `setviewprop(VF_RT_DESTCOLOUR0, name [, format, size])`: the views draw into
 * the target of that name until it is set to "". The 4-argument form makes or
 * resizes the target; with the name alone the target must exist, else the
 * views are not drawn. FTEQW's other targets (`VF_RT_DESTCOLOUR1` to 7,
 * `VF_RT_DEPTH`, `VF_RT_SOURCECOLOUR`, `VF_RT_RIPPLE`, `VF_ENVMAP`) are not
 * drawn into or from here.
 * @see FTEQW engine/client/pr_csqc.c CSQC_SetProperty
 */
export function csqcViewBindTarget(
  name: string,
  sized: boolean,
  format: number,
  width: number,
  height: number,
): void {
  const v = csqcView;
  v.targetWanted = name !== "";
  v.target = name === "" ?
    null :
    sized ?
    csqcTargetSet(name, format, width, height) :
    csqcTargetFind(name);
}

/**
 * renderscene #304: draws the view with the program's properties into its
 * rectangle, then the engine's status bar and crosshair if it asked. Each call
 * draws at once, over the views and the 2D drawn before it; the 2D drawn after
 * it is over the view. Deviation: a frame draws CSQC_MAX_SCENES views, and a
 * further one prints once and is ignored; QSS has no limit.
 * @param setCanvas puts the program's canvas back after the engine's drawing
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_renderscene
 */
export function csqcViewRender(setCanvas: () => void): void {
  csqcViewComputeRefdef();
  if (rRefdef.vrect.width < 1 || rRefdef.vrect.height < 1) {
    return; // can't draw nuffin
  }

  if (csqcView.targetWanted) {
    drawTargetScene();
    setCanvas();
    return;
  }

  if (csqcView.scenes >= CSQC_MAX_SCENES) {
    if (csqcView.warned === false) {
      csqcView.warned = true;
      conPrintf(
        "renderscene: only " + CSQC_MAX_SCENES + " views a frame are drawn\n",
      );
    }
    return;
  }
  // the renderer finishes the views before this one, and draws it over them
  clFrame.viewsdrawn = csqcView.scenes++;

  drawScene(false);

  // the next frame's view is the engine's again
  vid.recalcRefdef = true;

  if (cl.intermission === 0) {
    if (csqcView.drawsbar) {
      const client = gameClientState.client;
      if (client !== null) client.drawHud();
    }
    if (csqcView.drawcrosshair) clientScreen.scrDrawCrosshair();
  }
  setCanvas();
}

/** The view the engine placed the weapon model for, at `clearscene` */
const weaponViewOrigin = new Float32Array(3);
const weaponViewAngles = new Float32Array(3);
const weaponOrigin = new Float32Array(3);
const weaponAngles = new Float32Array(3);
const weaponOffset = new Float32Array(3);

/**
 * The scene from rRefdef, with the program's RF_VIEWMODEL entities and, if it
 * added MASK_VIEWMODEL, the weapon model: on the screen or in a render target
 * alike, as FTEQW, whose CL_LinkViewModel doesn't look at what is drawn into.
 * @see FTEQW engine/client/pr_csqc.c PF_R_AddEntityMask
 */
function drawScene(target: boolean): void {
  const placed = csqcViewmodelsToWorld();
  const weapon = csqcView.viewmodel && vDrawViewModel();
  if (weapon) weaponToView();
  vRenderScene(weapon, target);
  if (weapon) {
    cl.viewent.origin.set(weaponOrigin);
    cl.viewent.angles.set(weaponAngles);
  }
  csqcViewmodelsRestore(placed);
}

/**
 * Moves the weapon model from the engine's view to the program's, which may
 * have its own origin and angles: it is held in front of the view that is
 * drawn, not where the player's eye is. drawScene puts it back.
 * @see FTEQW engine/client/view.c V_CalcGunPositionAngle
 */
function weaponToView(): void {
  const o = cl.viewent.origin;
  const a = cl.viewent.angles;
  weaponOrigin.set(o);
  weaponAngles.set(a);
  angleVectors(weaponViewAngles, vmForward, vmRight, vmUp);
  weaponOffset.fill(0);
  for (let k = 0; k < 3; k++) {
    const d = o[k] - weaponViewOrigin[k];
    weaponOffset[0] += d * vmForward[k];
    weaponOffset[1] += d * vmRight[k];
    weaponOffset[2] += d * vmUp[k];
  }
  angleVectors(rRefdef.viewangles, vmForward, vmRight, vmUp);
  for (let k = 0; k < 3; k++) {
    o[k] = rRefdef.vieworg[k] + vmForward[k] * weaponOffset[0] +
      vmRight[k] * weaponOffset[1] + vmUp[k] * weaponOffset[2];
  }
  // angles the program set are the weapon's too. In a view it left alone the
  // weapon keeps id's difference from the view: the roll and the kick
  const v = rRefdef.viewangles;
  const w = weaponViewAngles;
  if (v[0] !== w[0] || v[1] !== w[1] || v[2] !== w[2]) {
    a[0] = -v[0]; // pitch is backward
    a[1] = v[1];
    a[2] = v[2];
  }
}

// The view model entities of one scene. FTEQW has no limit on them, so the
// arrays double when a program adds more than they hold.
const vmEntities: (Entity | null)[] = new Array(16).fill(null);
let vmOrigins = new Float32Array(16 * 3);
let vmAngles = new Float32Array(16 * 3);
const vmForward = new Float32Array(3);
const vmRight = new Float32Array(3);
const vmUp = new Float32Array(3);

/**
 * An RF_VIEWMODEL entity's origin and angles are relative to the view (x
 * forward, y left, z up; QSS draws it with a modelview matrix that leaves the
 * view's position out). The renderer draws it as it draws any entity, so for
 * the one scene the origin goes to the world by the view's axes, and the
 * angles add to the view's, with the pitch the other way as a weapon model's
 * (`view->angles[PITCH] = -r_refdef.viewangles[PITCH]`). An entity a program
 * adds more than once (a power-up's shell) is moved once.
 * `csqcViewmodelsRestore` puts them back. They can be anywhere in the scene:
 * a program adds the engine's entities after its own, or not at all.
 * @returns how many were moved
 * @see Quakespasm-Spiked Quake/r_alias.c R_DrawAliasModel_Real
 * @see WinQuake/view.c V_CalcRefdef
 */
export function csqcViewmodelsToWorld(): number {
  let n = 0;
  const end = clState.clNumvisedicts;
  angleVectors(rRefdef.viewangles, vmForward, vmRight, vmUp);
  next: for (let i = 0; i < end; i++) {
    const e = clVisedicts[i];
    if (e === null || (e.eflags & EFLAGS_VIEWMODEL) === 0) continue;
    for (let j = 0; j < n; j++) if (vmEntities[j] === e) continue next;
    const o = e.origin;
    const a = e.angles;
    const at = n * 3;
    if (at === vmOrigins.length) {
      const origins = vmOrigins;
      const angles = vmAngles;
      vmOrigins = new Float32Array(at * 2);
      vmOrigins.set(origins);
      vmAngles = new Float32Array(at * 2);
      vmAngles.set(angles);
    }
    vmEntities[n] = e;
    vmOrigins.set(o, at);
    vmAngles.set(a, at);
    for (let k = 0; k < 3; k++) {
      o[k] = rRefdef.vieworg[k] + vmForward[k] * vmOrigins[at] -
        vmRight[k] * vmOrigins[at + 1] + vmUp[k] * vmOrigins[at + 2];
    }
    a[0] = -rRefdef.viewangles[0] + vmAngles[at];
    a[1] = rRefdef.viewangles[1] + vmAngles[at + 1];
    a[2] = rRefdef.viewangles[2] + vmAngles[at + 2];
    n++;
  }
  return n;
}

/** Puts the entities `csqcViewmodelsToWorld` moved back. */
export function csqcViewmodelsRestore(n: number): void {
  for (let k = 0; k < n; k++) {
    const e = vmEntities[k]!;
    const at = k * 3;
    for (let i = 0; i < 3; i++) {
      e.origin[i] = vmOrigins[at + i];
      e.angles[i] = vmAngles[at + i];
    }
    vmEntities[k] = null;
  }
}

/**
 * A view into a render target: the target's whole area, with the view's
 * field of view and angles. It has the weapon models the program added, as a
 * view on the screen, but no status bar or crosshair, and there are no more
 * than CSQC_MAX_TARGET_SCENES a frame.
 */
function drawTargetScene(): void {
  const target = csqcView.target;
  if (target === null) return;
  if (csqcView.targetScenes >= CSQC_MAX_TARGET_SCENES) {
    if (csqcView.targetWarned === false) {
      csqcView.targetWarned = true;
      conPrintf(
        "renderscene: only " + CSQC_MAX_TARGET_SCENES +
          " views a frame are drawn into targets\n",
      );
    }
    return;
  }
  csqcView.targetScenes++;

  rRefdef.vrect.x = 0;
  rRefdef.vrect.y = 0;
  rRefdef.vrect.width = target.image.width;
  rRefdef.vrect.height = target.image.height;
  clFrame.viewtarget = target.image.tex;
  drawScene(true);
  clFrame.viewtarget = null;
  vid.recalcRefdef = true;
}

/** The program's view as the matrices of QSS's PF_cl_genProjectMatricies */
const forward = new Float32Array(3);
const right = new Float32Array(3);
const up = new Float32Array(3);
const delta = new Float32Array(3);

/**
 * The depth terms of a perspective projection with these planes, so that
 * ndc z = A + B / distance; far under near is an infinite far plane.
 * @see Quakespasm-Spiked Quake/mathlib.c Matrix4_ProjectionMatrix
 */
function depthTerms(far: number): [number, number] {
  if (far < NEARCLIP) {
    const epsilon = 1 / (1 << 22);
    return [1 - epsilon, (epsilon - 2) * NEARCLIP];
  }
  return [
    (far + NEARCLIP) / (far - NEARCLIP),
    -2 * far * NEARCLIP / (far - NEARCLIP),
  ];
}

/**
 * project #311: a world point to the program's pixels (x, y) and its
 * clip-space depth (z, negated for a point behind the view).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_project
 */
export function csqcViewProject(
  x: number,
  y: number,
  z: number,
  out: Float32Array,
): void {
  const s = csqcViewScale();
  csqcViewComputeRefdef();
  angleVectors(rRefdef.viewangles, forward, right, up);

  delta[0] = x - rRefdef.vieworg[0];
  delta[1] = y - rRefdef.vieworg[1];
  delta[2] = z - rRefdef.vieworg[2];
  const dist = delta[0] * forward[0] + delta[1] * forward[1] +
    delta[2] * forward[2]; // clip w
  const [a, b] = depthTerms(cvarVariableValue("gl_farclip"));
  const tx = Math.tan(rRefdef.fovX * Math.PI / 360);
  const ty = Math.tan(rRefdef.fovY * Math.PI / 360);
  const cx = (delta[0] * right[0] + delta[1] * right[1] + delta[2] * right[2]) /
    (tx * dist);
  const cy = (delta[0] * up[0] + delta[1] * up[1] + delta[2] * up[2]) /
    (ty * dist);
  let cz = a + b / dist;
  if (dist < 0) cz = -cz;

  const vx = rRefdef.vrect.x + rRefdef.vrect.width * (1 + cx) / 2;
  const vy = rRefdef.vrect.y + rRefdef.vrect.height * (1 - (1 + cy) / 2);
  out[0] = vx / s;
  out[1] = vy / s;
  out[2] = cz;
}

/**
 * unproject #310: a point of the program's pixels with a depth (0 is the near
 * plane, 1 the far) to the world.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_unproject
 */
export function csqcViewUnproject(
  x: number,
  y: number,
  z: number,
  out: Float32Array,
): void {
  const s = csqcViewScale();
  csqcViewComputeRefdef();
  angleVectors(rRefdef.viewangles, forward, right, up);

  // to the view's rectangle, then clip space (y up)
  const nx = ((x * s - rRefdef.vrect.x) / rRefdef.vrect.width) * 2 - 1;
  const ny = (1 - (y * s - rRefdef.vrect.y) / rRefdef.vrect.height) * 2 - 1;
  let nz = z * 2 - 1;
  // QSS: depth 1 is the far plane, where the maths of an infinite one fails
  if (nz >= 1) nz = 0.999999;

  const [a, b] = depthTerms(cvarVariableValue("gl_farclip"));
  const dist = b / (nz - a);
  const tx = Math.tan(rRefdef.fovX * Math.PI / 360);
  const ty = Math.tan(rRefdef.fovY * Math.PI / 360);
  const px = nx * tx * dist;
  const py = ny * ty * dist;
  for (let i = 0; i < 3; i++) {
    out[i] = rRefdef.vieworg[i] + forward[i] * dist + right[i] * px +
      up[i] * py;
  }
}
