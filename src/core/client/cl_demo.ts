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
} from "../common/engine_defs.ts";
import {
  Con_Printf,
  MSG_WriteByte,
  MSG_WriteLong,
  MSG_WriteShort,
  MSG_WriteString,
  sizebuf_t,
  SZ_Alloc,
  SZ_Clear,
} from "../common/common.ts";
import { COM_DefaultExtension } from "../common/path.ts";
import {
  Cmd_Argc,
  Cmd_Argv,
  Cmd_ExecuteString,
  src_command,
} from "../console/cmd.ts";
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
} from "../common/protocol_defs.ts";
import { Q_FormatFloat } from "../progs/pr_sprintf.ts";
import { VectorCopy } from "../common/mathlib.ts";
import {
  ca_connected,
  ca_disconnected,
  cl,
  cl_lightstyle,
  cls,
  SIGNONS,
} from "./client.ts";
import { Host_Error } from "../host/host.ts";
import { NET_GetMessage } from "../net/net_main.ts";
import { COM_EnsureFile, COM_FindFile } from "../pak/pak.ts";
import { UD_KeepDemo } from "../../platform/ports/userdata_port.ts";
import { host_timing } from "../host/host_state.ts";
import { cl_state } from "./cl_state.ts";
import { cmd_state } from "../console/cmd_state.ts";
import { msg_state } from "../common/msg_state.ts";

// DEMO CODE
//
// When a demo is playing back, all NET_SendMessages are skipped, and
// NET_GetMessages are read from the demo file.
//
// Whenever cl.time gets past the last received message, another message is
// read from the demo file.

// Web-only: CL_DemoFetchFile holds playback while a demo's map is fetched
let demo_msgstart = 0; // cls.demopos where the last message read began
let demo_holding = false;
let demo_holdid = 0; // bumped when playback starts or stops, so a late fetch can tell

// from ProQuake (QuakeSpasm cl_demo.c demo_head): the messages received before
// signon 2, to head a demo that record starts after connecting
const demo_head: Uint8Array[] = [];

/**
 * Starts the signon again, forgetting the last one's messages.
 *
 * @see QuakeSpasm Quake/cl_demo.c CL_ClearSignons
 */
export function CL_ClearSignons(): void {
  demo_head.length = 0;
  cls.signon = 0;
}

/** Called when a demo file runs out, or the user starts a game */
export function CL_StopPlayback(): void {
  demo_holding = false;
  demo_holdid++;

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
    CL_FinishTimeDemo();
  }
}

// CL_WriteDemoMessage
//
// Dumps the current net message, prefixed by the length and view angles

// Demo recording buffer state
let demo_buffer: Uint8Array | null = null;
let demo_buffer_pos = 0;
let demo_name = "";

function DemoBuffer_Init(name: string): void {
  demo_buffer = new Uint8Array(65536);
  demo_buffer_pos = 0;
  demo_name = name;
}

// The DemoBuffer_ writers run only while recording, after DemoBuffer_Init (C
// writes to cls.demofile unchecked), so they read demo_buffer with `!`.
function DemoBuffer_Grow(needed: number): void {
  if (demo_buffer_pos + needed <= demo_buffer!.length) return;

  let newSize = demo_buffer!.length;
  while (newSize < demo_buffer_pos + needed) {
    newSize *= 2;
  }

  const newBuf = new Uint8Array(newSize);
  newBuf.set(demo_buffer!);
  demo_buffer = newBuf;
}

function DemoBuffer_WriteBytes(
  data: ArrayLike<number>,
  offset: number,
  length: number,
): void {
  DemoBuffer_Grow(length);
  for (let i = 0; i < length; i++) {
    demo_buffer![demo_buffer_pos++] = data[offset + i];
  }
}

function DemoBuffer_WriteString(str: string): void {
  DemoBuffer_Grow(str.length);
  for (let i = 0; i < str.length; i++) {
    demo_buffer![demo_buffer_pos++] = str.charCodeAt(i);
  }
}

const _demoWriteView = new DataView(new ArrayBuffer(16));
const _demoWriteBytes = new Uint8Array(_demoWriteView.buffer);

export function CL_WriteDemoMessage(
  data: Uint8Array = msg_state.net_message.data,
  size: number = msg_state.net_message.cursize,
): void {
  if (demo_buffer == null) {
    return;
  }

  // Write message length (4 bytes, little-endian)
  _demoWriteView.setInt32(0, size, true);

  // Write view angles (3x4 bytes, little-endian float)
  for (let i = 0; i < 3; i++) {
    _demoWriteView.setFloat32(4 + i * 4, cl.viewangles[i], true);
  }

  DemoBuffer_WriteBytes(_demoWriteBytes, 0, 16);

  // Write message data
  DemoBuffer_WriteBytes(data, 0, size);
}

