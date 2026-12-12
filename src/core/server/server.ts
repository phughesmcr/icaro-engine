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
  ICARO_PACKET_BURST,
  PacketEntities,
  PE_UPDATE_BACKUP,
  SV_RATE_DEFAULT,
  TELEPORT_RING,
} from "../common/protocol_defs.ts";
import { SizeBuf } from "../common/common.ts";
import type { Edict } from "../progs/progs.ts";
import type { Model } from "../model/mod_types.ts";
import { World } from "./world_state.ts";
import type { NetSocket } from "../net/net.ts";
import type { ServerNav } from "./sv_nav.ts";
import { serverContext } from "../host/server_context.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { SERVER_OK } from "../../platform/trust.ts";
import { hostHiddenRegisterPort } from "../../platform/ports/host_hidden_port.ts";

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

// ServerStatic -- persistant server info

/** @see WinQuake/server.h server_static_t */
export class ServerStatic {
  declare maxclients: number;
  declare maxclientslimit: number;
  declare clients: Client[];
  declare serverflags: number;
  /** @see WinQuake/server.h server_static_t.changelevel_issued */
  declare changelevelIssued: boolean;
  declare spawncount: number;

  constructor() {
    this.maxclients = 0;
    this.maxclientslimit = 0;
    // C's Hunk_AllocName in Host_FindMaxClients: maxclientslimit slots, none
    // until then
    this.clients = [];
    this.serverflags = 0; // episode completion information
    this.changelevelIssued = false; // cleared when at svSpawnServer
    // QW/server/server.h: servers spawned since start. NetQuake has no
    // such count; src/platform/browser/net/net_rtclobby.ts uses it to tell its
    // room's map
    // from a server that was already running.
    this.spawncount = 0;
  }
}

/** Ironwail server.h server_t's autosave struct */
export interface Autosave {
  /** @see Ironwail Quake/server.h server_t.secret_boost */
  secretBoost: number;
  /** @see Ironwail Quake/server.h server_t.prev_health */
  prevHealth: number;
  /** @see Ironwail Quake/server.h server_t.prev_secrets */
  prevSecrets: number;
  /** last autosave time */
  time: number;
  /**
   * last time the player was hurt
   * @see Ironwail Quake/server.h server_t.hurt_time
   */
  hurtTime: number;
  /**
   * last time the player attacked
   * @see Ironwail Quake/server.h server_t.shoot_time
   */
  shootTime: number;
  /** time spent with cheats active since the last autosave */
  cheat: number;
}

/** One clientstat registration (Ironwail's sv.customstats entry). */
export interface CustomStat {
  idx: number;
  type: number;
  /** the edict field, for clientstat */
  fld: number;
  /** the global's offset, for globalstat; undefined for a field */
  glob?: number;
}

/**
 * Ironwail's sv.customstats: the stats clientstat (pr_cmds.ts) registered,
 * which SV_WriteStats (sv_main.ts) sends. Cleared when progs load (Ironwail
 * clears sv per map).
 */
export const svCustomstats: CustomStat[] = [];

// Server -- local server state

/** client_t.csdownloadPos: no download wanted */
export const CSDOWNLOAD_NONE = -1;
/** client_t.csdownloadPos: the request wasn't for the program, so refuse it */
export const CSDOWNLOAD_REFUSE = -2;

