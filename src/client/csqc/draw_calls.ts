// Origin: Icaro
// The 2D calls CSQC's builtins draw with (ui/canvas.ts, ui/text.ts, ui/pics.ts,
// ui/primitives.ts, ui/draw2d.ts). client/ may not import ui/, so
// src/wire/client_calls.ts fills this record.

import type {
  drawGetCanvasScale,
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawResetClipping,
  drawSetCanvasScale,
  drawSetClipRect,
} from "../../ui/canvas.ts";
import type {
  drawCharacterEx,
  drawColorCodedLength,
  drawColorCodedRuns,
  drawColorCodedStringEx,
  drawGetStringWidth,
  drawMarkupStringEx,
  drawRawStringEx,
} from "../../ui/text.ts";
import type {
  drawCachePicQC,
  drawClearCachePicQC,
  drawSetTargetPic,
  drawSubPicScaled,
} from "../../ui/pics.ts";
import type {
  drawFillEx,
  drawLineEx,
  drawPackColor,
  drawPolygonEx,
  drawRotPicEx,
  drawSetBlend,
} from "../../ui/primitives.ts";
import type {
  d2dCreateImage,
  d2dCreateTargetImage,
  d2dDrawImage,
  d2dReleaseImage,
} from "../../ui/draw2d.ts";

export interface CsqcDraw {
  d2dCreateImage: typeof d2dCreateImage;
  d2dCreateTargetImage: typeof d2dCreateTargetImage;
  d2dDrawImage: typeof d2dDrawImage;
  d2dReleaseImage: typeof d2dReleaseImage;
  drawCachePicQC: typeof drawCachePicQC;
  drawCharacterEx: typeof drawCharacterEx;
  drawClearCachePicQC: typeof drawClearCachePicQC;
  drawColorCodedLength: typeof drawColorCodedLength;
  drawColorCodedRuns: typeof drawColorCodedRuns;
  drawColorCodedStringEx: typeof drawColorCodedStringEx;
  drawFillEx: typeof drawFillEx;
  drawGetCanvasScale: typeof drawGetCanvasScale;
  drawGetStringWidth: typeof drawGetStringWidth;
  drawGetVirtualHeight: typeof drawGetVirtualHeight;
  drawGetVirtualWidth: typeof drawGetVirtualWidth;
  drawLineEx: typeof drawLineEx;
  drawMarkupStringEx: typeof drawMarkupStringEx;
  drawPackColor: typeof drawPackColor;
  drawPolygonEx: typeof drawPolygonEx;
  drawRawStringEx: typeof drawRawStringEx;
  drawResetClipping: typeof drawResetClipping;
  drawRotPicEx: typeof drawRotPicEx;
  drawSetBlend: typeof drawSetBlend;
  drawSetCanvasScale: typeof drawSetCanvasScale;
  drawSetClipRect: typeof drawSetClipRect;
  drawSetTargetPic: typeof drawSetTargetPic;
  drawSubPicScaled: typeof drawSubPicScaled;
}

function unwired(name: string): never {
  throw new Error(`${name}: CSQC's draw calls are not wired`);
}

export const csqcDraw: CsqcDraw = {
  d2dCreateImage: () => unwired("d2dCreateImage"),
  d2dCreateTargetImage: () => unwired("d2dCreateTargetImage"),
  d2dDrawImage: () => unwired("d2dDrawImage"),
  d2dReleaseImage: () => unwired("d2dReleaseImage"),
  drawCachePicQC: () => unwired("drawCachePicQC"),
  drawCharacterEx: () => unwired("drawCharacterEx"),
  drawClearCachePicQC: () => unwired("drawClearCachePicQC"),
  drawColorCodedRuns: () => unwired("drawColorCodedRuns"),
  drawColorCodedLength: () => unwired("drawColorCodedLength"),
  drawColorCodedStringEx: () => unwired("drawColorCodedStringEx"),
  drawFillEx: () => unwired("drawFillEx"),
  drawGetCanvasScale: () => unwired("drawGetCanvasScale"),
  drawGetStringWidth: () => unwired("drawGetStringWidth"),
  drawGetVirtualHeight: () => unwired("drawGetVirtualHeight"),
  drawGetVirtualWidth: () => unwired("drawGetVirtualWidth"),
  drawLineEx: () => unwired("drawLineEx"),
  drawMarkupStringEx: () => unwired("drawMarkupStringEx"),
  drawPackColor: () => unwired("drawPackColor"),
  drawPolygonEx: () => unwired("drawPolygonEx"),
  drawRawStringEx: () => unwired("drawRawStringEx"),
  drawResetClipping: () => unwired("drawResetClipping"),
  drawRotPicEx: () => unwired("drawRotPicEx"),
  drawSetBlend: () => unwired("drawSetBlend"),
  drawSetCanvasScale: () => unwired("drawSetCanvasScale"),
  drawSetClipRect: () => unwired("drawSetClipRect"),
  drawSetTargetPic: () => unwired("drawSetTargetPic"),
  drawSubPicScaled: () => unwired("drawSubPicScaled"),
};

/** Fills csqcDraw; the wiring calls it (src/wire/client_calls.ts). */
export function csqcDrawInstall(calls: CsqcDraw): void {
  Object.assign(csqcDraw, calls);
}