/** Handles recording and playback of demos, on top of NET_ code */
export function CL_GetMessage(): number {
  if (cls.demoplayback) {
    // Web-only: waiting for CL_DemoFetchFile
    if (demo_holding === true) {
      return 0;
    }

    // ericw -- demo pause support (QuakeSpasm). QuakeSpasm lets cl.time
    // run on and leaves CL_LerpPoint to pull it back to mtime[0]; this
    // port holds it here, as Ironwail's demospeed 0 does, by undoing the
    // advance CL_ReadFromServer just made.
    if (cls.demopaused === true) {
      cl.time = cl.oldtime;
      return 0;
    }

    // decide if it is time to grab the next message
    if (cls.signon === SIGNONS) { // allways grab until fully connected
      if (cls.timedemo) {
        if (host_timing.host_framecount === cls.td_lastframe) {
          return 0; // allready read this frame's message
        }
        cls.td_lastframe = host_timing.host_framecount;
        // if this is the second frame, grab the real td_starttime
        // so the bogus time on the first frame doesn't count
        if (host_timing.host_framecount === cls.td_startframe + 1) {
          cls.td_starttime = host_timing.realtime;
        }
      } else if (/* cl.time > 0 && */ cl.time <= cl.mtime[0]) {
        return 0; // don't need another message yet
      }
    }

    // get the next message from demo data
    demo_msgstart = cls.demopos;
    if (cls.demodata === null || cls.demopos >= cls.demodata.length) {
      CL_StopPlayback();
      return 0;
    }

    // read message length (4 bytes, little-endian)
    if (cls.demopos + 4 > cls.demodata.length) {
      CL_StopPlayback();
      return 0;
    }

    const view = new DataView(
      cls.demodata.buffer,
      cls.demodata.byteOffset + cls.demopos,
      4,
    );
    const msgsize = view.getInt32(0, true); // little-endian
    cls.demopos += 4;

    // read view angles (3 floats = 12 bytes)
    VectorCopy(cl.mviewangles[0], cl.mviewangles[1]);
    for (let i = 0; i < 3; i++) {
      if (cls.demopos + 4 > cls.demodata.length) {
        CL_StopPlayback();
        return 0;
      }

      const fview = new DataView(
        cls.demodata.buffer,
        cls.demodata.byteOffset + cls.demopos,
        4,
      );
      cl.mviewangles[0][i] = fview.getFloat32(0, true);
      cls.demopos += 4;
    }

    // Deliberate deviation: id's C (and Ironwail) Sys_Error here, which
    // wipes the page; a bad demo is not worth that. A negative size (which
    // C doesn't check) is rejected too.
    if (msgsize > MAX_MSGLEN) {
      Host_Error("Demo message > MAX_MSGLEN");
    }
    if (msgsize < 0) {
      Host_Error("Demo message size " + msgsize + " is negative");
    }
    // Nothing below repoints net_message before the copy (CL_StopPlayback
    // returns straight away)
    const msg = msg_state.net_message;
    msg.cursize = msgsize;

    // read message data
    if (cls.demopos + msg.cursize > cls.demodata.length) {
      CL_StopPlayback();
      return 0;
    }

    // Ensure net_message.data is large enough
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
    r = NET_GetMessage(cls.netcon);
    if (r !== 1 && r !== 2) {
      return r;
    }
    // discard nop keepalive message
    if (
      msg_state.net_message.cursize === 1 &&
      msg_state.net_message.data[0] === svc_nop
    ) {
      Con_Printf("<-- server to client keepalive\n");
    } else {
      break;
    }
  }

  if (cls.demorecording === true) {
    CL_WriteDemoMessage();
  }
  if (cls.signon < 2) {
    const msg = msg_state.net_message;
    demo_head.push(msg.data.slice(0, msg.cursize));
  }
  return r;
}

/**
 * Web-only (the lazy map fetch in CL_ParseServerInfo): holds demo playback at
 * the message being parsed until filename has been fetched, then reads that
 * message again. A failed fetch ends playback and the demo loop, as id's
 * Host_Error does for a model that isn't there.
 */
