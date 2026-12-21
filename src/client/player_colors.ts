// Origin: Quakespasm-Spiked Quake/cl_main.c; Quakespasm-Spiked Quake/cvar.c
// Client. The player's colours as Quakespasm-Spiked keeps them: the saved
// QW-style userinfo cvars `topcolor` and `bottomcolor`, which replace
// NetQuake's `_cl_color`. `_cl_color` stays as a command so a vanilla config
// still sets them.

import { Cvar } from "../console/cvar_registry.ts";
import {
  cvarRegisterVariable,
  cvarSetCallback,
  cvarSetValue,
} from "../console/cvar.ts";
import { cmdAddCommand, cmdArgv } from "../console/cmd.ts";
import { colorValue } from "../console/player_args.ts";
import { msgWriteByte, msgWriteString } from "../net/msg_write.ts";
import { clc_stringcmd } from "../net/protocol/protocol_defs.ts";
import { ca_connected, SIGNONS } from "../host/client_port.ts";
import { cls } from "./session.ts";

// "" until set: the colours read as 0 (CL_PLColours_Parse)
export const cl_topcolor = new Cvar("topcolor", "", true);
export const cl_bottomcolor = new Cvar("bottomcolor", "", true);

/** A colour change waiting for the next packet (clSendPlayerColors) */
let colorsChanged = false;

/**
 * For loading vanilla configs: `_cl_color` sets both cvars.
 * @see Quakespasm-Spiked Quake/cl_main.c CL_LegacyColor_f
 */
function clLegacyColorF() {
  const col = colorValue(cmdArgv(1));
  cvarSetValue("topcolor", (col >> 4) & 0xf);
  cvarSetValue("bottomcolor", col & 0xf);
}

/**
 * QSS's CVAR_USERINFO hook: a colour change while connected goes to the
 * server as `color "<top>" "<bottom>"`. `color` asks for it too, changed or
 * not, as QSS's forwards itself. Deviation: QSS writes the line at once for
 * each cvar as well as forwarding `color`, so one `color` sends it three
 * times. Here it is sent once, ahead of the next packet, as the server limits
 * how often a guest may change colour.
 */
export function clQueuePlayerColors() {
  if (cls.state === ca_connected && cls.demoplayback === false) {
    colorsChanged = true;
  }
}

/**
 * Writes a waiting colour change to the server (clSendCmd, while connected).
 * A change during the signon waits for its end; the signon's own `color`
 * (signon reply 2) drops one made before it.
 */
export function clSendPlayerColors() {
  if (colorsChanged === false || cls.signon !== SIGNONS) return;
  colorsChanged = false;
  if (cls.state !== ca_connected || cls.demoplayback === true) return;
  msgWriteByte(cls.message, clc_stringcmd);
  msgWriteString(
    cls.message,
    'color "' + cl_topcolor.string + '" "' + cl_bottomcolor.string + '"\n',
  );
}

/** Drops a waiting colour change: the signon sends the colours itself. */
export function clClearPlayerColors() {
  colorsChanged = false;
}

/** @see Quakespasm-Spiked Quake/cl_main.c CL_Init */
export function clInitPlayerColors() {
  cvarRegisterVariable(cl_topcolor);
  cvarRegisterVariable(cl_bottomcolor);
  cvarSetCallback(cl_topcolor, clQueuePlayerColors);
  cvarSetCallback(cl_bottomcolor, clQueuePlayerColors);
  cmdAddCommand("_cl_color", clLegacyColorF);
}