/** @see WinQuake/server.h server_t */
export class Server {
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
  /** Not in C: the csprogs.dat's `comBlockChecksum` and size, 0 and 0 with none (the hello) */
  declare csprogsHash: number;
  declare csprogsSize: number;
  /**
   * Not in C: the csprogs.dat's bytes, kept for ICARO_EXT_CSDOWNLOAD; null with
   * none, or one past CSPROGS_MAX_BYTES, which is never sent
   */
  declare csprogsData: Uint8Array | null;
  declare worldmodel: Model | null;
  /**
   * Not in C (world.c's file statics): the areanodes this server's edicts are
   * linked into, which read the members above
   */
  declare world: World;
  /** @see WinQuake/server.h server_t.model_precache */
  declare modelPrecache: (string | null)[];
  declare models: (Model | null)[];
  /** @see WinQuake/server.h server_t.sound_precache */
  declare soundPrecache: (string | null)[];
  /**
   * Scripted particle effects by number, from 1.
   * @see Quakespasm-Spiked Quake/server.h server_t.particle_precache
   * @see Quakespasm-Spiked Quake/server.h server_t.particle_precache
   */
  declare particlePrecache: (string | null)[];
  declare lightstyles: (string | null)[];
  /** @see WinQuake/server.h server_t.num_edicts */
  declare numEdicts: number;
  /** @see WinQuake/server.h server_t.max_edicts */
  declare maxEdicts: number;
  declare edicts: Edict[] | null;
  declare state: number;
  declare datagram: SizeBuf;
  /** @see WinQuake/server.h server_t.datagram_buf */
  declare datagramBuf: Uint8Array;
  /** @see WinQuake/server.h server_t.reliable_datagram */
  declare reliableDatagram: SizeBuf;
  /** @see WinQuake/server.h server_t.reliable_datagram_buf */
  declare reliableDatagramBuf: Uint8Array;
  declare signon: SizeBuf | null;
  /** @see Ironwail Quake/server.h server_t.num_signon_buffers */
  declare numSignonBuffers: number;
  /** @see Ironwail Quake/server.h server_t.signon_buffers */
  declare signonBuffers: SizeBuf[];
  /** Ironwail server.h: the save autoload loads, "" for none */
  declare lastsave: string;
  /**
   * worldspawn "skyroom": the camera's point and paralax, or null.
   * @see Quakespasm-Spiked Quake/server.h server_t.skyroom_pos
   */
  declare skyroomPos: Float32Array | null;
  /**
   * The 2021 rerelease's navigation graph for this map, or null
   * (sv_nav.ts `svLoadNav`). Not in C: KEX loads one, how is unknown.
   */
  declare nav: ServerNav | null;
  /** set while hostAutoLoad runs; the load's svSpawnServer clears it */
  declare autoloading: boolean;
  /** Ironwail server.h: Host_CheckAutosave's state (host.ts) */
  declare autosave: Autosave;

  /**
   * `models[index]`, for the world's queries (WorldSource)
   * @see WinQuake/server.h server_t.models
   */
  model(index: number): Model | null | undefined {
    return this.models[index];
  }

  constructor() {
    this.active = false; // false if only a net client

    this.paused = false;
    this.loadgame = false; // handle connections specially
    this.nomonsters = false; // server started with 'nomonsters' cvar active (Ironwail)

    this.time = 0;

    this.lastcheck = 0; // used by pfCheckclient
    this.lastchecktime = 0;

    this.name = ""; // map name (max 64)
    this.modelname = ""; // maps/<name>.bsp, for modelPrecache[0]
    this.csprogsHash = 0;
    this.csprogsSize = 0;
    this.csprogsData = null;
    this.worldmodel = null; // struct model_s *
    this.world = new World(this);
    this.skyroomPos = null;
    this.nav = null;
    this.modelPrecache = new Array(MAX_MODELS).fill(null); // NULL terminated
    this.models = new Array(MAX_MODELS).fill(null);
    this.particlePrecache = new Array(MAX_PARTICLETYPES).fill(null);
    this.soundPrecache = new Array(MAX_SOUNDS).fill(null); // NULL terminated
    this.lightstyles = new Array(MAX_LIGHTSTYLES).fill(null);
    this.numEdicts = 0;
    this.maxEdicts = 0;
    this.edicts = null; // edict_t * -- can NOT be array indexed (variable sized)
    this.state = ss_loading; // some actions are only valid during load

    this.datagram = new SizeBuf();
    this.datagramBuf = new Uint8Array(MAX_DATAGRAM);

    this.reliableDatagram = new SizeBuf(); // copied to all clients at end of frame
    this.reliableDatagramBuf = new Uint8Array(MAX_DATAGRAM_ID); // id's size (quakedef.ts)

    // johnfitz/Ironwail: the signon is a list of buffers, filled by
    // svReserveSignonSpace and sent one per frame (svSendClientMessages).
    // svSpawnServer adds the first one.
    this.signon = null; // sizebuf_t * -- the buffer being filled
    this.numSignonBuffers = 0;
    this.signonBuffers = []; // sizebuf_t *[MAX_SIGNON_BUFFERS]

    // SV_SpawnServer makes a new server_t, as C's memset of sv does
    this.lastsave = "";
    this.autoloading = false;
    this.autosave = {
      secretBoost: 0,
      prevHealth: 0,
      prevSecrets: 0,
      time: 0,
      hurtTime: 0,
      shootTime: 0,
      cheat: 0,
    };
  }
}

/**
 * Where MSG_ENTITY writes go (QuakeC's WriteByte and the rest): the bytes one
 * SendEntity call sends, cleared before each call. Allocated by the first
 * csqcScratch call, so a program without SendEntity never pays for it.
 * @see Quakespasm-Spiked Quake/server.h MSG_EXT_ENTITY
 */
