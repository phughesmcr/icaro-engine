// Ported from: WinQuake/server.h -- server structures and constants

import {
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_LIGHTSTYLES,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_SOUNDS,
  packet_entities_t,
} from "./quakedef.js";
import { sizebuf_t } from "../../core/common.js";
import type { edict_t } from "../../core/progs.js";
import type { model_t } from "../../core/mod_types.ts";
import type { qsocket_t } from "../../core/net.js";
import { PE_UPDATE_BACKUP } from "./protocol.js";
import "./progdefs.js";
import { PR_RegisterProfile } from "../../core/progs.js";
import { server_context } from "../../core/server_context.ts";
import { cvar_t } from "../../core/cvar.js";
import { SERVER_OK } from "../../platform/trust.ts";
import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import { HOSTHIDDEN_RegisterPort } from "../../platform/storage_port.ts";

// Server state enum

export const ss_loading = 0;
export const ss_active = 1;

export const MAX_SIGNON_BUFFERS = 256; // Ironwail server.h

// client_t.sendsignon (Ironwail server.h, enum sendsignon_e). PRESPAWN_DONE
// is falsy, as id's sendsignon = false was.
export const PRESPAWN_DONE = 0;
export const PRESPAWN_FLUSH = 1;
export const PRESPAWN_SIGNONBUFS = 2;
export const PRESPAWN_SIGNONMSG = 3;

// server_static_t -- persistant server info

export class server_static_t {
  declare maxclients: number;
  declare maxclientslimit: number;
  declare clients: client_t[] | null;
  declare serverflags: number;
  declare changelevel_issued: boolean;
  declare spawncount: number;

  constructor() {
    this.maxclients = 0;
    this.maxclientslimit = 0;
    this.clients = null; // Array of client_t [maxclients]
    this.serverflags = 0; // episode completion information
    this.changelevel_issued = false; // cleared when at SV_SpawnServer
    // QW/server/server.h: servers spawned since start. NetQuake has no
    // such count; src/net_rtclobby.js uses it to tell its room's map
    // from a server that was already running.
    this.spawncount = 0;
  }
}

// server_t -- local server state

export class server_t {
  declare active: boolean;
  declare paused: boolean;
  declare loadgame: boolean;
  declare nomonsters: boolean;
  declare time: number;
  declare lastcheck: number;
  declare lastchecktime: number;
  declare name: string;
  declare modelname: string;
  declare worldmodel: model_t | null;
  declare model_precache: (string | null)[];
  declare models: (model_t | null)[];
  declare sound_precache: (string | null)[];
  declare lightstyles: (string | null)[];
  declare num_edicts: number;
  declare max_edicts: number;
  declare edicts: edict_t[] | null;
  declare state: number;
  declare datagram: sizebuf_t;
  declare datagram_buf: Uint8Array;
  declare reliable_datagram: sizebuf_t;
  declare reliable_datagram_buf: Uint8Array;
  declare signon: sizebuf_t | null;
  declare num_signon_buffers: number;
  declare signon_buffers: sizebuf_t[];

  constructor() {
    this.active = false; // false if only a net client

    this.paused = false;
    this.loadgame = false; // handle connections specially
    this.nomonsters = false; // server started with 'nomonsters' cvar active (Ironwail)

    this.time = 0;

    this.lastcheck = 0; // used by PF_checkclient
    this.lastchecktime = 0;

    this.name = ""; // map name (max 64)
    this.modelname = ""; // maps/<name>.bsp, for model_precache[0]
    this.worldmodel = null; // struct model_s *
    this.model_precache = new Array(MAX_MODELS).fill(null); // NULL terminated
    this.models = new Array(MAX_MODELS).fill(null);
    this.sound_precache = new Array(MAX_SOUNDS).fill(null); // NULL terminated
    this.lightstyles = new Array(MAX_LIGHTSTYLES).fill(null);
    this.num_edicts = 0;
    this.max_edicts = 0;
    this.edicts = null; // edict_t * -- can NOT be array indexed (variable sized)
    this.state = ss_loading; // some actions are only valid during load

    this.datagram = new sizebuf_t();
    this.datagram_buf = new Uint8Array(MAX_DATAGRAM);

    this.reliable_datagram = new sizebuf_t(); // copied to all clients at end of frame
    this.reliable_datagram_buf = new Uint8Array(MAX_DATAGRAM_ID); // id's size (quakedef.js)

    // johnfitz/Ironwail: the signon is a list of buffers, filled by
    // SV_ReserveSignonSpace and sent one per frame (SV_SendClientMessages).
    // SV_SpawnServer adds the first one.
    this.signon = null; // sizebuf_t * -- the buffer being filled
    this.num_signon_buffers = 0;
    this.signon_buffers = []; // sizebuf_t *[MAX_SIGNON_BUFFERS]
  }
}

