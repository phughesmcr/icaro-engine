// Origin: WinQuake/client.h; Ironwail Quake/client.h
// client structures and definitions

import {
  DLight,
  Efrag,
  Entity,
  MAX_CL_STATS,
  MAX_DLIGHTS,
  MAX_EDICTS,
  MAX_MODELS,
  MAX_SOUNDS,
  MAX_VISEDICTS,
} from "../common/engine_defs.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import { PacketEntities } from "../common/protocol_defs.ts";
import { SizeBuf } from "../common/common.ts";
import type { model_t } from "../model/mod_types.ts";
import type { qsocket_t } from "../net/net.ts";
import type { Sfx } from "../sound/sound.ts";
import {
  ca_connected,
  ca_disconnected,
  MAX_DEMOS,
} from "../host/client_host.ts";

export { DLight, Efrag, Entity, MAX_DLIGHTS, MAX_VISEDICTS };

// client.h's connection states, SIGNONS and MAX_DEMOS live in client_host.ts,
// which the host reads them from without importing the client
export {
  ca_connected,
  ca_dedicated,
  ca_disconnected,
  MAX_DEMOS,
  SIGNONS,
} from "../host/client_host.ts";

// Deliberate deviation: the limits below are raised to Ironwail's values
// (id: MAX_BEAMS 24, MAX_TEMP_ENTITIES 64, MAX_STATIC_ENTITIES 128,
// MAX_VISEDICTS 256) so larger maps don't drop entities.
export const MAX_BEAMS = 32;
export const MAX_EFRAGS = 640; // more are allocated on demand (gl_refrag.ts R_GetEfrag)
export const MAX_TEMP_ENTITIES = 256; // lightning bolts, etc
// torches, etc: made at start; clParseStatic adds more as a map needs them
export const MAX_STATIC_ENTITIES = 4096;

export const MAX_MAPSTRING = 2048;
export const MAX_DEMONAME = 16;

export const NAME_LENGTH = 64;

// color shifts
export const CSHIFT_CONTENTS = 0;
export const CSHIFT_DAMAGE = 1;
export const CSHIFT_BONUS = 2;
export const CSHIFT_POWERUP = 3;
export const NUM_CSHIFTS = 4;

/** @see WinQuake/client.h usercmd_t */
export class Usercmd {
  declare viewangles: Float32Array;
  declare forwardmove: number;
  declare sidemove: number;
  declare upmove: number;

  constructor() {
    this.viewangles = new Float32Array(3);

    // intended velocities
    this.forwardmove = 0;
    this.sidemove = 0;
    this.upmove = 0;
  }
}

/** @see WinQuake/client.h lightstyle_t */
export class LightStyle {
  declare length: number;
  declare map: string;

  constructor() {
    this.length = 0;
    this.map = "";
  }
}

/** @see WinQuake/client.h scoreboard_t */
export class Scoreboard {
  declare name: string;
  declare entertime: number;
  declare frags: number;
  declare colors: number;
  declare translations: Uint8Array;

  constructor() {
    this.name = "";
    this.entertime = 0;
    this.frags = 0;
    this.colors = 0; // two 4 bit fields
    this.translations = new Uint8Array(256); // VID_GRADES * 256 simplified
  }
}

/** @see WinQuake/client.h cshift_t */
export class CShift {
  declare destcolor: Int32Array;
  declare _percent: Int32Array;

  constructor() {
    this.destcolor = new Int32Array(3);
    // C: int percent. Stored in an Int32Array so every write truncates
    // like the C float->int conversion (e.g. V_UpdatePalette's
    // percent -= host_frametime*150 drops by whole units per frame).
    this._percent = new Int32Array(1); // 0-256
  }

  get percent(): number {
    return this._percent[0];
  }

  set percent(value: number) {
    this._percent[0] = value;
  }
}

/** @see WinQuake/client.h beam_t */
export class Beam {
  declare entity: number;
  declare model: model_t | null;
  declare endtime: number;
  declare start: Float32Array;
  declare end: Float32Array;
  /**
   * The particle effect drawn along it in place of its models, if one is loaded
   * @see Quakespasm-Spiked Quake/client.h beam_t.trailname
   */
  declare trailName: string;

