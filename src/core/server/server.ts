// Origin: WinQuake/server.h; QW/server/server.h; Ironwail Quake/server.h; Quakespasm-Spiked Quake/server.h
// server structures and constants

import {
  MAX_CL_STATS,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_LIGHTSTYLES,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_PARTICLETYPES,
  MAX_SOUNDS,
} from "../common/engine_defs.ts";
import {
  packet_entities_t,
  PE_UPDATE_BACKUP,
  SV_RATE_DEFAULT,
} from "../common/protocol_defs.ts";
import { sizebuf_t } from "../common/common.ts";
import type { edict_t } from "../progs/progs.ts";
import type { model_t } from "../model/mod_types.ts";
import type { qsocket_t } from "../net/net.ts";
import { server_context } from "../host/server_context.ts";
import { cvar_t } from "../console/cvar.ts";
import { SERVER_OK } from "../../platform/trust.ts";
import { HOSTHIDDEN_RegisterPort } from "../../platform/ports/host_hidden_port.ts";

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

/**
 * The move flood limit, a token bucket per client: moves a second, and how
 * many may arrive at once. Not in C. A client sends at most 72 a second
 * (host.ts HOST_NETINTERVAL); the burst is two seconds of them, for a stall or
 * jitter that bunches them.
 */
export const SV_MOVE_FLOOD_RATE = 90;
export const SV_MOVE_FLOOD_BURST = 144;

// server_static_t -- persistant server info

export class server_static_t {
  declare maxclients: number;
  declare maxclientslimit: number;
  declare clients: client_t[];
  declare serverflags: number;
  declare changelevel_issued: boolean;
  declare spawncount: number;

  constructor() {
    this.maxclients = 0;
    this.maxclientslimit = 0;
    // C's Hunk_AllocName in Host_FindMaxClients: maxclientslimit slots, none
    // until then
    this.clients = [];
    this.serverflags = 0; // episode completion information
    this.changelevel_issued = false; // cleared when at SV_SpawnServer
    // QW/server/server.h: servers spawned since start. NetQuake has no
    // such count; src/platform/browser/net/net_rtclobby.ts uses it to tell its
    // room's map
    // from a server that was already running.
    this.spawncount = 0;
  }
}

/** Ironwail server.h server_t's autosave struct */
export interface autosave_t {
  secret_boost: number;
  prev_health: number;
  prev_secrets: number;
  /** last autosave time */
  time: number;
  /** last time the player was hurt */
  hurt_time: number;
  /** last time the player attacked */
  shoot_time: number;
  /** time spent with cheats active since the last autosave */
  cheat: number;
}

/** One clientstat registration (Ironwail's sv.customstats entry). */
export interface customstat_t {
  idx: number;
  type: number;
  fld: number;
}

/**
 * Ironwail's sv.customstats: the stats clientstat (pr_cmds.ts) registered,
 * which SV_WriteStats (sv_main.ts) sends. Cleared when progs load (Ironwail
 * clears sv per map).
 */
export const sv_customstats: customstat_t[] = [];

// server_t -- local server state

export class server_t {
  declare active: boolean;
  /** false at spawn; Host_Pause_f toggles it with ^ 1, as C does its qboolean */
  declare paused: boolean | number;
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
  /**
   * Scripted particle effects by number, from 1.
   * @see Quakespasm-Spiked Quake/server.h server_t.particle_precache
   */
  declare particle_precache: (string | null)[];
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
  /** Ironwail server.h: the save autoload loads, "" for none */
  declare lastsave: string;
  /**
   * worldspawn "skyroom": the camera's point and paralax, or null.
   * @see Quakespasm-Spiked Quake/server.h server_t.skyroom_pos
   */
  declare skyroomPos: Float32Array | null;
  /** set while Host_AutoLoad runs; the load's SV_SpawnServer clears it */
  declare autoloading: boolean;
  /** Ironwail server.h: Host_CheckAutosave's state (host.ts) */
  declare autosave: autosave_t;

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
    this.skyroomPos = null;
    this.model_precache = new Array(MAX_MODELS).fill(null); // NULL terminated
    this.models = new Array(MAX_MODELS).fill(null);
    this.particle_precache = new Array(MAX_PARTICLETYPES).fill(null);
    this.sound_precache = new Array(MAX_SOUNDS).fill(null); // NULL terminated
    this.lightstyles = new Array(MAX_LIGHTSTYLES).fill(null);
    this.num_edicts = 0;
    this.max_edicts = 0;
    this.edicts = null; // edict_t * -- can NOT be array indexed (variable sized)
    this.state = ss_loading; // some actions are only valid during load