export function CL_DemoFetchFile(filename: string): void {
  cls.demopos = demo_msgstart;
  demo_holding = true;
  const id = ++demo_holdid;
  COM_EnsureFile(filename).catch(() => false).then((success) => {
    if (success !== true) {
      Con_Printf("Couldn't fetch %s\n", filename);
    }
    if (id !== demo_holdid) {
      return; // playback stopped or restarted meanwhile
    }

    demo_holding = false;
    if (success !== true) {
      cls.demonum = -1;
      cl_state.CL_Disconnect();
    } else if (cls.timedemo) {
      // the hold doesn't count: start timing again from here
      cls.td_startframe = host_timing.host_framecount;
      cls.td_lastframe = -1;
    }
  });
}

/** stop recording a demo */
export function CL_Stop_f(): void {
  if (cmd_state.cmd_source !== src_command) {
    return;
  }

  if (cls.demorecording === false) {
    Con_Printf("Not recording a demo.\n");
    return;
  }

  // write a disconnect message to the demo file
  SZ_Clear(msg_state.net_message);
  MSG_WriteByte(msg_state.net_message, svc_disconnect);
  CL_WriteDemoMessage();

  // download the demo file
  if (demo_buffer != null && demo_buffer_pos > 0) {
    const data = demo_buffer.slice(0, demo_buffer_pos);
    // web-only: also keep it in memory, so playdemo finds it, and in the
    // browser's storage for the Game data panel
    // (src/platform/browser/userdata.ts)
    UD_KeepDemo(demo_name, data);
    const blob = new Blob([data], {
      type: "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = demo_name;
    a.click();
    URL.revokeObjectURL(url);
  }

  // finish up
  demo_buffer = null;
  demo_buffer_pos = 0;
  cls.demofile = null;
  cls.demorecording = false;
  cls.demowaiting = false;
  Con_Printf("Completed demo\n");
}

/** record <demoname> <map> [cd track] */
/** Room left in a state message for the longest entry, a string stat */
const STATE_ENTRY_ROOM = 2100;
let state_msg: sizebuf_t | null = null;

/** Writes the state message out if it is nearly full, or if `all` */
function CL_FlushStateMessage(sb: sizebuf_t, all: boolean): void {
  if (!all && sb.cursize <= sb.maxsize - STATE_ENTRY_ROOM) return;
  CL_WriteDemoMessage(sb.data, sb.cursize);
  SZ_Clear(sb);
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
function CL_WriteConnectedState(): void {
  for (let i = 0; i < demo_head.length; i++) {
    CL_WriteDemoMessage(demo_head[i], demo_head[i].length);
  }

  if (state_msg === null) {
    state_msg = new sizebuf_t();
    SZ_Alloc(state_msg, MAX_MSGLEN);
  }
  const sb = state_msg;
  SZ_Clear(sb);

  for (let i = 0; i < cl.maxclients; i++) {
    MSG_WriteByte(sb, svc_updatename);
    MSG_WriteByte(sb, i);
    MSG_WriteString(sb, cl.scores[i].name);
    MSG_WriteByte(sb, svc_updatefrags);
    MSG_WriteByte(sb, i);
    MSG_WriteShort(sb, cl.scores[i].frags);
    MSG_WriteByte(sb, svc_updatecolors);
    MSG_WriteByte(sb, i);
    MSG_WriteByte(sb, cl.scores[i].colors);
    CL_FlushStateMessage(sb, false);
  }

  for (let i = 0; i < cl_lightstyle.length; i++) {
    if (i >= MAX_LIGHTSTYLES && cl_lightstyle[i].map === "") continue;
    MSG_WriteByte(sb, svc_lightstyle);
    MSG_WriteByte(sb, i);
    MSG_WriteString(sb, cl_lightstyle[i].map);
    CL_FlushStateMessage(sb, false);
  }

  const counts = [
    STAT_TOTALSECRETS,
    STAT_TOTALMONSTERS,
    STAT_SECRETS,
    STAT_MONSTERS,
  ];
  for (const stat of counts) {
    MSG_WriteByte(sb, svc_updatestat);
    MSG_WriteByte(sb, stat);
    MSG_WriteLong(sb, cl.stats[stat]);
  }

  for (let i = MAX_CL_BASE_STATS; i < MAX_CL_STATS; i++) {
    const value = cl.statsf[i];
    if (value !== 0) {
      if (value === Math.trunc(value)) {
        MSG_WriteByte(sb, svc_updatestat);
        MSG_WriteByte(sb, i);
        MSG_WriteLong(sb, cl.stats[i]);
      } else {
        MSG_WriteByte(sb, svc_stufftext);
        MSG_WriteString(
          sb,
          "//st " + i + " " + Q_FormatFloat("g", 0, -1, -1, value) + "\n",
        );
      }
    }
    if (cl.statss[i] !== "") {
      MSG_WriteByte(sb, svc_stufftext);
      // no quote or newline may end the line early
      const s = cl.statss[i].replace(/["\r\n]/g, "'");
      MSG_WriteString(sb, "//sts " + i + ' "' + s + '"\n');
    }
    CL_FlushStateMessage(sb, false);
  }

  MSG_WriteByte(sb, svc_setview);
  MSG_WriteShort(sb, cl.viewentity);

  MSG_WriteByte(sb, svc_signonnum);
  MSG_WriteByte(sb, 3);
  CL_FlushStateMessage(sb, true);
}

export function CL_Record_f(): void {
  if (cmd_state.cmd_source !== src_command) {
    return;
  }

  if (cls.demoplayback) {
    Con_Printf("Can't record during demo playback\n");
    return;
  }

  if (cls.demorecording) {
    CL_Stop_f();
  }

  const c = Cmd_Argc();
  if (c !== 2 && c !== 3 && c !== 4) {
    Con_Printf("record <demoname> [<map> [cd track]]\n");
    return;
  }

  if (Cmd_Argv(1).indexOf("..") !== -1) {
    Con_Printf("Relative pathnames are not allowed.\n");
    return;
  }

  const connected = c === 2 && cls.state === ca_connected;
  if (connected && cls.signon < 2) {
    Con_Printf("Can't record - try again when connected\n");
    return;
  }

  // write the forced cd track number, or -1
  let track;
  if (c === 4) {
    track = parseInt(Cmd_Argv(3));
    Con_Printf("Forcing CD track to %i\n", track);
  } else {
    track = -1;
  }

  const name = COM_DefaultExtension(Cmd_Argv(1), ".dem");

  // start the map up
  if (c > 2) {
    Cmd_ExecuteString("map " + Cmd_Argv(2), src_command);
  }

  Con_Printf("recording to %s.\n", name);

  // Create in-memory buffer for demo data
  DemoBuffer_Init(name);

  cls.forcetrack = track;

  // Write forced track header (text line)
  DemoBuffer_WriteString(String(cls.forcetrack) + "\n");

  cls.demofile = true; // flag that recording is active (checked by CL_WriteDemoMessage)
  cls.demorecording = true;

  if (connected) {
    CL_WriteConnectedState();
    // Icaro's packet entities are deltas from frames the demo doesn't hold:
    // ask for a full update (QW's cls.demowaiting)
    cls.demowaiting = cl.protocol === PROTOCOL_ICARO;
  }
}

/** play [demoname] */
export function CL_PlayDemo_f(): void {
  if (cmd_state.cmd_source !== src_command) {
    return;
  }

  if (Cmd_Argc() !== 2) {
    Con_Printf("play <demoname> : plays a demo\n");
    return;
  }

  // disconnect from server
  cl_state.CL_Disconnect();

  // open the demo file
  let name = Cmd_Argv(1);
  name = COM_DefaultExtension(name, ".dem");

  Con_Printf("Playing demo from %s.\n", name);

  const result = COM_FindFile(name);
  if (result === null) {
    Con_Printf("ERROR: couldn't open %s.\n", name);
    cls.demonum = -1;
    return;
  }

  // Copy to standalone ArrayBuffer (COM_FindFile returns a view into PAK)
  const buf = new ArrayBuffer(result.size);
  new Uint8Array(buf).set(result.data);
  CL_PlayDemoFromData(buf);
}

/** Play a demo from an ArrayBuffer (browser-specific entry point) */
export function CL_PlayDemoFromData(data: ArrayBuffer): void {
  cl_state.CL_Disconnect();
  demo_holding = false;
  demo_holdid++;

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

  Con_Printf("Playing demo (forcetrack %i)\n", cls.forcetrack);
}

function CL_FinishTimeDemo() {
  cls.timedemo = false;

  // the first frame didn't count
  const frames = (host_timing.host_framecount - cls.td_startframe) - 1;
  let time = host_timing.realtime - cls.td_starttime;
  if (time === 0) {
    time = 1;
  }
  Con_Printf(
    "%i frames %5.1f seconds %5.1f fps\n",
    frames,
    time,
    frames / time,
  );
}

/** timedemo [demoname] */
export function CL_TimeDemo_f(): void {
  if (cmd_state.cmd_source !== src_command) {
    return;
  }

  if (Cmd_Argc() !== 2) {
    Con_Printf("timedemo <demoname> : gets demo speeds\n");
    return;
  }

  CL_PlayDemo_f();

  // cls.td_starttime will be grabbed at the second frame of the demo, so
  // all the loading time doesn't get counted

  cls.timedemo = true;
  cls.td_startframe = host_timing.host_framecount;
  cls.td_lastframe = -1; // get a new message this frame
}
