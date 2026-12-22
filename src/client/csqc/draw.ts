// Origin: Ironwail Quake/pr_cmds.c; FTEQW engine/client/pr_csqc.c; DarkPlaces clvm_cmds.c
/**
 * CSQC's 2D drawing builtins: text, pictures, fills and the clip rectangle,
 * drawn through draw_calls.ts.
 * @module
 */
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_PARM6,
  OFS_PARM7,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  type Builtin,
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import {
  D2D_BLEND_ADD,
  D2D_BLEND_ALPHA,
  PICFLAG_AUTO,
  PICFLAG_BLOCK,
  PICFLAG_NOLOAD,
} from "../../platform/ports/draw_flags.ts";
import type { GLPic } from "../../platform/ports/draw2d_port.ts";
import { csqcFontDraw, csqcFontWidth } from "./font.ts";
import { csqcDrawFlagged, DRAWFLAG_ADDITIVE } from "./polygon.ts";
import { csqcDraw } from "./draw_calls.ts";

/** the float global `drawfont` (DarkPlaces): the font slot drawstring uses */
let drawfontGlobal = -1;

/** A program's load: the offset of its `drawfont` global, or -1 for none */
export function csqcDrawLoad(drawfont: number): void {
  drawfontGlobal = drawfont;
}

/**
 * drawcharacter #320 (pos, char, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawcharacter
 */