    this.datagram = new sizebuf_t();
    this.datagram_buf = new Uint8Array(MAX_DATAGRAM);

    this.reliable_datagram = new sizebuf_t(); // copied to all clients at end of frame
    this.reliable_datagram_buf = new Uint8Array(MAX_DATAGRAM_ID); // id's size (quakedef.ts)

    // johnfitz/Ironwail: the signon is a list of buffers, filled by
    // SV_ReserveSignonSpace and sent one per frame (SV_SendClientMessages).
    // SV_SpawnServer adds the first one.
    this.signon = null; // sizebuf_t * -- the buffer being filled
    this.num_signon_buffers = 0;
    this.signon_buffers = []; // sizebuf_t *[MAX_SIGNON_BUFFERS]

    // SV_SpawnServer makes a new server_t, as C's memset of sv does
    this.lastsave = "";
    this.autoloading = false;
    this.autosave = {
      secret_boost: 0,
      prev_health: 0,
      prev_secrets: 0,
      time: 0,
      hurt_time: 0,
      shoot_time: 0,
      cheat: 0,
    };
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
  /**
   * PutClientInServer has been asked for since the last serverinfo.
   * @see Quakespasm-Spiked Quake/server.h client_t.knowntoqc
   */
  declare knowntoqc: boolean;
  declare dropasap: boolean;
  /** @see Quakespasm-Spiked Quake/progs.h edict_t.onladder */
  declare onladder: boolean;
  declare privileged: boolean;
  declare sendsignon: number;
  declare signonidx: number;
  /** the next sv.particle_precache entry to send while signing on */
  declare particleidx: number;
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
  /** Ironwail server.h: the custom stats last sent (SV_WriteStats) */
  declare oldstats_i: Int32Array;
  declare oldstats_f: Float32Array;
  declare oldstats_s: string[];
  declare delta_sequence: number;
  /** The newest clc_move's sequence (16 bits), or -1 before one */
  declare move_sequence: number;
  /**
   * Revision 5 (not in C): the client's moves run one by one as they arrive
   * (sv_user.ts SV_RunCmd), so SV_Physics leaves its player alone. False
   * until its first move, and for a client that never sends any.
   */
  declare runs_moves: boolean;
  /** The seconds its moves have run, on sv_user.ts's move clock */
  declare cmd_time: number;
  /**
   * Not in C: how far cmd_time runs ahead of the move clock, averaged over
   * about SV_MOVE_LEAD_SMOOTH seconds (sv_user.ts SV_RunClients)
   */
  declare move_lead: number;
  /**
   * Seconds its player's state is behind this tick, from where this tick's
   * moves left cmd_time against move_lead: negative is ahead. 0 for a client
   * whose moves don't run as they arrive.
   */
  declare move_age: number;
  /** Where the other clients are sent its player this tick, and that tick */
  declare tick_origin: Float32Array;
  declare tick_origin_time: number;
  /** The byte budget, bytes a second (the `rate` command) */
  declare rate: number;
  /** QW netchan_t.cleartime: when the bytes sent have drained, net_time */
  declare cleartime: number;
  /** Snapshots held back since the last one sent (svc_chokecount) */
  declare chokecount: number;
  /** The flood limit's bucket: moves allowed now, and when it was filled */
  declare move_tokens: number;
  declare move_time: number;
  /** Moves the flood limit has ignored */
  declare moves_limited: number;
  declare outgoing_sequence: number;
  declare pe_cursor: number;
  declare frames: client_frame_t[];
  /**
   * Web-only: the last move read, for SV_WritePlayersToClient. sv_user.ts
   * SV_ReadClientMove adds it on the client's first clc_move.
   */
  declare lastcmd?: {
    angles: Float32Array;
    forwardmove: number;
    sidemove: number;
    upmove: number;
    buttons: number;
    impulse: number;
  } | null;

