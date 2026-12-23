// Origin: WinQuake/server.h; WinQuake/sv_user.c; QW/server/server.h; Ironwail Quake/server.h; Quakespasm-Spiked Quake/server.h
// server structures, their state and limits

import { NUM_SPAWN_PARMS } from "../sim/limits.ts";
import {
  MAX_CL_STATS,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_PARTICLETYPES,
  MAX_SOUNDS,
  MAX_SV_LIGHTSTYLES,
} from "../sim/limits.ts";
import {
  ICARO_PACKET_BURST,
  PE_UPDATE_BACKUP,
  SV_RATE_DEFAULT,
  TELEPORT_RING,
} from "../net/protocol/protocol_defs.ts";
import { PacketEntities } from "../net/protocol/packet_entities.ts";
import { SnapshotPlayers } from "../net/protocol/snapshot_state.ts";
import { SizeBuf } from "../net/sizebuf.ts";
import { ss_loading } from "../sim/edict_constants.ts";
import { sysError } from "../platform/sys.ts";
import type { Edict } from "../vm/edict_mem.ts";
import { type EdictTable, svQcvm } from "../vm/progs.ts";
import type { Model } from "../sim/model/types.ts";
import { World } from "../sim/world_state.ts";
import type { NetSocket } from "../net/socket.ts";
import type { ServerNav } from "./nav_graph.ts";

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

/**
 * The command flood limit (client_messages.ts): the commands a second a remote
 * client may run, and how many may arrive at once. A command past it is
 * ignored. Deliberate deviation: id, QuakeSpasm and Ironwail have no such
 * limit, and one client's `kill`s could overflow every player's reliable
 * buffer, which drops them. A join takes about 5 commands and a config's own
 * on top. The burst also has to fit the worst broadcast, a full-length `say`
 * (about 260 bytes, unthrottled while paused): 128 of them are half of the
 * 64,000-byte buffer.
 */
export const SV_COMMAND_FLOOD_RATE = 20;
export const SV_COMMAND_FLOOD_BURST = 128;

// ServerStatic -- persistant server info

/** @see WinQuake/server.h server_static_t */
export class ServerStatic {
  declare maxclients: number;
  declare maxclientslimit: number;
  declare clients: Client[];
  declare serverflags: number;
  /** @see WinQuake/server.h server_static_t.changelevel_issued */
  declare changelevelIssued: boolean;
  /** The maps a game server plays in turn, or none: not in C */
  declare mapRotation: readonly string[];
  /**
   * A level change to a map that can't load goes on with another map and
   * keeps the players, instead of ending the game: a dedicated room's rule
   * (commands/level.ts). Not in C.
   */
  declare survivesBadMap: boolean;
  /** Where the running map is in mapRotation */
  declare mapRotationIndex: number;
  declare spawncount: number;
  /**
   * `\key\value` pairs: the serverinfo cvars and the keys `serverinfo` set
   * (serverinfo.ts). It outlives the server, as in C.
   * @see Quakespasm-Spiked Quake/server.h server_static_t serverinfo
   */
  declare serverinfo: string;