// client_frame_t -- per-frame entity snapshot for delta compression
// Ported from: QW/server/server.h

export class client_frame_t {
  declare senttime: number;
  declare entities: packet_entities_t;

  constructor() {
    this.senttime = 0;
    this.entities = new packet_entities_t();
  }
}

// client_t -- per-client state on the server

export const NUM_PING_TIMES = 16;
export const NUM_SPAWN_PARMS = 16;

export class client_t {
  declare active: boolean;
  declare spawned: boolean;
  declare dropasap: boolean;
  declare privileged: boolean;
  declare sendsignon: number;
  declare signonidx: number;
  declare last_message: number;
  declare netconnection: qsocket_t | null;
  declare cmd: { forwardmove: number; sidemove: number; upmove: number };
  declare wishdir: Float32Array;
  declare message: sizebuf_t;
  declare msgbuf: Uint8Array;
  declare edict: edict_t | null;
  declare name: string;
  declare colors: number;
  declare ping_times: Float32Array;
  declare num_pings: number;
  declare localtime: number;
  declare whensaid: Float64Array;
  declare whensaidhead: number;
  declare lockedtill: number;
  declare lastnametime: number;
  declare lastnamecount: number;
  declare lastcolortime: number;
  declare lastcolorcount: number;
  declare spawn_parms: Float32Array;
  declare old_frags: number;
  declare old_ping: number;
  declare delta_sequence: number;
  declare outgoing_sequence: number;
  declare pe_cursor: number;
  declare frames: client_frame_t[];

  constructor() {
    this.active = false; // false = client is free
    this.spawned = false; // false = don't send datagrams
    this.dropasap = false; // has been told to go to another level
    this.privileged = false; // can execute any host command
    this.sendsignon = PRESPAWN_DONE; // only valid before spawned
    this.signonidx = 0; // next sv.signon_buffers entry to send

    this.last_message = 0; // reliable messages must be sent periodically

    this.netconnection = null; // struct qsocket_s * -- communications handle

    // usercmd_t -- movement. A struct inside client_t in C, zeroed by
    // SV_ConnectClient's memset, so a client that spawns before its first
    // clc_move thinks with no movement rather than reading null.
    this.cmd = { forwardmove: 0, sidemove: 0, upmove: 0 };
    this.wishdir = new Float32Array(3); // intended motion calced from cmd

    this.message = new sizebuf_t(); // can be added to at any time, copied and clear once per frame
    this.msgbuf = new Uint8Array(MAX_MSGLEN);
    this.edict = null; // edict_t * -- EDICT_NUM(clientnum+1)
    this.name = ""; // for printing to other people (max 32)
    this.colors = 0;

    this.ping_times = new Float32Array(NUM_PING_TIMES);
    this.num_pings = 0; // ping_times[num_pings%NUM_PING_TIMES]
    this.localtime = 0; // server time of last message (for PF_MSEC)

    // Flood protection, from QW's client_t (QW/server/server.h) and its name
    // spam check (QW/server/sv_main.c SV_ExtractFromUserinfo). host_cmd.js
    // Host_ChatFlooded, Host_NameFlooded and Host_ColorFlooded use them.
    this.whensaid = new Float64Array(10); // realtime of recent chat lines
    this.whensaidhead = 0;
    this.lockedtill = 0; // realtime the client may talk again
    this.lastnametime = 0;
    this.lastnamecount = 0;
    this.lastcolortime = 0; // Icaro: the same check for color
    this.lastcolorcount = 0;

    // spawn parms are carried from level to level
    this.spawn_parms = new Float32Array(NUM_SPAWN_PARMS);

    // client known data for deltas
    this.old_frags = 0;
    this.old_ping = 0;

    // QW-style delta compression
    this.delta_sequence = -1; // -1 = no compression
    this.outgoing_sequence = 0; // incremented each frame we send to this client
    this.pe_cursor = 0; // entity number the next packetentities starts at after an overflow
    this.frames = [];
    for (let i = 0; i < PE_UPDATE_BACKUP; i++) {
      this.frames.push(new client_frame_t());
    }
  }
}

// edict->movetype values

export const MOVETYPE_NONE = 0; // never moves
export const MOVETYPE_ANGLENOCLIP = 1;
export const MOVETYPE_ANGLECLIP = 2;
export const MOVETYPE_WALK = 3; // gravity
export const MOVETYPE_STEP = 4; // gravity, special edge handling
export const MOVETYPE_FLY = 5;
export const MOVETYPE_TOSS = 6; // gravity
export const MOVETYPE_PUSH = 7; // no clip to world, push and crush
export const MOVETYPE_NOCLIP = 8;
export const MOVETYPE_FLYMISSILE = 9; // extra size to monsters
export const MOVETYPE_BOUNCE = 10;

// edict->solid values