  constructor() {
    this.active = false; // false = client is free
    this.spawned = false; // false = don't send datagrams
    this.knowntoqc = false;
    this.dropasap = false; // has been told to go to another level
    this.onladder = false;
    this.privileged = false; // can execute any host command
    this.sendsignon = PRESPAWN_DONE; // only valid before spawned
    this.signonidx = 0; // next sv.signon_buffers entry to send
    this.particleidx = 1;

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
    // spam check (QW/server/sv_main.c SV_ExtractFromUserinfo). host_cmd.ts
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
    this.oldstats_i = new Int32Array(MAX_CL_STATS);
    this.oldstats_f = new Float32Array(MAX_CL_STATS);
    this.oldstats_s = new Array<string>(MAX_CL_STATS).fill("");

    // QW-style delta compression
    this.delta_sequence = -1; // -1 = no compression
    this.move_sequence = -1;
    this.runs_moves = false;
    this.cmd_time = 0;
    this.move_lead = 0;
    this.move_age = 0;
    this.tick_origin = new Float32Array(3);
    this.tick_origin_time = -1;
    this.rate = SV_RATE_DEFAULT;
    this.cleartime = 0;
    this.chokecount = 0;
    this.move_tokens = SV_MOVE_FLOOD_BURST;
    this.move_time = 0;
    this.moves_limited = 0;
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
export const MOVETYPE_BOUNCEMISSILE = 11; // QUAKE2
export const MOVETYPE_FOLLOW = 12; // QUAKE2 - stuck to aiment entity

/** An edict's movetype, one of the MOVETYPE_ values */
export type movetype_t =
  | typeof MOVETYPE_NONE
  | typeof MOVETYPE_ANGLENOCLIP
  | typeof MOVETYPE_ANGLECLIP
  | typeof MOVETYPE_WALK
  | typeof MOVETYPE_STEP
  | typeof MOVETYPE_FLY
  | typeof MOVETYPE_TOSS
  | typeof MOVETYPE_PUSH
  | typeof MOVETYPE_NOCLIP
  | typeof MOVETYPE_FLYMISSILE
  | typeof MOVETYPE_BOUNCE
  | typeof MOVETYPE_BOUNCEMISSILE
  | typeof MOVETYPE_FOLLOW;

/**
 * C's (int)ent->v.movetype, a QuakeC float, as a movetype_t, or -1 for a
 * value that names none (C's switches send it to their default).
 */
export function SV_MoveType(movetype: number): movetype_t | -1 {
  const m = movetype | 0;
  if (m < MOVETYPE_NONE || m > MOVETYPE_FOLLOW) return -1;
  return m as movetype_t;
}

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

// entity effects (server.h's other four are in mod_types.ts, from gl_model.h)

export const EF_QEX_QUADLIGHT = 16; // 2021 rerelease (Ironwail server.h)
export const EF_QEX_PENTALIGHT = 32; // 2021 rerelease
export const EF_QEX_CANDLELIGHT = 64; // 2021 rerelease

// spawn flags

export const SPAWNFLAG_NOT_EASY = 256;
export const SPAWNFLAG_NOT_MEDIUM = 512;
export const SPAWNFLAG_NOT_HARD = 1024;
export const SPAWNFLAG_NOT_DEATHMATCH = 2048;

// Extern cvars. C defines them in host.c and extern's them in server.h; they
// live here so the server modules needn't import host.ts, which registers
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

// host_client and sv_player are host_state's, and the host timing
// host_timing's (host_state.ts): those import nothing, so every module can
// read them.

server_context.sv = sv;
server_context.svs = svs;
HOSTHIDDEN_RegisterPort({ svs });