  constructor() {
    this.entity = 0;
    this.model = null;
    this.endtime = 0;
    this.start = new Float32Array(3);
    this.end = new Float32Array(3);
    this.trailName = "";
  }
}

/** @see WinQuake/client.h kbutton_t */
export class KButton {
  declare down: Int32Array;
  declare state: number;

  constructor() {
    this.down = new Int32Array(2); // key nums holding it down
    this.state = 0; // low bit is down state
  }
}

// packet_entities_t lives in quakedef.ts, next to entity_state_t, so the
// server's ClientFrame can share it
export { PacketEntities };

// the ClientStatic structure is persistant through an arbitrary number
// of server connections
/** @see WinQuake/client.h client_static_t */
export class ClientStatic {
  /** ca_dedicated, ca_disconnected or ca_connected (client_host.ts) */
  declare state: number;
  declare mapstring: string;
  declare spawnparms: string;
  declare demonum: number;
  declare demos: string[];
  declare demorecording: boolean;
  /**
   * Recording started mid-game under PROTOCOL_ICARO: ask for no delta until a
   * full packetentities arrives
   *
   * @see QW/client/client.h client_static_t.demowaiting
   */
  declare demowaiting: boolean;
  declare demoplayback: boolean;
  declare timedemo: boolean;
  declare demopaused: boolean;
  declare forcetrack: number;
  /** C: FILE *demofile. Port: true while recording (CL_Record_f), else null */
  declare demofile: boolean | null;
  declare demodata: Uint8Array | null;
  declare demopos: number;
  /** @see WinQuake/client.h client_static_t.td_lastframe */
  declare tdLastframe: number;
  /** @see WinQuake/client.h client_static_t.td_startframe */
  declare tdStartframe: number;
  /** @see WinQuake/client.h client_static_t.td_starttime */
  declare tdStarttime: number;
  declare signon: number;
  declare netcon: qsocket_t | null;
  declare message: SizeBuf;

  constructor() {
    this.state = ca_disconnected;

    // personalization data sent to server
    this.mapstring = "";
    this.spawnparms = ""; // to restart a level

    // demo loop control
    this.demonum = 0; // C global is zero-initialized; -1 means don't play demos
    this.demos = new Array(MAX_DEMOS).fill(""); // when not playing

    // demo recording info must be here, because record is started before
    // entering a map (and clearing ClientState)
    this.demorecording = false;
    this.demowaiting = false;
    this.demoplayback = false;
    this.timedemo = false;
    this.demopaused = false; // Ironwail client.h: demo playback paused (cl_demo.ts, host_cmd.ts)
    this.forcetrack = -1; // -1 = use normal cd track
    this.demofile = null; // ArrayBuffer or file handle
    this.demodata = null; // Uint8Array for demo file data
    this.demopos = 0; // current read position in demo data
    this.tdLastframe = 0; // to meter out one message a frame
    this.tdStartframe = 0; // host_framecount at start
    this.tdStarttime = 0; // realtime at second frame of timedemo

    // connection information
    this.signon = 0; // 0 to SIGNONS
    this.netcon = null;
    this.message = new SizeBuf(); // writing buffer to send to server
  }
}

