// Origin: WinQuake/sv_main.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/sv_main.c; QW/server/sv_init.c
// Spawning a new level.

import { SV_DELTA_MAX_BYTES, svWriteDeltaFromNull } from "./entity_delta.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { msgWriteByte, msgWriteShort } from "../net/msg_write.ts";
import { cvarSet, cvarSetValue } from "../console/cvar.ts";
import {
  ENTALPHA_DEFAULT,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_MODELS,
  SOLID_BSP,
} from "../sim/limits.ts";
import {
  CSPROGS_MAX_BYTES,
  svc_icaro_baseline,
} from "../net/protocol/protocol_defs.ts";
import { sv, svClearServer, svs } from "./state.ts";
import { coop, deathmatch, skill } from "../sim/rules_cvars.ts";
import {
  MOVETYPE_PUSH,
  ss_active,
  ss_loading,
} from "../sim/edict_constants.ts";
import { hostname } from "../net/socket.ts";
import { svClearDatagramMarks } from "./messages.ts";
import {
  comLoadCsprogs,
  comLoadFile,
  comReleaseOtherMaps,
} from "../fs/game_files.ts";
import { comBlockChecksum } from "../util/mdfour.ts";
import { vectorCopy } from "../sim/mathlib.ts";
import { modForName } from "../sim/model/load.ts";
import { mod_brush } from "../sim/model/types.ts";
import type { Model } from "../sim/model/types.ts";
import { comCatchHostError } from "../net/sizebuf.ts";
import { svToShutdown } from "./host.ts";
import { edClearEdict, edMaxEdicts, nomonsters } from "../vm/edict.ts";
import { edLoadFromFile, edNewString } from "../vm/edict_text.ts";
import { prAllocEdicts, prLoadProgs } from "../vm/progs_init.ts";
import { prEdictNum } from "../vm/edict_mem.ts";
import { prGetString } from "../vm/progs_strings.ts";
import { prGlobalStruct, progsDeps, qcvm, serverSkill } from "../vm/progs.ts";
import { svClearWorld } from "../sim/world.ts";
import { svClearPhysicsScratch, svPhysics } from "./physics.ts";
import { svPmoveNewLevel } from "./pmove_driver.ts";
import { svOverridesNewLevel } from "./qc_overrides.ts";
import { svClearEntityCandidates } from "./candidates.ts";
import { svClearPlayerScratch } from "./player.ts";
import { svClearMoveScratch } from "./monster_move.ts";
import { svClearBuiltinScratch } from "./builtins/server_builtins.ts";
import { svAntilagClear } from "./antilag.ts";
import { svLoadNav } from "./nav_graph.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { perfMark, perfMeasure } from "../platform/perf_marks.ts";
import { svAddSignonBuffer, svReserveSignonSpace } from "./signon_buffer.ts";
import { svClearBoundsPending, svModelIndex } from "./precache.ts";
import { svAllocFatPVS, svParseSkyRoom } from "./pvs.ts";
import { svResetPlayerModel } from "./entity_send.ts";
import { svResetPusherMarks } from "./pusher_stop.ts";
import { localmodels, svMainDeps, svPlayerModel } from "./server_init.ts";
import { svSnapshotMovevars, svStartSignon } from "./signon.ts";
import { svSendReconnect } from "./client_drop.ts";

// Module-level state

// The edicts svSpawnServer allocates up front; more are added on demand
// (edict_mem.ts edGrowEdicts). Not in C, which allocates sv.max_edicts.
const SV_INITIAL_EDICTS = 1024;

// SERVER SPAWNING

