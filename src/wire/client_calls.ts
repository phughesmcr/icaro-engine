// Origin: Icaro
// The calls client/ makes up into the host, the server's world, ui/ and fx/,
// filled with the real functions (docs/design/stage-2-wiring.md, "Back-edges"),
// and the client assets sim/'s alias loader reads.
// wireClient runs it; a test that calls into client/ imports
// tests/support/client_calls.ts.

import { clientHostCallsInstall } from "../client/host_calls.ts";
import { gameClientState } from "../host/game_client.ts";
import { sv } from "../server/state.ts";
import { aliasInstall } from "../sim/model/alias.ts";
import { clientEffectsInstall } from "../client/effect_calls.ts";
import { clientScreenInstall } from "../client/screen_calls.ts";
import { csqcDrawInstall } from "../client/csqc/draw_calls.ts";
import { csqcWorldInstall } from "../client/csqc/world_calls.ts";
import { wireWorldCalls } from "./world.ts";
import { hostClearMemory } from "../host/startup.ts";
import { hostEndGame, hostError, hostShutdownServer } from "../host/abort.ts";
import { svCheckVelocity } from "../sim/check_velocity.ts";
import { sv_maxvelocity } from "../sim/phys_cvars.ts";
import {
  svClearWorld,
  svLinkEdict,
  svMoveInto,
  svPointContents,
  svTouchLinks,
} from "../sim/world.ts";
import {
  drawGetCanvasScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawResetClipping,
  drawSetCanvasScale,
  drawSetClipRect,
} from "../ui/canvas.ts";
import {
  drawCharacterEx,
  drawColorCodedLength,
  drawColorCodedStringEx,
  drawGetStringWidth,
  drawMarkupStringEx,
  drawRawStringEx,
} from "../ui/text.ts";
import {
  drawCachePicQC,
  drawClearCachePicQC,
  drawSetTargetPic,
  drawSubPicScaled,
} from "../ui/pics.ts";
import {
  drawFillEx,
  drawLineEx,
  drawPackColor,
  drawPolygonEx,
  drawRotPicEx,
  drawSetBlend,
} from "../ui/primitives.ts";
import {
  d2dCreateImage,
  d2dCreateTargetImage,
  d2dDrawImage,
  d2dReleaseImage,
} from "../ui/draw2d.ts";

import {
  pscriptEmit,
  pscriptInit,
  pscriptModelEffects,
  pscriptPrecacheEffect,
  pscriptRunEffect,
  pscriptRunParticle,
  pscriptTrail,
} from "../fx/particle_script.ts";
import { scrUpdateZoom } from "../ui/screen/view_size.ts";
import {
  conClearLastCenterString,
  conLogCenterPrint,
  scrCenterPrint,
} from "../ui/screen/center_print.ts";
import { scrDrawCrosshair } from "../ui/screen/crosshair.ts";
import {
  scrBeginLoadingPlaque,
  scrEndLoadingPlaque,
} from "../ui/screen/screen.ts";

/** Fills client/'s call records: the host, CSQC, effects and the screen */
export function wireClientCalls(): void {
  wireWorldCalls();
  clientHostCallsInstall({
    hostError,
    hostEndGame,
    hostClearMemory,
    hostShutdownServer,
    serverInThread: () => sv.active,
  });
  aliasInstall({ modelAssets: () => gameClientState.assets });
  csqcWorldInstall({
    svClearWorld,
    svLinkEdict,
    svMoveInto,
    svPointContents,
    svTouchLinks,
    svCheckVelocity,
    sv_maxvelocity,
  });
  csqcDrawInstall({
    d2dCreateImage,
    d2dCreateTargetImage,
    d2dDrawImage,
    d2dReleaseImage,
    drawCachePicQC,
    drawCharacterEx,
    drawClearCachePicQC,
    drawColorCodedLength,
    drawColorCodedStringEx,
    drawFillEx,
    drawGetCanvasScale,
    drawGetStringWidth,
    drawGetVirtualHeight,
    drawGetVirtualWidth,
    drawLineEx,
    drawMarkupStringEx,
    drawPackColor,
    drawPolygonEx,
    drawRawStringEx,
    drawResetClipping,
    drawRotPicEx,
    drawSetBlend,
    drawSetCanvasScale,
    drawSetClipRect,
    drawSetTargetPic,
    drawSubPicScaled,
  });
  clientEffectsInstall({
    pscriptEmit,
    pscriptInit,
    pscriptModelEffects,
    pscriptPrecacheEffect,
    pscriptRunEffect,
    pscriptRunParticle,
    pscriptTrail,
  });
  clientScreenInstall({
    conClearLastCenterString,
    conLogCenterPrint,
    scrBeginLoadingPlaque,
    scrCenterPrint,
    scrDrawCrosshair,
    scrEndLoadingPlaque,
    scrUpdateZoom,
  });
}