export const SOLID_NOT = 0; // no interaction with other objects
export const SOLID_TRIGGER = 1; // touch on edge, but not blocking
export const SOLID_BBOX = 2; // touch on edge, block
export const SOLID_SLIDEBOX = 3; // touch on edge, but not an onground
export const SOLID_BSP = 4; // bsp clip, touch on edge, block

// edict->deadflag values

export const DEAD_NO = 0;
export const DEAD_DYING = 1;
export const DEAD_DEAD = 2;

export const DAMAGE_NO = 0;
export const DAMAGE_YES = 1;
export const DAMAGE_AIM = 2;

// edict->flags

export const FL_FLY = 1;
export const FL_SWIM = 2;
export const FL_CONVEYOR = 4;
export const FL_CLIENT = 8;
export const FL_INWATER = 16;
export const FL_MONSTER = 32;
export const FL_GODMODE = 64;
export const FL_NOTARGET = 128;
export const FL_ITEM = 256;
export const FL_ONGROUND = 512;
export const FL_PARTIALGROUND = 1024; // not all corners are valid
export const FL_WATERJUMP = 2048; // player jumping out of water
export const FL_JUMPRELEASED = 4096; // for jump debouncing

// entity effects

export const EF_BRIGHTFIELD = 1;
export const EF_MUZZLEFLASH = 2;
export const EF_BRIGHTLIGHT = 4;
export const EF_DIMLIGHT = 8;
export const EF_QEX_QUADLIGHT = 16; // 2021 rerelease (Ironwail server.h)
export const EF_QEX_PENTALIGHT = 32; // 2021 rerelease
export const EF_QEX_CANDLELIGHT = 64; // 2021 rerelease

// spawn flags

export const SPAWNFLAG_NOT_EASY = 256;
export const SPAWNFLAG_NOT_MEDIUM = 512;
export const SPAWNFLAG_NOT_HARD = 1024;
export const SPAWNFLAG_NOT_DEATHMATCH = 2048;

// Extern cvars. C defines them in host.c and extern's them in server.h; they
// live here so the server modules needn't import host.js, which registers
// them (Host_InitLocal) and re-exports them under the same names.

export const fraglimit = new cvar_t("fraglimit", "0", false, true);
export const timelimit = new cvar_t("timelimit", "0", false, true);
// SERVER_OK: quakec_rogue motd.qc
export const teamplay = new cvar_t("teamplay", "0", false, true, SERVER_OK);
export const skill = new cvar_t("skill", "1"); // 0 - 3
export const deathmatch = new cvar_t("deathmatch", "0"); // 0, 1, or 2
export const coop = new cvar_t("coop", "0"); // 0 or 1

// Global server state

export const svs = new server_static_t(); // persistant server info
export const sv = new server_t(); // local server

export let host_client: client_t | null = null; // current client being processed
export function set_host_client(v: client_t | null) {
  host_client = v;
}

// sv_user.c: the edict of host_client, set by SV_RunClients
export let sv_player: edict_t | null = null;
export function set_sv_player(v: edict_t | null) {
  sv_player = v;
}

// Host timing: the globals host.c defines and quakedef.h extern's. One copy,
// written through host_timing; host.js re-exports the names for the client
// modules that import them from there. Not a C struct: in C these are plain
// globals, and the fields keep their names.
export let realtime = 0; // without any filtering or bounding
export let host_frametime = 0;
export let host_time = 0;
export let host_framecount = 0; // incremented every frame, never reset
// Renderer/network isolation (QuakeSpasm/Ironwail; see host.js)
export let host_netinterval = 0;
export let host_netframetime = 0;
export let host_netaccum = 0;

/** The owner of the host timing above: every write goes through it. */
export const host_timing = {
  get realtime() {
    return realtime;
  },
  set realtime(v) {
    realtime = v;
  },
  get host_frametime() {
    return host_frametime;
  },
  set host_frametime(v) {
    host_frametime = v;
  },
  get host_time() {
    return host_time;
  },
  set host_time(v) {
    host_time = v;
  },
  get host_framecount() {
    return host_framecount;
  },
  set host_framecount(v) {
    host_framecount = v;
  },
  get host_netinterval() {
    return host_netinterval;
  },
  set host_netinterval(v) {
    host_netinterval = v;
  },
  get host_netframetime() {
    return host_netframetime;
  },
  set host_netframetime(v) {
    host_netframetime = v;
  },
  get host_netaccum() {
    return host_netaccum;
  },
  set host_netaccum(v) {
    host_netaccum = v;
  },
};

PR_RegisterProfile({
  ss_active,
  qexQuadLight: EF_QEX_QUADLIGHT,
  qexPentaLight: EF_QEX_PENTALIGHT,
  qexCandleLight: EF_QEX_CANDLELIGHT,
});

server_context.sv = sv;
server_context.svs = svs;
INPUT_RegisterPort({ sv, svs });
HOSTHIDDEN_RegisterPort({ svs });