function pfClDrawcharacter(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  csqcDraw.drawCharacterEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    prGlobalFloat(OFS_PARM1) & 0xff,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawrawstring #321 (pos, text, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawrawstring
 */
function pfClDrawrawstring(): void {
  const text = prGlobalString(OFS_PARM1);
  if (text === "") return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  if (
    csqcFontDraw(
      csqcDrawfont(),
      pos[0],
      pos[1],
      size[0],
      size[1],
      text,
      prGlobalVector(OFS_PARM3),
      prGlobalFloat(OFS_PARM4),
      0,
    )
  ) return;
  csqcDraw.drawRawStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawstring #326: drawrawstring with the \1 and \2 colour prefix
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawstring
 */
function pfClDrawstring(): void {
  const text = prGlobalString(OFS_PARM1);
  if (text === "") return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  const first = text.charCodeAt(0);
  if (
    csqcFontDraw(
      csqcDrawfont(),
      pos[0],
      pos[1],
      size[0],
      size[1],
      text,
      prGlobalVector(OFS_PARM3),
      prGlobalFloat(OFS_PARM4),
      first === 1 || first === 2 ? 1 : 0,
    )
  ) return;
  csqcDraw.drawMarkupStringEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    text,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawcolorcodedstring #326 of a program built for FTE's or DarkPlaces'
 * header, which both give the number to it, where QSS gives it to
 * `drawstring`: (pos, text, size, [rgb,] alpha, flag), the colour being white
 * with five arguments. `^` codes change the colour; the flag picks additive
 * blending or not (FTEQW's PF_SelectDPDrawFlag draws the other flags as
 * plain text, as drawstring does here), and the text is drawn in the program's `drawfont` when it has one, a run
 * of one colour at a time.
 * @see DarkPlaces clvm_cmds.c VM_drawcolorcodedstring
 * @see FTEQW engine/client/pr_csqc.c PF_CL_drawcolouredstring
 */
export function pfClDrawcolorcodedstring(): void {
  const six = qcvm.prArgc >= 6;
  const flag = prGlobalFloat(six ? OFS_PARM5 : OFS_PARM4) | 0;
  if (flag < 0 || flag > 3) {
    prSetGlobalFloat(OFS_RETURN, -2);
    return;
  }
  const size = prGlobalVector(OFS_PARM2);
  if (size[0] === 0 || size[1] === 0) {
    prSetGlobalFloat(OFS_RETURN, -3);
    return;
  }
  const text = prGlobalString(OFS_PARM1);
  prSetGlobalFloat(OFS_RETURN, 1);
  if (text === "") return;
  const pos = prGlobalVector(OFS_PARM0);
  const rgb = six ? prGlobalVector(OFS_PARM3) : WHITE;
  const alpha = prGlobalFloat(six ? OFS_PARM4 : OFS_PARM3);
  csqcDraw.drawSetBlend(
    (flag & 3) === DRAWFLAG_ADDITIVE ? D2D_BLEND_ADD : D2D_BLEND_ALPHA,
  );
  try {
    const slot = csqcDrawfont();
    if (csqcFontWidth(slot, size[0], size[1], "", 0) < 0) {
      csqcDraw.drawColorCodedStringEx(
        pos[0],
        pos[1],
        size[0],
        size[1],
        text,
        rgb,
        alpha,
      );
      return;
    }
    const first = text.charCodeAt(0);
    run.slot = slot;
    run.pen = pos[0];
    run.y = pos[1];
    run.w = size[0];
    run.h = size[1];
    // a leading \1 or \2 is a prefix and not drawn, as in stringwidth
    run.skip = first === 1 || first === 2 ? 1 : 0;
    csqcDraw.drawColorCodedRuns(text, rgb, alpha, drawRun);
  } finally {
    csqcDraw.drawSetBlend(D2D_BLEND_ALPHA);
  }
}

const WHITE = new Float32Array([1, 1, 1]);

/** What drawRun needs of the call it draws for, so the call makes no closure */
const run = { slot: 0, pen: 0, y: 0, w: 0, h: 0, skip: 0 };

/** Draws one run of drawcolorcodedstring and moves the pen past it */
function drawRun(text: string, rgb: ArrayLike<number>, alpha: number): void {
  csqcFontDraw(
    run.slot,
    run.pen,
    run.y,
    run.w,
    run.h,
    text,
    rgb,
    alpha,
    run.skip,
  );
  run.pen += csqcFontWidth(run.slot, run.w, run.h, text, run.skip);
  run.skip = 0;
}

/** The text of a stringwidth with its `^` codes left out */
let stripped = "";

function stripRun(text: string): void {
  stripped += text;
}

/**
 * stringwidth #327 (text, usecolours, fontsize='8 8'). With FTE's or
 * DarkPlaces' header, usecolours leaves out the `^` codes.
 * @see Ironwail Quake/pr_cmds.c PF_cl_stringwidth
 */
function pfClStringwidth(): void {
  const charWidth = qcvm.prArgc > 2 ? prGlobalVector(OFS_PARM2)[0] : 8;
  const charHeight = qcvm.prArgc > 2 ? prGlobalVector(OFS_PARM2)[1] : 8;
  const text = prGlobalString(OFS_PARM0);
  const colours = prGlobalFloat(OFS_PARM1) !== 0;
  const first = text.charCodeAt(0);
  // only a font measures the stripped text, so only then is it made
  const slot = csqcDrawfont();
  let measured = text;
  if (
    colours && qcvm.prHeaderKind !== "profile" &&
    csqcFontWidth(slot, charWidth, charHeight, "", 0) >= 0
  ) {
    stripped = "";
    csqcDraw.drawColorCodedRuns(text, WHITE, 1, stripRun);
    measured = stripped;
    stripped = "";
  }
  const inFont = csqcFontWidth(
    slot,
    charWidth,
    charHeight,
    measured,
    colours && (first === 1 || first === 2) ? 1 : 0,
  );
  if (inFont >= 0) {
    prSetGlobalFloat(OFS_RETURN, inFont);
    return;
  }
  prSetGlobalFloat(
    OFS_RETURN,
    colours && qcvm.prHeaderKind !== "profile" ?
      charWidth * csqcDraw.drawColorCodedLength(text) :
      csqcDraw.drawGetStringWidth(text, colours, charWidth),
  );
}

/** The program's `drawfont`: the font slot drawstring uses (0, the default, if it has none) */
export function csqcDrawfont(): number {
  return drawfontGlobal >= 0 ? qcvm.prGlobalsFloat[drawfontGlobal] : 0;
}

function csqcPic(parm: number): GLPic | null {
  return csqcDraw.drawCachePicQC(prGlobalString(parm), PICFLAG_AUTO);
}

/**
 * drawpic #322 (pos, pic, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawpic
 */
function pfClDrawpic(): void {
  const pic = csqcPic(OFS_PARM1);
  if (pic === null) return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM2);
  csqcDraw.drawSubPicScaled(
    pos[0],
    pos[1],
    size[0],
    size[1],
    pic,
    0,
    0,
    1,
    1,
    prGlobalVector(OFS_PARM3),
    prGlobalFloat(OFS_PARM4),
  );
}

/**
 * drawsubpic #328 (pos, size, pic, srcpos, srcsize, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawsubpic
 */
function pfClDrawsubpic(): void {
  const pic = csqcPic(OFS_PARM2);
  if (pic === null) return;
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM1);
  const srcpos = prGlobalVector(OFS_PARM3);
  const srcsize = prGlobalVector(OFS_PARM4);
  csqcDraw.drawSubPicScaled(
    pos[0],
    pos[1],
    size[0],
    size[1],
    pic,
    srcpos[0],
    srcpos[1],
    srcsize[0],
    srcsize[1],
    prGlobalVector(OFS_PARM5),
    prGlobalFloat(OFS_PARM6),
  );
}

/**
 * drawfill #323 (pos, size, rgb, alpha)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawfill
 */
function pfClDrawfill(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const size = prGlobalVector(OFS_PARM1);
  csqcDraw.drawFillEx(
    pos[0],
    pos[1],
    size[0],
    size[1],
    prGlobalVector(OFS_PARM2),
    prGlobalFloat(OFS_PARM3),
  );
}

/**
 * drawsetcliparea #324 (x, y, width, height)
 * @see Ironwail Quake/pr_cmds.c PF_cl_drawsetclip
 */
function pfClDrawsetcliparea(): void {
  csqcDraw.drawSetClipRect(
    prGlobalFloat(OFS_PARM0),
    prGlobalFloat(OFS_PARM1),
    prGlobalFloat(OFS_PARM2),
    prGlobalFloat(OFS_PARM3),
  );
}

/**
 * iscachedpic #316
 * @see Ironwail Quake/pr_cmds.c PF_cl_iscachedpic
 */
function pfClIscachedpic(): void {
  const pic = csqcDraw.drawCachePicQC(
    prGlobalString(OFS_PARM0),
    PICFLAG_NOLOAD,
  );
  prSetGlobalFloat(OFS_RETURN, pic !== null ? 1 : 0);
}

/**
 * precache_pic #317 (name, flags): the name, or null if it can't block
 * @see Ironwail Quake/pr_cmds.c PF_cl_precachepic
 */
function pfClPrecachePic(): void {
  const flags = qcvm.prArgc > 1 ? prGlobalFloat(OFS_PARM1) >>> 0 : 0;
  const name = prGlobalInt(OFS_PARM0);
  const pic = csqcDraw.drawCachePicQC(prGlobalString(OFS_PARM0), flags);
  prSetGlobalInt(
    OFS_RETURN,
    pic === null && (flags & PICFLAG_BLOCK) !== 0 ? 0 : name,
  );
}

/**
 * drawgetimagesize #318
 * @see Ironwail Quake/pr_cmds.c PF_cl_getimagesize
 */
function pfClDrawgetimagesize(): void {
  const pic = csqcPic(OFS_PARM0);
  const ret = prGlobalVector(OFS_RETURN);
  ret[0] = pic !== null ? pic.width : 0;
  ret[1] = pic !== null ? pic.height : 0;
  ret[2] = 0;
}

/**
 * freepic #319. Deviation: nothing is freed; the picture cache is cleared
 * with the program.
 * @see FTEQW engine/client/pr_csqc.c PF_cs_freepic
 */
function pfClFreepic(): void {}

/** The draw builtins' rows of the client's builtin table */
export const csqcDrawRows: [string, Builtin, number][] = [
  ["iscachedpic", pfClIscachedpic, 316],
  ["precache_pic", pfClPrecachePic, 317],
  ["drawgetimagesize", pfClDrawgetimagesize, 318],
  ["freepic", pfClFreepic, 319],
  ["drawcharacter", csqcDrawFlagged(pfClDrawcharacter, 6, OFS_PARM5), 320],
  ["drawrawstring", csqcDrawFlagged(pfClDrawrawstring, 6, OFS_PARM5), 321],
  ["drawpic", csqcDrawFlagged(pfClDrawpic, 6, OFS_PARM5), 322],
  ["drawfill", csqcDrawFlagged(pfClDrawfill, 5, OFS_PARM4), 323],
  ["drawsetcliparea", pfClDrawsetcliparea, 324],
  ["drawresetcliparea", () => csqcDraw.drawResetClipping(), 325],
  ["drawstring", csqcDrawFlagged(pfClDrawstring, 6, OFS_PARM5), 326],
  ["stringwidth", pfClStringwidth, 327],
  ["drawsubpic", csqcDrawFlagged(pfClDrawsubpic, 8, OFS_PARM7), 328],
];