/** @see WinQuake/sv_main.c SV_CreateBaseline */
function svCreateBaseline() {
  for (let entnum = 0; entnum < sv.numEdicts; entnum++) {
    const svent = prEdictNum(entnum);
    if (!svent || svent.free) {
      continue;
    }
    if (entnum > svs.maxclients && (!svent.v || !svent.v.modelindex)) {
      continue;
    }

    // create entity baseline
    if (svent.v) {
      vectorCopy(svent.v.origin, svent.baseline.origin);
      vectorCopy(svent.v.angles, svent.baseline.angles);
      svent.baseline.frame = svent.v.frame;
      svent.baseline.skin = svent.v.skin;

      if (entnum > 0 && entnum <= svs.maxclients) {
        svent.baseline.colormap = entnum;
        svent.baseline.modelindex = svModelIndex(svPlayerModel() ?? "");

        svent.baseline.alpha = ENTALPHA_DEFAULT; //johnfitz -- alpha support
      } else {
        svent.baseline.colormap = 0;
        svent.baseline.modelindex = svModelIndex(prGetString(svent.v.model));
        svent.baseline.alpha = svent.alpha; //johnfitz -- alpha support
      }
    }

    // add to the message
    //
    svReserveSignonSpace(1 + 2 + SV_DELTA_MAX_BYTES);
    msgWriteByte(sv.signon!, svc_icaro_baseline);
    msgWriteShort(sv.signon!, entnum);
    svWriteDeltaFromNull(svent.baseline, sv.signon!);
  }
}

/**
 * Why the map can't be played, or null when its file loads: the check of
 * svSpawnServer's world model, made before the running level is touched, so a
 * level change that would fail can be refused. Not in C, which finds out
 * after the old level is gone. The model it loads stays in the cache until
 * the next level clears it.
 */
export function svMapProblem(server: string): string | null {
  const name = "maps/" + server + ".bsp";
  let world: Model | null = null;
  const problem = comCatchHostError(() => {
    world = modForName(name, true);
  });
  if (problem !== null) return problem;
  if (world === null || (world as Model).type !== mod_brush) {
    return name + " is not a Quake map";
  }
  // the world's hulls are walked as soon as a player joins; a headnode past
  // its tree (or a tree with no nodes) would stop the level then
  const hulls = (world as Model).hulls;
  for (let h = 0; h < 3; h++) {
    const hull = hulls[h];
    if (hull.firstclipnode >= 0 && hull.firstclipnode > hull.lastclipnode) {
      return name + " has a bad headnode in hull " + h;
    }
  }
  return null;
}

let svSpawnNotice: ((server: string) => void) | null = null;

/** Web-only: called before a map loads (server_worker.ts). null stops it. */
export function svSetSpawnNotice(
  notice: ((server: string) => void) | null,
): void {
  svSpawnNotice = notice;
}

/**
 * This is called at the start of each level
 * @see WinQuake/sv_main.c SV_SpawnServer
 */
