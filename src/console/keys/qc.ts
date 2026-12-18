/**
 * The key numbers a client program sees: DarkPlaces' codes, which
 * Quakespasm-Spiked uses for CSQC and MenuQC, against Icaro's `K_*` numbers
 * (Quakespasm's). Both tables are built once.
 *
 * Origin: Quakespasm-Spiked Quake/keys.c
 *
 * @module
 */

import {
  K_ABUTTON,
  K_ALT,
  K_AUX1,
  K_AUX32,
  K_BACKSPACE,
  K_BBUTTON,
  K_CAPSLOCK,
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_F1,
  K_HOME,
  K_INS,
  K_JOY1,
  K_JOY4,
  K_KP_5,
  K_KP_DEL,
  K_KP_DOWNARROW,
  K_KP_END,
  K_KP_ENTER,
  K_KP_HOME,
  K_KP_INS,
  K_KP_LEFTARROW,
  K_KP_MINUS,
  K_KP_PGDN,
  K_KP_PGUP,
  K_KP_PLUS,
  K_KP_RIGHTARROW,
  K_KP_SLASH,
  K_KP_STAR,
  K_KP_UPARROW,
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_NUMLOCK,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SCROLLLOCK,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  KEY_COUNT,
} from "../../platform/key_codes.ts";

/** Native keys of Icaro with a code of their own, by that code */
const nativeToQC = new Map<number, number>();
const qcToNative = new Map<number, number>();

function pair(native: number, qc: number): void {
  nativeToQC.set(native, qc);
  qcToNative.set(qc, native);
}

pair(K_TAB, 9);
pair(K_ENTER, 13);
pair(K_ESCAPE, 27);
pair(K_SPACE, 32);
pair(K_BACKSPACE, 127);
pair(K_UPARROW, 128);
pair(K_DOWNARROW, 129);
pair(K_LEFTARROW, 130);
pair(K_RIGHTARROW, 131);
pair(K_ALT, 132);
pair(K_CTRL, 133);
pair(K_SHIFT, 134);
for (let i = 0; i < 12; i++) pair(K_F1 + i, 135 + i); // K_F1 to K_F12
pair(K_INS, 147);
pair(K_DEL, 148);
pair(K_PGDN, 149);
pair(K_PGUP, 150);
pair(K_HOME, 151);
pair(K_END, 152);
pair(K_PAUSE, 153);
pair(K_NUMLOCK, 154); // Quakespasm-Spiked's K_KP_NUMLOCK
pair(K_CAPSLOCK, 155);
pair(K_SCROLLLOCK, 156);
pair(K_KP_INS, 157);
pair(K_KP_END, 158);
pair(K_KP_DOWNARROW, 159);
pair(K_KP_PGDN, 160);
pair(K_KP_LEFTARROW, 161);
pair(K_KP_5, 162);
pair(K_KP_RIGHTARROW, 163);
pair(K_KP_HOME, 164);
pair(K_KP_UPARROW, 165);
pair(K_KP_PGUP, 166);
pair(K_KP_DEL, 167);
pair(K_KP_SLASH, 168);
pair(K_KP_STAR, 169);
pair(K_KP_MINUS, 170);
pair(K_KP_PLUS, 171);
pair(K_KP_ENTER, 172);
pair(K_PRINTSCREEN, 174);
pair(K_MOUSE1, 512);
pair(K_MOUSE2, 513);
pair(K_MOUSE3, 514);
pair(K_MWHEELUP, 515);
pair(K_MWHEELDOWN, 516);
pair(K_MOUSE4, 517);
pair(K_MOUSE5, 518);
for (let i = 0; i <= K_JOY4 - K_JOY1; i++) pair(K_JOY1 + i, 768 + i);
for (let i = 0; i <= K_AUX32 - K_AUX1; i++) pair(K_AUX1 + i, 784 + i);
pair(K_LTHUMB, 822);
pair(K_RTHUMB, 823);
pair(K_LSHOULDER, 824);
pair(K_RSHOULDER, 825);
pair(K_ABUTTON, 826);
pair(K_BBUTTON, 827);
pair(K_XBUTTON, 828);
pair(K_YBUTTON, 829);
pair(K_LTRIGGER, 830);
pair(K_RTRIGGER, 831);

/**
 * The program's number for one of Icaro's keys: ASCII as it is, a named key
 * its DarkPlaces code, and any other the negative of its own number.
 * @see Quakespasm-Spiked Quake/keys.c Key_NativeToQC
 */
export function keyNativeToQC(code: number): number {
  const qc = nativeToQC.get(code);
  if (qc !== undefined) return qc;
  // ascii chars are mapped as they are, and others are not offered to QC
  if (code >= 0 && code < 127) return code;
  return -code;
}

/**
 * Icaro's key for a program's number, or -1 for none.
 * @see Quakespasm-Spiked Quake/keys.c Key_QCToNative
 */
export function keyQCToNative(code: number): number {
  const native = qcToNative.get(code);
  if (native !== undefined) return native;
  if (code >= 0 && code < 127) return code;
  // a negative number is a native key the program had no code for
  if (code < 0 && -code < KEY_COUNT) return -code;
  return -1;
}
