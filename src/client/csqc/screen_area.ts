// Origin: Icaro
// What a client program can know about the screen its HUD shares: the part clear
// of a phone's notch, rounded corners and home indicator, and the part the touch
// controls' top buttons cover. Not in any reference engine, whose screens have
// neither. All of it is in QuakeC globals found by name, as `cltime` is, so a
// program that declares none of them is not touched (docs/wiki/quakec.md):
//
//   vector screen_safe_min, screen_safe_max;   // nothing hides what is inside
//   vector screen_touch_min, screen_touch_max; // the top buttons; equal with none
//   float  screen_message_top;                 // written by the program: the
//                                              // engine's messages start below
//
// They are in the units of the canvas the program draws on, and are set again
// before every drawing call: the phone turns, and the buttons come and go.

import { conState } from "../../console/console_state.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import { vid } from "../../platform/vid_state.ts";
import { edFindGlobal } from "../../vm/edict.ts";
import { DEF_SAVEGLOBAL, ev_float, ev_vector } from "../../vm/opcodes.ts";
import { qcvm } from "../../vm/progs_state.ts";
import { csqcDraw } from "./draw_calls.ts";

/** The globals' offsets in the loaded program, -1 for one it doesn't have */
const ofs = {
  safeMin: -1,
  safeMax: -1,
  touchMin: -1,
  touchMax: -1,
  messageTop: -1,
};

function globalOfs(name: string, type: number): number {
  const g = edFindGlobal(name);
  return g !== null && (g.type & ~DEF_SAVEGLOBAL) === type ? g.ofs : -1;
}

/** Finds the globals in the program just loaded, whose VM is active. */
export function csqcAreaLoad(): void {
  ofs.safeMin = globalOfs("screen_safe_min", ev_vector);
  ofs.safeMax = globalOfs("screen_safe_max", ev_vector);
  ofs.touchMin = globalOfs("screen_touch_min", ev_vector);
  ofs.touchMax = globalOfs("screen_touch_max", ev_vector);
  ofs.messageTop = globalOfs("screen_message_top", ev_float);
}

/** The program is gone: its globals, and the room it kept for its HUD. */
export function csqcAreaClear(): void {
  ofs.safeMin =
    ofs.safeMax =
    ofs.touchMin =
    ofs.touchMax =
    ofs.messageTop =
      -1;
  conState.conHudTop = 0;
}

function setXY(at: number, x: number, y: number): void {
  if (at < 0) return;
  const globals = qcvm.prGlobalsFloat;
  globals[at] = x;
  globals[at + 1] = y;
  globals[at + 2] = 0;
}

/** Before a drawing call: the program's VM is active and its canvas set. */
export function csqcAreaSet(): void {
  const w = csqcDraw.drawGetVirtualWidth();
  const h = csqcDraw.drawGetVirtualHeight();
  const x = vid.width > 0 ? w / vid.width : 1; // canvas units in a CSS pixel
  const y = vid.height > 0 ? h / vid.height : 1;
  const s = touchArea;
  setXY(ofs.safeMin, s.insetLeft * x, s.insetTop * y);
  setXY(ofs.safeMax, w - s.insetRight * x, h - s.insetBottom * y);
  setXY(ofs.touchMin, s.barLeft * x, s.barTop * y);
  setXY(ofs.touchMax, s.barRight * x, s.barBottom * y);
  if (ofs.messageTop >= 0) qcvm.prGlobalsFloat[ofs.messageTop] = 0;
}

/** After a drawing call: keeps the messages below what the program asked. */
export function csqcAreaTake(): void {
  if (ofs.messageTop < 0) return;
  const h = csqcDraw.drawGetVirtualHeight();
  conState.conHudTop = h > 0 ?
    qcvm.prGlobalsFloat[ofs.messageTop] * vid.height / h :
    0;
}