export function svSpawnServer(server: string): void {
  if (svSpawnNotice !== null) svSpawnNotice(server);
  perfMark("sv-spawn-start");
  // let's not have any servers with no name
  if (hostname.string.length === 0) {
    cvarSet("hostname", "UNNAMED");
  }

  conDPrintf("SpawnServer: " + server + "\n");
  svs.changelevelIssued = false; // now safe to issue another

  // Reset cached player model index so it's re-looked-up for the new map
  svResetPlayerModel();
  svResetPusherMarks(); // not in C: the last level's pushers
  svClearBoundsPending(); // not in C: the last level's late-model marks
  svAntilagClear(); // not in C: the last level's players

  // tell all connected clients that we are going to a new level
  if (sv.active) {
    svSendReconnect();
  }

  // make cvars consistant
  if (coop.value) {
    cvarSetValue("deathmatch", 0);
  }
  serverSkill.current = (skill.value + 0.5) | 0;
  if (serverSkill.current < 0) {
    serverSkill.current = 0;
  }
  if (serverSkill.current > 3) {
    serverSkill.current = 3;
  }

  cvarSetValue("skill", serverSkill.current);

  // set up the new server
  svMainDeps.hostClearMemory();

  // clear the server struct
  svClearServer();

  sv.name = server;
  sv.modelname = "maps/" + server + ".bsp";

  // load progs to get entity field count
  const progsData = comLoadFile("progs.dat");
  prLoadProgs(progsData);
  svOverridesNewLevel(); // its input_* globals
  perfMeasure("sv-progs", "sv-spawn-start");

  // Not in C: the client program's identity, for the hello. QSS reads the
  // file at the same point and keeps its hash in the serverinfo (*csprogs).
  const csprogs = comLoadCsprogs();
  if (csprogs !== null) {
    const bytes = new Uint8Array(csprogs);
    sv.csprogsHash = comBlockChecksum(bytes);
    sv.csprogsSize = csprogs.byteLength;
    // kept for ICARO_EXT_CSDOWNLOAD, unless it is more than a client takes
    sv.csprogsData = bytes.length <= CSPROGS_MAX_BYTES ? bytes : null;
  }

  // allocate server memory
  sv.maxEdicts = edMaxEdicts(); //johnfitz -- max_edicts cvar

  // Allocate edicts array using entityfields from loaded progs. As in C the
  // field data is one block of sv.maxEdicts rows, but only the first
  // SV_INITIAL_EDICTS records: prEdictNum and edAlloc grow the array up to
  // sv.maxEdicts (edict_mem.ts edGrowEdicts).
  const entityfields = qcvm.progs ? qcvm.progs.entityfields : 105; // 105 is default for standard Quake
  sv.edicts = prAllocEdicts(
    Math.min(SV_INITIAL_EDICTS, sv.maxEdicts),
    entityfields,
    sv.maxEdicts,
  );

  // set up sizebuf data pointers
  sv.datagram.maxsize = MAX_DATAGRAM;
  sv.datagram.cursize = 0;
  svClearDatagramMarks(); // PROTO-1
  sv.datagram.data = sv.datagramBuf;
  sv.datagram.allowoverflow = true; // unreliable messages can be dropped

  sv.reliableDatagram.maxsize = MAX_DATAGRAM_ID; // id's size, see constants.ts
  sv.reliableDatagram.cursize = 0;
  sv.reliableDatagram.data = sv.reliableDatagramBuf;
  sv.reliableDatagram.allowoverflow = true; // will be copied to client reliables

  svAddSignonBuffer();

  // leave slots at start for clients only
  sv.numEdicts = svs.maxclients + 1;
  sv.reservedEdicts = sv.numEdicts; // edAlloc leaves the world and the clients
  for (let i = 0; i < svs.maxclients; i++) {
    const ent = prEdictNum(i + 1);
    svs.clients[i].edict = ent;
  }
  // slots past a lowered maxplayers keep no edict, nor so the last map's
  // word block; a client gets its edict when it connects (signon.ts)
  for (let i = svs.maxclients; i < svs.clients.length; i++) {
    svs.clients[i].edict = null;
  }
  // nor does the scratch that moves and sends use (not in C, whose scratch
  // is on the stack); svClearWorld clears world.ts's
  svClearEntityCandidates();
  svClearPhysicsScratch();
  svClearPlayerScratch();
  svClearMoveScratch();
  svClearBuiltinScratch();

  sv.state = ss_loading;
  sv.paused = false;
  sv.nomonsters = nomonsters.value !== 0; // Ironwail: latched for the whole map
  sv.time = 1.0;

  sv.name = server;
  sv.modelname = "maps/" + server + ".bsp";

  perfMark("sv-bsp-start");
  sv.worldmodel = modForName(sv.modelname, false);
  perfMeasure("sv-bsp", "sv-bsp-start");
  // not in C, which runs on with the model: a file of another kind, such as a
  // Quake II map, which only warns
  if (sv.worldmodel === null || sv.worldmodel.type !== mod_brush) {
    sv.active = false;
    const message = "Couldn't spawn server " + sv.modelname;
    // Not in C: clients that were told to reconnect would wait for the level
    if (svToShutdown()) progsDeps.hostError(message);
    conPrintf(message + "\n");
    return;
  }

  comReleaseOtherMaps(sv.modelname); // not in C, which frees the hunk
  sv.models[1] = sv.worldmodel;
  svAllocFatPVS(sv.worldmodel);

  // clear world interaction links
  svClearWorld(sv.world);

  sv.soundPrecache[0] = "";
  sv.modelPrecache[0] = "";
  sv.modelPrecache[1] = sv.modelname;

  // Neither id's C nor Ironwail checks this, and both run past
  // modelPrecache and localmodels on a map with MAX_MODELS or more
  // submodels. A hostError instead (deliberate deviation).
  if (sv.worldmodel.numsubmodels > MAX_MODELS - 1) {
    progsDeps.hostError(
      "SV_SpawnServer: too many submodels (%d, max = %d)",
      sv.worldmodel.numsubmodels,
      MAX_MODELS - 1,
    );
  }

  for (let i = 1; i < sv.worldmodel.numsubmodels; i++) {
    sv.modelPrecache[1 + i] = localmodels[i];
    sv.models[i + 1] = modForName(localmodels[i], false);
  }

  // load the rest of the entities
  const ent = prEdictNum(0);
  edClearEdict(ent);
  ent.free = false;

  if (ent.v) {
    ent.v.model = edNewString(sv.worldmodel.name);
    ent.v.modelindex = 1; // world model
    ent.v.solid = SOLID_BSP;
    ent.v.movetype = MOVETYPE_PUSH;

    if (coop.value) {
      prGlobalStruct().coop = coop.value;
    } else {
      prGlobalStruct().deathmatch = deathmatch.value;
    }

    prGlobalStruct().mapname = edNewString(sv.name);
  }

  // serverflags are for cross level information (sigils)
  if (qcvm.prGlobalStruct) {
    qcvm.prGlobalStruct.serverflags = svs.serverflags;
  }

  sv.skyroomPos = svParseSkyRoom(sv.worldmodel?.entities);

  if (sv.worldmodel && sv.worldmodel.entities) {
    edLoadFromFile(sv.worldmodel.entities);
  }
  svLoadNav(); // not in C: the 2021 rerelease's graph, against the spawned entities
  comReleaseOtherMaps(sv.modelname); // and the files of the models precached since
  perfMeasure("sv-entities", "sv-spawn-start");

  svPmoveNewLevel();
  sv.active = true;
  svs.spawncount++; // QW/server/sv_init.c SV_SpawnServer

  // all setup is completed, any further precache statements are errors
  sv.state = ss_active;

  // clients get the current movevars in serverinfo
  svSnapshotMovevars();

  // run two frames to allow everything to settle
  hostTiming.hostFrametime = 0.1;
  svPhysics();
  svPhysics();

  // create a baseline for more efficient communications
  svCreateBaseline();
  perfMeasure("sv-spawn", "sv-spawn-start");

  // johnfitz -- warn if signon buffer larger than standard server can handle
  // (Ironwail's Con_DWarning; the port has no Con_DWarning, so Con_DPrintf
  // with the same text). This server splits the signon, so these are
  // warnings about other engines (e.g. a demo of the map played elsewhere),
  // as in Ironwail, not limits here.
  let signonsize = 0;
  for (let i = 0; i < sv.numSignonBuffers; i++) {
    signonsize += sv.signonBuffers[i].cursize;
  }
  if (signonsize > 64000 - 2) {
    conDPrintf(
      "\x02Warning: %i byte signon buffer exceeds QS limit of 63998.\n",
      signonsize,
    );
  } else if (signonsize > 8000 - 2) { // max size that will fit into 8000-sized client->message buffer with 2 extra bytes on the end
    conDPrintf(
      "\x02Warning: %i byte signon buffer exceeds standard limit of 7998.\n",
      signonsize,
    );
  }
  // johnfitz

  // send serverinfo to all connected clients
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client.active) {
      svStartSignon(client);
    } else if (client.hold.held) {
      // its player isn't in this level: it joins the slot, with its parms
      // (svSaveSpawnparms), when it comes back
      client.hold.inLevel = false;
      client.spawned = false;
      client.knowntoqc = false;
      client.hold.rejoining = false;
    }
  }

  conDPrintf("Server spawned.\n");
}