let svCsqcScratch: SizeBuf | null = null;

/**
 * Where MSG_MULTICAST writes go: a message for `multicast` to send to the
 * clients that should have it. Cleared by each `multicast`, and with the
 * datagram, so a program that writes and never sends does not carry it over.
 * @see Quakespasm-Spiked Quake/server.h server_t.multicast
 */
let svMulticastScratch: SizeBuf | null = null;

/** The MSG_MULTICAST buffer, allocated on first use (pr_cmds.ts) */
export function svMulticastBuffer(): SizeBuf {
  if (svMulticastScratch === null) {
    svMulticastScratch = new SizeBuf({
      size: MAX_DATAGRAM,
      allowoverflow: true,
    });
  }
  return svMulticastScratch;
}

/** Empties the MSG_MULTICAST buffer, if it was ever made. */
export function svMulticastClear(): void {
  if (svMulticastScratch !== null) {
    svMulticastScratch.cursize = 0;
    svMulticastScratch.overflowed = false;
  }
}

/** The MSG_ENTITY buffer, allocated on first use (sv_csqc.ts) */
export function svCsqcEntityBuffer(): SizeBuf {
  if (svCsqcScratch === null) {
    // an update's length is a short; one past it overflows and is dropped
    svCsqcScratch = new SizeBuf({ size: 0x10000, allowoverflow: true });
  }
  return svCsqcScratch;
}

// ClientFrame -- per-frame entity snapshot for delta compression
// Ported from: QW/server/server.h

/** @see QW/server/server.h client_frame_t */
class ClientFrame {
  declare senttime: number;
  declare entities: PacketEntities;
  /**
   * The CSQC entities (SendEntity) this frame's datagram carried, and the
   * SendFlags it carried for each, until the client acknowledges it or the
   * flags go back to the entities (sv_csqc.ts). csqcSequence is the frame's
   * outgoing sequence, or -1 when it holds nothing.
   * @see Quakespasm-Spiked Quake/server.h deltaframe_s
   */
  declare csqcSequence: number;
  declare csqcCount: number;
  declare csqcNums: number[];
  declare csqcBits: number[];

  constructor() {
    this.senttime = 0;
    this.entities = new PacketEntities();
    this.csqcSequence = -1;
    this.csqcCount = 0;
    this.csqcNums = [];
    this.csqcBits = [];
  }
}

// Client -- per-client state on the server

export const NUM_PING_TIMES = 16;
export const NUM_SPAWN_PARMS = 16;