// the ClientState structure is wiped completely at every
// server signon
/** @see WinQuake/client.h client_state_t */
export class ClientState {
  declare movemessages: number;
  declare cmd: Usercmd;
  declare stats: Int32Array;
  /** Ironwail: the stats as floats (//st can carry a fraction) */
  declare statsf: Float32Array;
  /** Ironwail: the string stats (//sts), "" for none */
  declare statss: string[];
  /** the server's ping sample in ms, which arrives as stat STAT_PING */
  declare serverPing: number;
  declare items: number;
  /** @see WinQuake/client.h client_state_t.item_gettime */
  declare itemGettime: Float32Array;
  declare faceanimtime: number;
  declare cshifts: CShift[];
  /** @see WinQuake/client.h client_state_t.prev_cshifts */
  declare prevCshifts: CShift[];
  declare mviewangles: [Float32Array, Float32Array];
  declare viewangles: Float32Array;
  declare setangles: Float32Array;
  declare mvelocity: [Float32Array, Float32Array];
  declare velocity: Float32Array;
  declare punchangle: Float32Array;
  declare idealpitch: number;
  declare pitchvel: number;
  declare nodrift: boolean;
  declare driftmove: number;
  declare laststop: number;
  declare viewheight: number;
  declare crouch: number;
  /** C qboolean: CL_Clear sets false, svc_setpause stores the byte read */
  declare paused: number; // C qboolean: svc_setpause's byte, or 1 for a paused demo
  declare onground: boolean;
  declare inwater: boolean;
  /** 0, or 1 intermission, 2 finale, 3 cutscene */
  declare intermission: number;
  /** @see WinQuake/client.h client_state_t.completed_time */
  declare completedTime: number;
  declare mtime: Float64Array;
  declare time: number;
  declare oldtime: number;
  /** Ironwail: how far +zoom is in, 0 (fov) to 1 (zoom_fov) */
  declare zoom: number;
  /** Ironwail: 1 zooming in, -1 out, 0 at rest */
  declare zoomdir: number;
  /**
   * Ironwail: the server forces the underwater sound filter (//v_water),
   * though the view isn't in a liquid leaf (a mod's liquid brush entity)
   */
  declare forceunderwater: boolean;
  /** @see WinQuake/client.h client_state_t.last_received_message */
  declare lastReceivedMessage: number;
  /** @see WinQuake/client.h client_state_t.model_precache */
  declare modelPrecache: (model_t | null)[];
  /** @see WinQuake/client.h client_state_t.sound_precache */
  declare soundPrecache: (Sfx | null)[];
  /**
   * Scripted particle effect names by the server's numbers, sparse.
   * @see Quakespasm-Spiked Quake/client.h client_state_t.particle_precache
   */
  declare particlePrecache: string[];
  declare levelname: string;
  declare viewentity: number;
  declare maxclients: number;
  declare gametype: number;
  declare protocol: number;
  declare worldmodel: model_t | null;
  /** @see WinQuake/client.h client_state_t.free_efrags */
  declare freeEfrags: Efrag | null;
  /** @see WinQuake/client.h client_state_t.num_entities */
  declare numEntities: number;
  /** @see WinQuake/client.h client_state_t.num_statics */
  declare numStatics: number;
  declare viewent: Entity;
  declare cdtrack: number;
  declare looptrack: number;
  /** [cl.maxclients], allocated by clParseServerInfo */
  declare scores: Scoreboard[];

  constructor() {
    this.movemessages = 0; // since connecting to this server
    this.cmd = new Usercmd(); // last command sent to the server

    // information for local display
    this.stats = new Int32Array(MAX_CL_STATS); // health, etc
    this.statsf = new Float32Array(MAX_CL_STATS);
    this.statss = new Array<string>(MAX_CL_STATS).fill("");
    this.serverPing = 0;
    this.items = 0; // inventory bit flags
    this.itemGettime = new Float32Array(32); // cl.time of acquiring item, for blinking
    this.faceanimtime = 0; // use anim frame if cl.time < this

    this.cshifts = [];
    this.prevCshifts = [];
    for (let i = 0; i < NUM_CSHIFTS; i++) {
      this.cshifts.push(new CShift());
      this.prevCshifts.push(new CShift());
    }

    // the client maintains its own idea of view angles, which are
    // sent to the server each frame. The server sets punchangle when
    // the view is temporarliy offset, and an angle reset commands at the start
    // of each level and after teleporting.
    this.mviewangles = [new Float32Array(3), new Float32Array(3)]; // during demo playback viewangles is lerped between these
    this.viewangles = new Float32Array(3);
    // port addition: angles of the last svc_setangle. The packet-entity
    // path carries no player angles, so vCalcIntermissionRefdef uses
    // these in place of the server's player angles (see view.ts).
    this.setangles = new Float32Array(3);

    this.mvelocity = [new Float32Array(3), new Float32Array(3)]; // update by server, used for lean+bob (0 is newest)
    this.velocity = new Float32Array(3); // lerped between mvelocity[0] and [1]

    this.punchangle = new Float32Array(3); // temporary offset

    // pitch drifting vars
    this.idealpitch = 0;
    this.pitchvel = 0;
    this.nodrift = false;
    this.driftmove = 0;
    this.laststop = 0;

    this.viewheight = 0;
    this.crouch = 0; // local amount for smoothing stepups

    this.paused = 0; // send over by server
    this.onground = false;
    this.inwater = false;

    this.intermission = 0; // don't change view angle, full screen, etc
    this.completedTime = 0; // latched at intermission start

    this.mtime = new Float64Array(2); // the timestamp of last two messages
    this.time = 0; // clients view of time, should be between
    // servertime and oldservertime to generate
    // a lerp point for other data
    this.oldtime = 0; // previous cl.time, time-oldtime is used
    // to decay light values and smooth step ups
    this.zoom = 0;
    this.zoomdir = 0;
    this.forceunderwater = false;

    this.lastReceivedMessage = 0; // (realtime) for net trouble icon

    // information that is static for the entire time connected to a server
    this.modelPrecache = new Array(MAX_MODELS).fill(null);
    this.soundPrecache = new Array(MAX_SOUNDS).fill(null);
    this.particlePrecache = [];

    this.levelname = ""; // for display on solo scoreboard
    this.viewentity = 0; // clEntities[cl.viewentity] = player
    this.maxclients = 0;
    this.gametype = 0;
    this.protocol = 0; // Fitz/Ironwail cl.protocol: PROTOCOL_VERSION (demos) or PROTOCOL_ICARO

    // refresh related state
    this.worldmodel = null; // clEntities[0].model
    this.freeEfrags = null;
    this.numEntities = 0; // held in clEntities array
    this.numStatics = 0; // held in cl_staticentities array
    this.viewent = new Entity(); // the gun model

    this.cdtrack = 0;
    this.looptrack = 0; // cd audio

    // frag scoreboard
    this.scores = []; // [cl.maxclients] once svc_serverinfo allocates it
  }
}

