/// <reference lib="dom" />
// Origin: WinQuake/cl_demo.c; QuakeSpasm Quake/cl_demo.c; Quakespasm-Spiked Quake/cl_demo.c
// demo recording and playback

import {
  MAX_CL_BASE_STATS,
  MAX_CL_STATS,
  MAX_LIGHTSTYLES,
  MAX_MSGLEN,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
} from "../../sim/limits.ts";
import { conPrintf } from "../../console/print.ts";
import {
  msgWriteByte,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../../net/msg_write.ts";
import { SizeBuf, szAlloc, szClear } from "../../net/sizebuf.ts";
import { comDefaultExtension } from "../../fs/path.ts";
import { cmdArgc, cmdArgv, cmdExecuteString } from "../../console/cmd.ts";
import {
  PROTOCOL_ICARO,
  svc_disconnect,
  svc_lightstyle,
  svc_nop,
  svc_setview,
  svc_signonnum,
  svc_stufftext,
  svc_updatecolors,
  svc_updatefrags,
  svc_updatename,
  svc_updatestat,
} from "../../net/protocol/protocol_defs.ts";
import { qFormatFloat } from "../../vm/qc_sprintf.ts";
import { vectorCopy } from "../../sim/mathlib.ts";
import { cl, clLightstyle, cls } from "../session.ts";
import {
  ca_connected,
  ca_disconnected,
  SIGNONS,
} from "../../host/client_port.ts";
import { netGetMessage } from "../../net/driver.ts";
import { comEnsureFile, comFindFile } from "../../fs/game_files.ts";
import { udKeepDemo } from "../../platform/ports/userdata_port.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { clState } from "../client_state.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { msgState } from "../../net/msg_state.ts";
import { clientHostCalls } from "../host_calls.ts";

// DEMO CODE
//
// When a demo is playing back, all netSendMessage calls are skipped, and
// netGetMessage reads are read from the demo file.
//
// Whenever cl.time gets past the last received message, another message is
// read from the demo file.

// Web-only: clDemoFetchFile holds playback while a demo's map is fetched
let demoMsgstart = 0; // cls.demopos where the last message read began
let demoHolding = false;
let demoHoldid = 0; // bumped when playback starts or stops, so a late fetch can tell

// from ProQuake (QuakeSpasm cl_demo.c demo_head): the messages received before
// signon 2, to head a demo that record starts after connecting
/** @see QuakeSpasm Quake/cl_demo.c demo_head */
const demoHead: Uint8Array[] = [];

/**
 * Starts the signon again, forgetting the last one's messages.
 *
 * @see QuakeSpasm Quake/cl_demo.c CL_ClearSignons
 */
export function clClearSignons(): void {
  demoHead.length = 0;
  cls.signon = 0;
}

/**
 * Called when a demo file runs out, or the user starts a game
 * @see WinQuake/cl_demo.c CL_StopPlayback
 */
export function clStopPlayback(): void {
  demoHolding = false;
  demoHoldid++;

  if (!cls.demoplayback) {
    return;
  }

  cls.demoplayback = false;
  if (cls.demopaused === true) {
    cls.demopaused = false;
    cl.paused = 0;
  }

  cls.demofile = null;
  cls.demodata = null;
  cls.demopos = 0;
  cls.state = ca_disconnected;

  if (cls.timedemo) {
    clFinishTimeDemo();
  }
}

// clWriteDemoMessage
//
// Dumps the current net message, prefixed by the length and view angles

// Demo recording buffer state
let demoBuffer: Uint8Array | null = null;
let demoBufferPos = 0;
let demoName = "";

function demoBufferInit(name: string): void {
  demoBuffer = new Uint8Array(65536);
  demoBufferPos = 0;
  demoName = name;
}

// The DemoBuffer_ writers run only while recording, after DemoBuffer_Init (C
// writes to cls.demofile unchecked), so they read demoBuffer with `!`.
function demoBufferGrow(needed: number): void {
  if (demoBufferPos + needed <= demoBuffer!.length) return;

  let newSize = demoBuffer!.length;
  while (newSize < demoBufferPos + needed) {
    newSize *= 2;
  }

  const newBuf = new Uint8Array(newSize);
  newBuf.set(demoBuffer!);
  demoBuffer = newBuf;
}

function demoBufferWriteBytes(
  data: ArrayLike<number>,
  offset: number,
  length: number,
): void {
  demoBufferGrow(length);
  for (let i = 0; i < length; i++) {
    demoBuffer![demoBufferPos++] = data[offset + i];
  }
}

function demoBufferWriteString(str: string): void {
  demoBufferGrow(str.length);
  for (let i = 0; i < str.length; i++) {
    demoBuffer![demoBufferPos++] = str.charCodeAt(i);
  }
}

// One scratch word for demo playback (Golden Rule #4: no DataView per message)
const _demoReadView = new DataView(new ArrayBuffer(4));
const _demoReadBytes = new Uint8Array(_demoReadView.buffer);

/** Copies the 4 bytes of `data` at `pos` into the scratch view and returns it. */
function demoReadWord(data: Uint8Array, pos: number): DataView {
  _demoReadBytes[0] = data[pos];
  _demoReadBytes[1] = data[pos + 1];
  _demoReadBytes[2] = data[pos + 2];
  _demoReadBytes[3] = data[pos + 3];
  return _demoReadView;
}

const _demoWriteView = new DataView(new ArrayBuffer(16));
const _demoWriteBytes = new Uint8Array(_demoWriteView.buffer);

/** @see WinQuake/cl_demo.c CL_WriteDemoMessage */
function clWriteDemoMessage(
  data: Uint8Array = msgState.netMessage.data,
  size: number = msgState.netMessage.cursize,
): void {
  if (demoBuffer == null) {
    return;
  }

  // Write message length (4 bytes, little-endian)
  _demoWriteView.setInt32(0, size, true);

  // Write view angles (3x4 bytes, little-endian float)
  for (let i = 0; i < 3; i++) {
    _demoWriteView.setFloat32(4 + i * 4, cl.viewangles[i], true);
  }

  demoBufferWriteBytes(_demoWriteBytes, 0, 16);

  // Write message data
  demoBufferWriteBytes(data, 0, size);
}

/**
 * Handles recording and playback of demos, on top of NET_ code
 * @see WinQuake/cl_demo.c CL_GetMessage
 */
export function clGetMessage(): number {
  if (cls.demoplayback) {
    // Web-only: waiting for clDemoFetchFile
    if (demoHolding === true) {
      return 0;
    }

    // ericw -- demo pause support (QuakeSpasm). QuakeSpasm lets cl.time
    // run on and leaves clLerpPoint to pull it back to mtime[0]; this
    // port holds it here, as Ironwail's demospeed 0 does, by undoing the
    // advance clReadFromServer just made.
    if (cls.demopaused === true) {
      cl.time = cl.oldtime;
      return 0;
    }

    // decide if it is time to grab the next message
    if (cls.signon === SIGNONS) { // allways grab until fully connected
      if (cls.timedemo) {
        if (hostTiming.hostFramecount === cls.tdLastframe) {
          return 0; // allready read this frame's message
        }
        cls.tdLastframe = hostTiming.hostFramecount;
        // if this is the second frame, grab the real tdStarttime
        // so the bogus time on the first frame doesn't count
        if (hostTiming.hostFramecount === cls.tdStartframe + 1) {
          cls.tdStarttime = hostTiming.realtime;
        }
      } else if (/* cl.time > 0 && */ cl.time <= cl.mtime[0]) {
        return 0; // don't need another message yet
      }
    }

    // get the next message from demo data
    demoMsgstart = cls.demopos;
    if (cls.demodata === null || cls.demopos >= cls.demodata.length) {
      clStopPlayback();
      return 0;
    }

    // read message length (4 bytes, little-endian)
    if (cls.demopos + 4 > cls.demodata.length) {
      clStopPlayback();
      return 0;
    }

    const msgsize = demoReadWord(cls.demodata, cls.demopos).getInt32(0, true);
    cls.demopos += 4;

    // read view angles (3 floats = 12 bytes)
    vectorCopy(cl.mviewangles[0], cl.mviewangles[1]);
    for (let i = 0; i < 3; i++) {
      if (cls.demopos + 4 > cls.demodata.length) {
        clStopPlayback();
        return 0;
      }

      cl.mviewangles[0][i] = demoReadWord(cls.demodata, cls.demopos)
        .getFloat32(0, true);
      cls.demopos += 4;
    }

    // Deliberate deviation: id's C (and Ironwail) Sys_Error here, which
    // wipes the page; a bad demo is not worth that. A negative size (which
    // C doesn't check) is rejected too.
    if (msgsize > MAX_MSGLEN) {
      clientHostCalls.hostError("Demo message > MAX_MSGLEN");
    }
    if (msgsize < 0) {
      clientHostCalls.hostError(
        "Demo message size " + msgsize + " is negative",
      );
    }
    // Nothing below repoints netMessage before the copy (clStopPlayback
    // returns straight away)
    const msg = msgState.netMessage;
    msg.cursize = msgsize;

    // read message data
    if (cls.demopos + msg.cursize > cls.demodata.length) {
      clStopPlayback();
      return 0;
    }

    // Ensure netMessage.data is large enough
    if (!msg.data || msg.data.length < msg.cursize) {
      msg.data = new Uint8Array(MAX_MSGLEN);
    }

    for (let i = 0; i < msg.cursize; i++) {
      msg.data[i] = cls.demodata[cls.demopos + i];
    }
    cls.demopos += msg.cursize;

    return 1;
  }

  // Not playing back a demo - get from network
  let r;
  while (true) {
    r = netGetMessage(cls.netcon);
    if (r !== 1 && r !== 2) {
      return r;
    }
    // discard nop keepalive message
    if (
      msgState.netMessage.cursize === 1 &&
      msgState.netMessage.data[0] === svc_nop
    ) {
      conPrintf("<-- server to client keepalive\n");
    } else {
      break;
    }
  }

  if (cls.demorecording === true) {
    clWriteDemoMessage();
  }
  if (cls.signon < 2) {
    const msg = msgState.netMessage;
    demoHead.push(msg.data.slice(0, msg.cursize));
  }
  return r;
}

/**
 * Web-only (the lazy map fetch in clParseServerInfo): holds demo playback at
 * the message being parsed until the files have been fetched, then reads that
 * message again. A failed fetch ends playback and the demo loop, as id's
 * Host_Error does for a model that isn't there.
 */
export function clDemoFetchFile(filenames: string[]): void {
  cls.demopos = demoMsgstart;
  demoHolding = true;
  const id = ++demoHoldid;
  Promise.all(
    filenames.map((name) => comEnsureFile(name).catch(() => false)),
  ).then((found) => {
    const success = !found.includes(false);
    if (success !== true) {
      conPrintf("Couldn't fetch %s\n", filenames[found.indexOf(false)]);
    }
    if (id !== demoHoldid) {
      return; // playback stopped or restarted meanwhile
    }

    demoHolding = false;
    if (success !== true) {
      cls.demonum = -1;
      clState.clDisconnect();
    } else if (cls.timedemo) {
      // the hold doesn't count: start timing again from here
      cls.tdStartframe = hostTiming.hostFramecount;
      cls.tdLastframe = -1;
    }
  });
}

/**
 * stop recording a demo
 * @see WinQuake/cl_demo.c CL_Stop_f
 */
export function clStopF(ctx: CmdExecutionContext): void {
  if (ctx.source !== srcCommand) {
    return;
  }

  clStopRecording();
}

/**
 * Ends the demo being recorded (CL_Stop_f without its source check), for
 * clDisconnect and `stop`.
 * @see WinQuake/cl_demo.c CL_Stop_f
 */
export function clStopRecording(): void {
  if (cls.demorecording === false) {
    conPrintf("Not recording a demo.\n");
    return;
  }

  // write a disconnect message to the demo file
  szClear(msgState.netMessage);
  msgWriteByte(msgState.netMessage, svc_disconnect);
  clWriteDemoMessage();

  // download the demo file
  if (demoBuffer != null && demoBufferPos > 0) {
    const data = demoBuffer.slice(0, demoBufferPos);
    // web-only: also keep it in memory, so playdemo finds it, and in the
    // browser's storage for the Game data panel
    // (src/platform/browser/userdata.ts)
    udKeepDemo(demoName, data);
    const blob = new Blob([data], {
      type: "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = demoName;
    a.click();
    URL.revokeObjectURL(url);
  }

  // finish up
  demoBuffer = null;
  demoBufferPos = 0;
  cls.demofile = null;
  cls.demorecording = false;
  cls.demowaiting = false;
  conPrintf("Completed demo\n");
}

/** record <demoname> <map> [cd track] */
/** Room left in a state message for the longest entry, a string stat */
const STATE_ENTRY_ROOM = 2100;
let stateMsg: SizeBuf | null = null;

/** Writes the state message out if it is nearly full, or if `all` */
function clFlushStateMessage(sb: SizeBuf, all: boolean): void {
  if (!all && sb.cursize <= sb.maxsize - STATE_ENTRY_ROOM) return;
  clWriteDemoMessage(sb.data, sb.cursize);
  szClear(sb);
}

/**
 * Heads a demo started mid-game: the signon messages as received, then what
 * has changed since: names, frags, colors, light styles, stats and the view.
 * Fog and skybox changes since the signon are lost, as in QuakeSpasm. The
 * stats past 31, which a server sends only when they change, are
 * Quakespasm-Spiked's (CL_Record_Spawn).
 *
 * @see QuakeSpasm Quake/cl_demo.c CL_Record_f
 */
function clWriteConnectedState(): void {
  for (let i = 0; i < demoHead.length; i++) {
    clWriteDemoMessage(demoHead[i], demoHead[i].length);
  }

  if (stateMsg === null) {
    stateMsg = new SizeBuf();
    szAlloc(stateMsg, MAX_MSGLEN);
  }
  const sb = stateMsg;
  szClear(sb);

  for (let i = 0; i < cl.maxclients; i++) {
    msgWriteByte(sb, svc_updatename);
    msgWriteByte(sb, i);
    msgWriteString(sb, cl.scores[i].name);
    msgWriteByte(sb, svc_updatefrags);
    msgWriteByte(sb, i);
    msgWriteShort(sb, cl.scores[i].frags);
    msgWriteByte(sb, svc_updatecolors);
    msgWriteByte(sb, i);
    msgWriteByte(sb, cl.scores[i].colors);
    clFlushStateMessage(sb, false);
  }

  for (let i = 0; i < clLightstyle.length; i++) {
    if (i >= MAX_LIGHTSTYLES && clLightstyle[i].map === "") continue;
    msgWriteByte(sb, svc_lightstyle);
    msgWriteByte(sb, i);
    msgWriteString(sb, clLightstyle[i].map);
    clFlushStateMessage(sb, false);
  }

  const counts = [
    STAT_TOTALSECRETS,
    STAT_TOTALMONSTERS,
    STAT_SECRETS,
    STAT_MONSTERS,
  ];
  for (const stat of counts) {
    msgWriteByte(sb, svc_updatestat);
    msgWriteByte(sb, stat);
    msgWriteLong(sb, cl.stats[stat]);
  }

  for (let i = MAX_CL_BASE_STATS; i < MAX_CL_STATS; i++) {
    const value = cl.statsf[i];
    if (value !== 0) {
      if (value === Math.trunc(value)) {
        msgWriteByte(sb, svc_updatestat);
        msgWriteByte(sb, i);
        msgWriteLong(sb, cl.stats[i]);
      } else {
        msgWriteByte(sb, svc_stufftext);
        msgWriteString(
          sb,
          "//st " + i + " " + qFormatFloat("g", 0, -1, -1, value) + "\n",
        );
      }
    }
    if (cl.statss[i] !== "") {
      msgWriteByte(sb, svc_stufftext);
      // no quote or newline may end the line early
      const s = cl.statss[i].replace(/["\r\n]/g, "'");
      msgWriteString(sb, "//sts " + i + ' "' + s + '"\n');
    }
    clFlushStateMessage(sb, false);
  }

  // the player first, as the server sends it, then a camera (Icaro: the
  // client takes the first svc_setview for its own player)
  if (cl.playerentity !== 0 && cl.playerentity !== cl.viewentity) {
    msgWriteByte(sb, svc_setview);
    msgWriteShort(sb, cl.playerentity);
  }
  msgWriteByte(sb, svc_setview);
  msgWriteShort(sb, cl.viewentity);

  msgWriteByte(sb, svc_signonnum);
  msgWriteByte(sb, 3);
  clFlushStateMessage(sb, true);
}

/** @see WinQuake/cl_demo.c CL_Record_f */
export function clRecordF(ctx: CmdExecutionContext): void {
  if (ctx.source !== srcCommand) {
    return;
  }

  if (cls.demoplayback) {
    conPrintf("Can't record during demo playback\n");
    return;
  }

  if (cls.demorecording) {
    clStopRecording();
  }

  const c = cmdArgc();
  if (c !== 2 && c !== 3 && c !== 4) {
    conPrintf("record <demoname> [<map> [cd track]]\n");
    return;
  }

  if (cmdArgv(1).indexOf("..") !== -1) {
    conPrintf("Relative pathnames are not allowed.\n");
    return;
  }

  const connected = c === 2 && cls.state === ca_connected;
  if (connected && cls.signon < 2) {
    conPrintf("Can't record - try again when connected\n");
    return;
  }

  // write the forced cd track number, or -1
  let track;
  if (c === 4) {
    track = parseInt(cmdArgv(3));
    conPrintf("Forcing CD track to %i\n", track);
  } else {
    track = -1;
  }

  const name = comDefaultExtension(cmdArgv(1), ".dem");

  // start the map up
  if (c > 2) {
    const map = cmdArgv(2); // the next command replaces argv
    // Deviation: in WinQuake, Host_Map_f has disconnected by the time the
    // recording starts. Here `map` may fetch its file first and disconnect
    // only when it runs again, which would end the recording: leave now.
    cmdExecuteString("disconnect", srcCommand);
    cmdExecuteString("map " + map, srcCommand);
  }

  conPrintf("recording to %s.\n", name);

  // Create in-memory buffer for demo data
  demoBufferInit(name);

  cls.forcetrack = track;

  // Write forced track header (text line)
  demoBufferWriteString(String(cls.forcetrack) + "\n");

  cls.demofile = true; // flag that recording is active (checked by clWriteDemoMessage)
  cls.demorecording = true;

  if (connected) {
    clWriteConnectedState();
    // Icaro's packet entities are deltas from frames the demo doesn't hold:
    // ask for a full update (QW's cls.demowaiting)
    cls.demowaiting = cl.protocol === PROTOCOL_ICARO;
  }
}

/**
 * play [demoname]
 * @see WinQuake/cl_demo.c CL_PlayDemo_f
 */
export function clPlayDemoF(ctx: CmdExecutionContext): void {
  if (ctx.source !== srcCommand) {
    return;
  }

  if (cmdArgc() !== 2) {
    conPrintf("play <demoname> : plays a demo\n");
    return;
  }

  // disconnect from server
  clState.clDisconnect();

  // open the demo file
  let name = cmdArgv(1);
  name = comDefaultExtension(name, ".dem");

  conPrintf("Playing demo from %s.\n", name);

  const result = comFindFile(name);
  if (result === null) {
    conPrintf("ERROR: couldn't open %s.\n", name);
    cls.demonum = -1;
    return;
  }

  // Copy to standalone ArrayBuffer (comFindFile returns a view into PAK)
  const buf = new ArrayBuffer(result.size);
  new Uint8Array(buf).set(result.data);
  clPlayDemoFromData(buf);
}

/** Play a demo from an ArrayBuffer (browser-specific entry point) */
export function clPlayDemoFromData(data: ArrayBuffer): void {
  clState.clDisconnect();
  demoHolding = false;
  demoHoldid++;

  cls.demodata = new Uint8Array(data);
  cls.demopos = 0;

  cls.demoplayback = true;
  cls.demopaused = false;
  cls.state = ca_connected;
  cls.forcetrack = 0;

  // Parse force track from first line
  let neg = false;
  while (cls.demopos < cls.demodata.length) {
    const c = cls.demodata[cls.demopos++];
    if (c === 0x0A) break; // '\n'
    if (c === 0x2D) { // '-'
      neg = true;
    } else {
      cls.forcetrack = cls.forcetrack * 10 + (c - 0x30); // c - '0'
    }
  }

  if (neg) {
    cls.forcetrack = -cls.forcetrack;
  }

  conPrintf("Playing demo (forcetrack %i)\n", cls.forcetrack);
}

/** @see WinQuake/cl_demo.c CL_FinishTimeDemo */
function clFinishTimeDemo() {
  cls.timedemo = false;

  // the first frame didn't count
  const frames = (hostTiming.hostFramecount - cls.tdStartframe) - 1;
  let time = hostTiming.realtime - cls.tdStarttime;
  if (time === 0) {
    time = 1;
  }
  conPrintf(
    "%i frames %5.1f seconds %5.1f fps\n",
    frames,
    time,
    frames / time,
  );
}

/**
 * timedemo [demoname]
 * @see WinQuake/cl_demo.c CL_TimeDemo_f
 */
export function clTimeDemoF(ctx: CmdExecutionContext): void {
  if (ctx.source !== srcCommand) {
    return;
  }

  if (cmdArgc() !== 2) {
    conPrintf("timedemo <demoname> : gets demo speeds\n");
    return;
  }

  clPlayDemoF(ctx);
  // QuakeSpasm, Ironwail: nothing to time if the demo did not open. WinQuake
  // set the flag anyway, which left it on.
  if (cls.demoplayback === false) {
    return;
  }

  // cls.tdStarttime will be grabbed at the second frame of the demo, so
  // all the loading time doesn't get counted

  cls.timedemo = true;
  cls.tdStartframe = hostTiming.hostFramecount;
  cls.tdLastframe = -1; // get a new message this frame
}