/** @see WinQuake/server.h client_t */
export class Client {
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
  /** the next sv.particlePrecache entry to send while signing on */
  declare particleidx: number;
  /**
   * Not in C: where the csprogs.dat download is (ICARO_EXT_CSDOWNLOAD):
   * CSDOWNLOAD_NONE, CSDOWNLOAD_REFUSE for a refusal still to send, else the
   * next byte offset to send
   */
  declare csdownloadPos: number;
  /** @see WinQuake/server.h client_t.last_message */
  declare lastMessage: number;
  declare netconnection: NetSocket | null;
  declare cmd: { forwardmove: number; sidemove: number; upmove: number };
  declare wishdir: Float32Array;
  declare message: SizeBuf;
  declare msgbuf: Uint8Array;
  /**
   * The unreliable messages for this client alone (multicast's `_U` forms),
   * appended to its datagram before sv.datagram and emptied when sent; a
   * message that overflows it is dropped.
   * @see Quakespasm-Spiked Quake/server.h client_t.datagram
   */
  declare datagram: SizeBuf;
  declare datagramBuf: Uint8Array;
  declare edict: Edict | null;
  declare name: string;
  declare colors: number;
  /** @see WinQuake/server.h client_t.ping_times */
  declare pingTimes: Float32Array;
  /** @see WinQuake/server.h client_t.num_pings */
  declare numPings: number;
  declare localtime: number;
  declare whensaid: Float64Array;
  declare whensaidhead: number;
  declare lockedtill: number;
  declare lastnametime: number;
  declare lastnamecount: number;
  declare lastcolortime: number;
  declare lastcolorcount: number;
  /** @see WinQuake/server.h client_t.spawn_parms */
  declare spawnParms: Float32Array;
  /** @see WinQuake/server.h client_t.old_frags */
  declare oldFrags: number;
  declare oldPing: number;
  /**
   * Ironwail server.h: the custom stats last sent (SV_WriteStats)
   * @see Ironwail Quake/server.h client_t.oldstats_i
   */
  declare oldstatsI: Int32Array;
  /** @see Ironwail Quake/server.h client_t.oldstats_f */
  declare oldstatsF: Float32Array;
  /** @see Ironwail Quake/server.h client_t.oldstats_s */
  declare oldstatsS: string[];
  /** @see QW/server/server.h client_t.delta_sequence */
  declare deltaSequence: number;
  /** The newest clc_move's sequence (16 bits), or -1 before one */
  declare moveSequence: number;
  /**
   * Not in C (sv_teleport.ts): the number of the newest turn of the view, the
   * newest one the client's moves say it has seen, the turns added up by
   * number (TELEPORT_RING x 3) and the angles the newest one set
   */
  declare teleports: number;
  declare teleportSeen: number;
  declare teleportCum: Float32Array;
  declare teleportAngles: Float32Array;
  /**
   * Not in C: when the newest snapshot the client acknowledged was sent, or
   * -1 before one, and the mean interval between those before it
   * (sv_antilag.ts svAntilagNoteAck)
   */
  declare antilagAckTime: number;
  declare antilagInterval: number;
  /**
   * Revision 5 (not in C): the client's moves run one by one as they arrive
   * (sv_user.ts svRunCmd), so svPhysics leaves its player alone. False
   * until its first move, and for a client that never sends any.
   */
  declare runsMoves: boolean;
  /** The seconds its moves have run, on sv_user.ts's move clock */
  declare cmdTime: number;
  /**
   * Not in C: how far cmd_time runs ahead of the move clock, averaged over
   * about SV_MOVE_LEAD_SMOOTH seconds (sv_user.ts svRunClients)
   */
  declare moveLead: number;
  /**
   * Seconds its player's state is behind this tick, from where this tick's
   * moves left cmdTime against moveLead: negative is ahead. 0 for a client
   * whose moves don't run as they arrive.
   */
  declare moveAge: number;
  /** Where the other clients are sent its player this tick, and that tick */
  declare tickOrigin: Float32Array;
  declare tickOriginTime: number;
  /** The byte budget, bytes a second (the `rate` command) */
  declare rate: number;
  /** QW netchan_t.cleartime: when the bytes sent have drained, netTime */
  declare cleartime: number;
  /** Snapshots held back since the last one sent (svc_chokecount) */
  declare chokecount: number;
  /** The flood limit's bucket: moves allowed now, and when it was filled */
  declare moveTokens: number;
  declare moveTime: number;
  /** Moves the flood limit has ignored */
  declare movesLimited: number;
  /** The sendpacket limit's bucket: packets allowed now, and when it was filled */
  declare packetTokens: number;
  declare packetTime: number;
  /** @see QW/client/net.h netchan_t.outgoing_sequence */
  declare outgoingSequence: number;
  declare peCursor: number;
  /**
   * The client sent enablecsqc: its program takes CSQC entities, so it gets a
   * SendEntity edict as an update and not as a packet entity (sv_csqc.ts).
   * @see Quakespasm-Spiked Quake/server.h client_t.csqcactive
   */
  declare csqcActive: boolean;
  /**
   * The SendFlags each entity has pending for this client, with
   * SV_CSQC_PRESENT and SV_CSQC_REMOVE (sv_csqc.ts); null until enablecsqc.
   * @see Quakespasm-Spiked Quake/server.h client_t.pendingcsqcentities_bits
   */
  declare csqcBits: Uint32Array | null;
  /** The newest outgoing sequence the client has acknowledged (sv_csqc.ts) */
  declare csqcLastAck: number;
  declare frames: ClientFrame[];
  /**
   * Web-only: the last move read, for svWritePlayersToClient. sv_user.ts
   * svReadClientMove adds it on the client's first clc_move.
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
    this.signonidx = 0; // next sv.signonBuffers entry to send
    this.particleidx = 1;
    this.csdownloadPos = CSDOWNLOAD_NONE;

    this.lastMessage = 0; // reliable messages must be sent periodically

    this.netconnection = null; // struct qsocket_s * -- communications handle

    // usercmd_t -- movement. A struct inside client_t in C, zeroed by
    // svConnectClient's memset, so a client that spawns before its first
    // clc_move thinks with no movement rather than reading null.
    this.cmd = { forwardmove: 0, sidemove: 0, upmove: 0 };
    this.wishdir = new Float32Array(3); // intended motion calced from cmd

    this.message = new SizeBuf(); // can be added to at any time, copied and clear once per frame
    this.msgbuf = new Uint8Array(MAX_MSGLEN);
    this.datagram = new SizeBuf();
    this.datagramBuf = new Uint8Array(MAX_DATAGRAM);
    this.edict = null; // edict_t * -- EDICT_NUM(clientnum+1)
    this.name = ""; // for printing to other people (max 32)
    this.colors = 0;

    this.pingTimes = new Float32Array(NUM_PING_TIMES);
    this.numPings = 0; // pingTimes[numPings%NUM_PING_TIMES]
    this.localtime = 0; // server time of last message (for PF_MSEC)

    // Flood protection, from QW's client_t (QW/server/server.h) and its name
    // spam check (QW/server/sv_main.c SV_ExtractFromUserinfo). host_cmd.ts
    // hostChatFlooded, hostNameFlooded and hostColorFlooded use them.
    this.whensaid = new Float64Array(10); // realtime of recent chat lines
    this.whensaidhead = 0;
    this.lockedtill = 0; // realtime the client may talk again
    this.lastnametime = 0;
    this.lastnamecount = 0;
    this.lastcolortime = 0; // Icaro: the same check for color
    this.lastcolorcount = 0;

    // spawn parms are carried from level to level
    this.spawnParms = new Float32Array(NUM_SPAWN_PARMS);

    // client known data for deltas
    this.oldFrags = 0;
    this.oldPing = 0;
    this.oldstatsI = new Int32Array(MAX_CL_STATS);
    this.oldstatsF = new Float32Array(MAX_CL_STATS);
    this.oldstatsS = new Array<string>(MAX_CL_STATS).fill("");

    // QW-style delta compression
    this.deltaSequence = -1; // -1 = no compression
    this.moveSequence = -1;
    this.teleports = 0;
    this.teleportSeen = 0;
    this.teleportCum = new Float32Array(TELEPORT_RING * 3);
    this.teleportAngles = new Float32Array(3);
    this.antilagAckTime = -1;
    this.antilagInterval = 0;
    this.runsMoves = false;
    this.cmdTime = 0;
    this.moveLead = 0;
    this.moveAge = 0;
    this.tickOrigin = new Float32Array(3);
    this.tickOriginTime = -1;
    this.rate = SV_RATE_DEFAULT;
    this.cleartime = 0;
    this.chokecount = 0;
    this.moveTokens = SV_MOVE_FLOOD_BURST;
    this.moveTime = 0;
    this.movesLimited = 0;
    this.packetTokens = ICARO_PACKET_BURST;
    this.packetTime = 0;
    this.outgoingSequence = 0; // incremented each frame we send to this client
    this.peCursor = 0; // entity number the next packetentities starts at after an overflow
    this.csqcActive = false;
    this.csqcBits = null;
    this.csqcLastAck = -1;
    this.frames = [];
    for (let i = 0; i < PE_UPDATE_BACKUP; i++) {
      this.frames.push(new ClientFrame());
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
type MoveType =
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
export function svMoveType(movetype: number): MoveType | -1 {
  const m = movetype | 0;
  if (m < MOVETYPE_NONE || m > MOVETYPE_FOLLOW) return -1;
  return m as MoveType;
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
// them (hostInitLocal).

export const fraglimit = new Cvar("fraglimit", "0", false, true);
export const timelimit = new Cvar("timelimit", "0", false, true);
// SERVER_OK: quakec_rogue motd.qc
export const teamplay = new Cvar("teamplay", "0", false, true, SERVER_OK);
export const skill = new Cvar("skill", "1"); // 0 - 3
export const deathmatch = new Cvar("deathmatch", "0"); // 0, 1, or 2
export const coop = new Cvar("coop", "0"); // 0 or 1

// Global server state

export const svs = new ServerStatic(); // persistant server info
export const sv = new Server(); // local server

/**
 * C's `memset(&sv, 0, sizeof(sv))`: resets the server to a fresh Server's
 * state, but not its world, whose source is sv itself (svClearWorld rebuilds
 * the areanodes)
 * @see WinQuake/sv_main.c SV_SpawnServer
 */
export function svClearServer(): void {
  const world = sv.world;
  Object.assign(sv, new Server());
  sv.world = world;
}

// svPlayer is hostState's, and the host timing hostTiming's (host_state.ts):
// those import nothing, so every module can read them. C's host_client is the
// client of the command context a handler is given (cmd_state.ts).

serverContext.sv = sv;
serverContext.svs = svs;
hostHiddenRegisterPort({ svs });