// Global instances

export const cls = new ClientStatic();
export const cl = new ClientState();

// FIXME: put these on hunk?
/** @see WinQuake/cl_main.c cl_efrags */
export const clEfrags: Efrag[] = [];
for (let i = 0; i < MAX_EFRAGS; i++) clEfrags.push(new Efrag());

// Not in C, which holds MAX_EDICTS entities: with MAX_EDICTS at 32000 the
// array starts at CL_INITIAL_ENTITIES and clEnsureEntities grows it when a
// higher entity number arrives (clEntityNum, packet entities).
export const CL_INITIAL_ENTITIES = 1024;
/** @see WinQuake/cl_main.c cl_entities */
export const clEntities: Entity[] = [];

export function clEnsureEntities(count: number): void {
  if (count > MAX_EDICTS) {
    count = MAX_EDICTS;
  }
  for (let i = clEntities.length; i < count; i++) {
    const ent = new Entity();
    ent._entityIndex = i;
    clEntities.push(ent);
  }
}

clEnsureEntities(CL_INITIAL_ENTITIES);

/** @see WinQuake/cl_main.c cl_static_entities */
export const clStaticEntities: Entity[] = [];
for (let i = 0; i < MAX_STATIC_ENTITIES; i++) {
  clStaticEntities.push(new Entity());
}

/**
 * Every style svc_lightstyle's byte can name, all animated, as in
 * QuakeSpasm-Spiked and FTEQW. The server keeps MAX_LIGHTSTYLES (64), as
 * QuakeSpasm and Ironwail do.
 */
export const MAX_CL_LIGHTSTYLES = 256;
/** @see WinQuake/cl_main.c cl_lightstyle */
export const clLightstyle: LightStyle[] = [];
for (let i = 0; i < MAX_CL_LIGHTSTYLES; i++) {
  clLightstyle.push(new LightStyle());
}

/** @see WinQuake/cl_main.c cl_dlights */
export const clDlights: DLight[] = [];
for (let i = 0; i < MAX_DLIGHTS; i++) clDlights.push(new DLight());

/** @see WinQuake/cl_tent.c cl_temp_entities */
export const clTempEntities: Entity[] = [];
for (let i = 0; i < MAX_TEMP_ENTITIES; i++) {
  clTempEntities.push(new Entity());
}

/** @see WinQuake/cl_tent.c cl_beams */
export const clBeams: Beam[] = [];
for (let i = 0; i < MAX_BEAMS; i++) clBeams.push(new Beam());

/** @see WinQuake/cl_main.c cl_visedicts */
export const clVisedicts: (Entity | null)[] = new Array(MAX_VISEDICTS).fill(
  null,
);

INPUT_RegisterPort({
  cl,
  cls,
  ca_connected,
});