  constructor() {
    this.maxclients = 0;
    this.maxclientslimit = 0;
    // C's Hunk_AllocName in Host_FindMaxClients: maxclientslimit slots, none
    // until then
    this.clients = [];
    this.serverflags = 0; // episode completion information
    this.changelevelIssued = false; // cleared when at svSpawnServer
    this.mapRotation = [];
    this.mapRotationIndex = 0;
    this.survivesBadMap = false;
    this.serverinfo = "";
    // QW/server/server.h: servers spawned since start. NetQuake has no
    // such count; src/platform/browser/net/rtc_lobby.ts uses it to tell its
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
 * Ironwail's sv.customstats: the stats clientstat (builtins/stats.ts) registered,
 * which SV_WriteStats (stats.ts) sends. Cleared when progs load (Ironwail
 * clears sv per map).
 */
export const svCustomstats: CustomStat[] = [];

// Server -- local server state

/** Client.csqc.downloadPos: no download wanted */
export const CSDOWNLOAD_NONE = -1;
/** Client.csqc.downloadPos: the request wasn't for the program, so refuse it */
export const CSDOWNLOAD_REFUSE = -2;

/** @see WinQuake/server.h server_t */
export class Server implements EdictTable {
  declare active: boolean;
  /** false at spawn; Host_Pause_f toggles it, as C does its qboolean with ^ 1 */
  declare paused: boolean;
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
  /**
   * The models and sounds precached after loading, in order, as the
   * svcdp_precache code (kind in bits 14-15, index below) and name: sent to
   * a client signing on again (svSendLatePrecaches), as it got the lists
   * before them.
   */
  declare latePrecache: { code: number; name: string }[];
  declare lightstyles: (string | null)[];
  /** @see WinQuake/server.h server_t.num_edicts */
  declare numEdicts: number;
  /** @see WinQuake/server.h server_t.max_edicts */
  declare maxEdicts: number;
  declare edicts: Edict[] | null;
  declare state: number;
  /**
   * The server VM's EdictTable settings: the world and the clients, set by
   * svSpawnServer (Quakespasm-Spiked server_t.reserved_edicts, qcvm_t's);
   * grown one at a time
   */
  declare reservedEdicts: number;
  declare growChunk: number;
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
   * (nav_graph.ts `svLoadNav`). Not in C: KEX loads one, how is unknown.
   */
  declare nav: ServerNav | null;
  /** set while svAutoLoad runs; the load's svSpawnServer clears it */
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

  /** the time edAlloc and edFree go by (EdictTable.clock) */
  clock(): number {
    return this.time;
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
    this.latePrecache = [];
    this.soundPrecache = new Array(MAX_SOUNDS).fill(null); // NULL terminated
    this.lightstyles = new Array(MAX_SV_LIGHTSTYLES).fill(null);
    this.numEdicts = 0;
    this.maxEdicts = 0;
    this.edicts = null; // edict_t * -- can NOT be array indexed (variable sized)
    this.state = ss_loading; // some actions are only valid during load
    this.reservedEdicts = 1;
    this.growChunk = 1;

    this.datagram = new SizeBuf();
    this.datagramBuf = new Uint8Array(MAX_DATAGRAM);

    this.reliableDatagram = new SizeBuf(); // copied to all clients at end of frame
    this.reliableDatagramBuf = new Uint8Array(MAX_DATAGRAM_ID); // id's size (constants.ts)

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

/** The MSG_MULTICAST buffer, allocated on first use (builtins/write.ts) */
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

/** The MSG_ENTITY buffer, allocated on first use (csqc.ts) */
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
   * flags go back to the entities (csqc.ts). csqcSequence is the frame's
   * outgoing sequence, or -1 when it holds nothing.
   * @see Quakespasm-Spiked Quake/server.h deltaframe_s
   */
  declare csqcSequence: number;
  declare csqcCount: number;
  declare csqcNums: number[];
  declare csqcBits: number[];
  /**
   * Revision 21: the players this frame's datagram sent, and its client data
   * in the game profile's layout (GameModule.clientdataFields), as written:
   * the base of a later delta (docs/wiki/net.md, "Snapshot deltas")
   */
  declare players: SnapshotPlayers;
  declare clientdata: Int32Array;

  constructor() {
    this.senttime = 0;
    this.entities = new PacketEntities();
    this.players = new SnapshotPlayers();
    this.clientdata = new Int32Array(0);
    this.csqcSequence = -1;
    this.csqcCount = 0;
    this.csqcNums = [];
    this.csqcBits = [];
  }
}

// Client -- per-client state on the server

export const NUM_PING_TIMES = 16;
export { NUM_SPAWN_PARMS };

/**
 * Not in C: how a client's place is held while its connection is down
 * (svHoldClient) and how it signs on again to the level it plays
 * (svReconnect).
 */
export class ClientHold {
  /**
   * The connection is lost and the place is held (svHoldClient): the slot is
   * not active, but its player's edict stays in the level until `until`
   * (hostTiming.realtime), when svDropClient frees it.
   */
  declare held: boolean;
  /** has been spawned in some level of this game: its parms are worth keeping */
  declare enteredGame: boolean;
  declare until: number;
  /** hostTiming.realtime when the hold began: the longest held goes first */
  declare since: number;
  /** held, and the edict is still its player's in this level (not a new one) */
  declare inLevel: boolean;
  /**
   * The secret of the hello this client came in with (copied from its
   * socket), which names its place while its connection is down. Per client
   * only: never logged, listed, saved or recorded. Cleared when the slot is
   * freed for good.
   */
  declare secret: Uint8Array | null;
  /** it signs on again to the level it plays (svReconnect) */
  declare rejoining: boolean;
  /** the cl.intermission it had when it did, 0 for none */
  declare rejoinIntermission: number;

  constructor() {
    this.held = false;
    this.enteredGame = false;
    this.until = 0;
    this.since = 0;
    this.inLevel = false;
    this.secret = null;
    this.rejoining = false;
    this.rejoinIntermission = 0;
  }
}

/** Not in C: how far a client has signed on to this level */
export class ClientSignon {
  /**
   * It has been sent an svc_signonnum and hasn't answered it (prespawn, spawn
   * or begin). Never more than one at a time.
   */
  declare owed: boolean;
  /**
   * How far it has signed on to this level: 0 sent the serverinfo, 1 prespawn
   * taken, 2 spawn taken, 3 begin taken. Each command needs the stage before
   * it (prespawn 0, spawn 1, begin 2); a serverinfo sets 0.
   */
  declare stage: number;
  /** its serverinfo waits for that answer (svStartSignon) */
  declare serverinfoHeld: boolean;

  constructor() {
    this.owed = false;
    this.stage = 0;
    this.serverinfoHeld = false;
  }
}

/** Not in C: a pmove step's state, kept by the engine (pmove.ts) */
export class ClientPmove {
  /** @see Quakespasm-Spiked Quake/progs.h edict_t.onladder */
  declare onladder: boolean;
  /**
   * The jump button, held since the last jump (BUTTON_JUMP or 0): a pmove
   * step's oldbuttons. The engine owns it, as QW's client_t.oldbuttons,
   * because id1's PlayerJump clears FL_JUMPRELEASED and button2.
   * @see QW/server/server.h client_t.oldbuttons
   */
  declare jumpHeld: number;
  /** Seconds of pmove's water jump left, a pmove step's waterjumptime */
  declare waterJumpTime: number;
  /** The entgravity its last _movevars carried (svCheckEntGravity) */
  declare entgravitySent: number;
  /**
   * The box (mins then maxs) of its last pmove step: a change of size is
   * checked for being stuck (physics.ts svPmoveStep). Starts standard.
   */
  declare box: Float32Array;

  constructor() {
    this.box = new Float32Array([-16, -16, -24, 16, 16, 32]);
    this.onladder = false;
    this.jumpHeld = 0;
    this.waterJumpTime = 0;
    this.entgravitySent = 1;
  }
}

/** Not in C (teleport.ts): the turns of a client's view */
export class ClientTeleport {
  /**
   * The number of the newest turn of the view, the newest one the client's
   * moves say it has seen, and by number (TELEPORT_RING of each) each turn's
   * kind (TURN_*), rotation (4 floats, the identity until a turn fills it),
   * for a TURN_PORTAL the sequence of the move that crossed, and for a
   * TURN_SET the angles it set (3)
   */
  declare count: number;
  declare seen: number;
  /** How many turns have been numbered since svTeleportReset, up to 255 */
  declare numbered: number;
  declare kind: Uint8Array;
  declare turn: Float32Array;
  declare move: Uint16Array;
  declare angles: Float32Array;
  /**
   * The move whose portal crossing is the newest turn, while the move runs
   * (a second crossing in its steps joins it), else -1; and whether the step
   * just run crossed, so its move's next steps go on turned
   */
  declare portalTurnMove: number;
  declare portalStepTurned: boolean;

  constructor() {
    this.count = 0;
    this.seen = 0;
    this.numbered = 0;
    this.kind = new Uint8Array(TELEPORT_RING);
    this.turn = new Float32Array(TELEPORT_RING * 4);
    for (let i = 3; i < TELEPORT_RING * 4; i += 4) this.turn[i] = 1;
    this.move = new Uint16Array(TELEPORT_RING);
    this.angles = new Float32Array(TELEPORT_RING * 3);
    this.portalTurnMove = -1;
    this.portalStepTurned = false;
  }
}

/** Not in C (antilag.ts svAntilagNoteAck): the snapshots a client acknowledged */
export class ClientAntilag {
  /** When the newest snapshot the client acknowledged was sent, or -1 before one */
  declare ackTime: number;
  /** The mean interval between the acknowledged snapshots before it */
  declare interval: number;

  constructor() {
    this.ackTime = -1;
    this.interval = 0;
  }
}

/** Not in C: a client's moves as they run on the server (client_move.ts) */
export class ClientMove {
  /** The newest clc_move's sequence (16 bits), or -1 before one */
  declare sequence: number;
  /**
   * Revision 5 (not in C): the client's moves run one by one as they arrive
   * (client_move.ts svRunCmd), so svPhysics leaves its player alone. False
   * until its first move, and for a client that never sends any.
   */
  declare runs: boolean;
  /** The seconds its moves have run, on client_move.ts's move clock */
  declare cmdTime: number;
  /**
   * How far cmdTime runs ahead of the move clock, averaged over about
   * SV_MOVE_LEAD_SMOOTH seconds (client_move.ts svUpdateMoveAge)
   */
  declare lead: number;
  /**
   * Seconds its player's state is behind this tick, from where this tick's
   * moves left cmdTime against lead: negative is ahead. 0 for a client whose
   * moves don't run as they arrive.
   */
  declare age: number;
  /** Where the other clients are sent its player this tick, and that tick */
  declare tickOrigin: Float32Array;
  declare tickOriginTime: number;
  /** The flood limit's bucket: moves allowed now, and when it was filled */
  declare tokens: number;
  declare tokenTime: number;
  /** Moves the flood limit has ignored */
  declare limited: number;
  /**
   * Web-only: the last move read, for svWritePlayersToClient. Zero until the
   * client's first clc_move, and reset with the rest when a slot is reused.
   */
  declare last: {
    angles: Float32Array;
    forwardmove: number;
    sidemove: number;
    upmove: number;
    buttons: number;
    impulse: number;
  };

  constructor() {
    this.sequence = -1;
    this.runs = false;
    this.cmdTime = 0;
    this.lead = 0;
    this.age = 0;
    this.tickOrigin = new Float32Array(3);
    this.tickOriginTime = -1;
    this.tokens = SV_MOVE_FLOOD_BURST;
    this.tokenTime = 0;
    this.limited = 0;
    this.last = {
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
      impulse: 0,
    };
  }
}

/**
 * Not in C: a client's byte budget (the `rate` command) and its packet and
 * command limits
 */
export class ClientRate {
  /** The byte budget, bytes a second */
  declare bytesPerSec: number;
  /** QW netchan_t.cleartime: when the bytes sent have drained, netTime */
  declare cleartime: number;
  /** Snapshots held back since the last one sent (svc_chokecount) */
  declare chokecount: number;
  /** The sendpacket limit's bucket: packets allowed now, and when it was filled */
  declare packetTokens: number;
  declare packetTime: number;
  /** The command flood limit's bucket: commands allowed now, and when filled */
  declare commandTokens: number;
  declare commandTime: number;

  constructor() {
    this.bytesPerSec = SV_RATE_DEFAULT;
    this.cleartime = 0;
    this.chokecount = 0;
    this.packetTokens = ICARO_PACKET_BURST;
    this.packetTime = 0;
    this.commandTokens = SV_COMMAND_FLOOD_BURST;
    this.commandTime = 0;
  }
}

/** Not in C: a client's CSQC entity updates (csqc.ts) */
export class ClientCsqc {
  /**
   * The client sent enablecsqc: its program takes CSQC entities, so it gets a
   * SendEntity edict as an update and not as a packet entity.
   * @see Quakespasm-Spiked Quake/server.h client_t.csqcactive
   */
  declare active: boolean;
  /**
   * The SendFlags each entity has pending for this client, with
   * SV_CSQC_PRESENT and SV_CSQC_REMOVE; null until enablecsqc.
   * @see Quakespasm-Spiked Quake/server.h client_t.pendingcsqcentities_bits
   */
  declare bits: Uint32Array | null;
  /** The newest outgoing sequence the client has acknowledged */
  declare lastAck: number;
  /**
   * Where the csprogs.dat download is (ICARO_EXT_CSDOWNLOAD): CSDOWNLOAD_NONE,
   * CSDOWNLOAD_REFUSE for a refusal still to send, else the next byte offset
   * to send
   */
  declare downloadPos: number;

  constructor() {
    this.active = false;
    this.bits = null;
    this.lastAck = -1;
    this.downloadPos = CSDOWNLOAD_NONE;
  }
}

/**
 * Flood protection, from QW's client_t (QW/server/server.h) and its name spam
 * check (QW/server/sv_main.c SV_ExtractFromUserinfo). server/commands/chat.ts
 * hostChatFlooded, hostNameFlooded and hostColorFlooded use them.
 */
export class ClientFlood {
  /** realtime of recent chat lines */
  declare whensaid: Float64Array;
  declare whensaidhead: number;
  /** realtime the client may talk again */
  declare lockedtill: number;
  declare lastnametime: number;
  declare lastnamecount: number;
  /** Icaro: the same check for color */
  declare lastcolortime: number;
  declare lastcolorcount: number;

  constructor() {
    this.whensaid = new Float64Array(10);
    this.whensaidhead = 0;
    this.lockedtill = 0;
    this.lastnametime = 0;
    this.lastnamecount = 0;
    this.lastcolortime = 0;
    this.lastcolorcount = 0;
  }
}

/**
 * @see WinQuake/server.h client_t
 *
 * The fields from C keep their names; what Icaro adds is in the records
 * (hold, signon, pmove, teleport, antilag, move, rate, csqc, flood), each
 * made here so `Object.assign(client, new Client())` resets all of it.
 */
export class Client {
  declare active: boolean;
  declare spawned: boolean;
  /**
   * PutClientInServer has been asked for since the last serverinfo.
   * @see Quakespasm-Spiked Quake/server.h client_t.knowntoqc
   */
  declare knowntoqc: boolean;
  declare dropasap: boolean;
  declare privileged: boolean;
  declare sendsignon: number;
  declare signonidx: number;
  /** the next sv.particlePrecache entry to send while signing on */
  declare particleidx: number;
  /** the next sv.latePrecache entry to send */
  declare lateidx: number;
  /** @see WinQuake/server.h client_t.last_message */
  declare lastMessage: number;
  declare netconnection: NetSocket | null;
  declare cmd: { forwardmove: number; sidemove: number; upmove: number };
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
  /**
   * Not in C. outgoingSequence when the client began this level: a clc_delta
   * for a snapshot before it is for the last level's, and is ignored
   */
  declare levelSequence: number;
  /** @see QW/client/net.h netchan_t.outgoing_sequence */
  declare outgoingSequence: number;
  declare peCursor: number;
  declare frames: ClientFrame[];
  declare hold: ClientHold;
  declare signon: ClientSignon;
  declare pmove: ClientPmove;
  declare teleport: ClientTeleport;
  declare antilag: ClientAntilag;
  declare move: ClientMove;
  declare rate: ClientRate;
  declare csqc: ClientCsqc;
  declare flood: ClientFlood;

  constructor() {
    this.active = false; // false = client is free
    this.spawned = false; // false = don't send datagrams
    this.knowntoqc = false;
    this.dropasap = false; // has been told to go to another level
    this.privileged = false; // can execute any host command
    this.sendsignon = PRESPAWN_DONE; // only valid before spawned
    this.signonidx = 0; // next sv.signonBuffers entry to send
    this.particleidx = 1;
    this.lateidx = 0;

    this.lastMessage = 0; // reliable messages must be sent periodically

    this.netconnection = null; // struct qsocket_s * -- communications handle

    // usercmd_t -- movement. A struct inside client_t in C, zeroed by
    // svConnectClient's memset, so a client that spawns before its first
    // clc_move thinks with no movement rather than reading null.
    this.cmd = { forwardmove: 0, sidemove: 0, upmove: 0 };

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
    this.levelSequence = 0;
    this.outgoingSequence = 0; // incremented each frame we send to this client
    this.peCursor = 0; // entity number the next packetentities starts at after an overflow
    this.frames = [];
    for (let i = 0; i < PE_UPDATE_BACKUP; i++) {
      this.frames.push(new ClientFrame());
    }

    this.hold = new ClientHold();
    this.signon = new ClientSignon();
    this.pmove = new ClientPmove();
    this.teleport = new ClientTeleport();
    this.antilag = new ClientAntilag();
    this.move = new ClientMove();
    this.rate = new ClientRate();
    this.csqc = new ClientCsqc();
    this.flood = new ClientFlood();
  }
}

// Global server state

export const svs = new ServerStatic(); // persistant server info
export const sv = new Server(); // local server

/**
 * The server VM's Server, which is its edict table (svQcvm.edictTable, bound
 * by the wiring): what the server's builtins read of the server. Tests that
 * stand in another one bind it (tests/support/server_state.ts).
 */
export function svServer(): Server {
  return svQcvm.edictTable as Server;
}

/**
 * What the server reads of the local player's client, wherever it runs. The
 * host fills it: src/host/local_player.ts's LocalClient has the fields'
 * meanings, which src/server/ can't import.
 */
export interface LocalClientView {
  readonly present: boolean;
  readonly inGame: boolean;
  readonly signedOn: boolean;
  readonly intermission: number;
  readonly levelName: string;
  readonly killedMonsters: number;
  readonly totalMonsters: number;
}

/** The server's one call into the host: the local player's client. */
export const localClientPort: { localClient(): LocalClientView } = {
  localClient: () => sysError("LocalClient: not registered"),
};

/** Fills localClientPort; the wiring calls it (src/wire/server.ts). */
export function localClientInstall(localClient: () => LocalClientView): void {
  localClientPort.localClient = localClient;
}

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

/**
 * sv_user.c's sv_player: the edict of host_client, set by SV_RunClients. Not a
 * field of sv, which svClearServer resets.
 * @see WinQuake/sv_user.c sv_player
 */
export const svUser: { svPlayer: Edict | null } = { svPlayer: null };

// The host timing is hostTiming's (sim/frame_clock.ts). C's host_client is the
// client of the command context a handler is given (cmd_state.ts).

/**
 * What svDropClient does with a client whose connection is lost (not in C):
 * None drops it; Hold keeps its place instead (svHoldClient) if it can, as a
 * transport that closed; Silent is Hold for a transport that went silent (a
 * send that failed), which is held for sv_holdtime.
 */
export const DropHold = {
  None: 0,
  Hold: 1,
  Silent: 2,
} as const;
export type DropHold = typeof DropHold[keyof typeof DropHold];

/**
 * Not in C: whether a client's player runs in the level: a connected client,
 * or a held one, which behaves as a connected client that sends no moves
 * (QuakeC, physics and what other clients are sent); only its socket is gone.
 */
export function svClientPlays(client: Client): boolean {
  return client.active ||
    (client.hold.held === true && client.hold.inLevel === true);
}
