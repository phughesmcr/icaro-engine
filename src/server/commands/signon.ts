// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c
// Server. prespawn, spawn and begin.

import { sysFloatTime, sysPrintf } from "../../platform/sys.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../../net/msg_write.ts";
import { szClear } from "../../net/sizebuf.ts";
import {
  svc_cutscene,
  svc_finale,
  svc_intermission,
  svc_lightstyle,
  svc_setangle,
  svc_setpause,
  svc_signonnum,
  svc_time,
  svc_updatecolors,
  svc_updatefrags,
  svc_updatename,
  svc_updatestat,
} from "../../net/protocol/protocol_defs.ts";
import {
  MAX_LIGHTSTYLES,
  MAX_SV_LIGHTSTYLES,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
} from "../../sim/limits.ts";
import {
  prEdictNum,
  prEdictToProg,
  prNumForEdict,
} from "../../vm/edict_mem.ts";
import { prGlobalStruct } from "../../vm/progs.ts";
import { prExecuteProgram } from "../../vm/exec.ts";
import { prParmKey } from "../../vm/progdefs.ts";
import { edNewString } from "../../vm/edict_text.ts";
import { svWriteClientdataToMessage } from "../../server/client_data.ts";
import {
  type Client,
  NUM_SPAWN_PARMS,
  PRESPAWN_FLUSH,
  PRESPAWN_SIGNONBUFS,
  sv,
  svs,
  svUser,
} from "../../server/state.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { svTakeSignonAnswer } from "../../server/signon.ts";
import { hostCtxClient } from "./permissions.ts";

/** @see WinQuake/host_cmd.c Host_PreSpawn_f */
export function hostPreSpawnF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    conPrintf("prespawn is not valid from the console\n");
    return;
  }

  const hostClient = hostCtxClient(ctx);
  if (hostClient.spawned) {
    // id's text says "allready"; QuakeSpasm and Ironwail spell it "already"
    conPrintf("prespawn not valid -- already spawned\n");
    return;
  }
  if (svTakeSignonAnswer(hostClient) === false) return;
  // Deviation: a second prespawn would rewind the stage, and the guest could
  // spawn again: ClientConnect and PutClientInServer rerun, "entered the
  // game" is said twice and a rejoining player's kept state is reset. Every
  // path that sends the serverinfo sets the stage to 0 first. Keep this after
  // svTakeSignonAnswer, as for spawn and begin.
  if (hostClient.signon.stage !== 0) {
    conDPrintf("Prespawn not valid -- already taken\n");
    return;
  }
  hostClient.signon.stage = 1;

  // johnfitz/Ironwail: SV_SendClientMessages sends the signon buffers,
  // one per message, then svc_signonnum 2
  hostClient.sendsignon = PRESPAWN_SIGNONBUFS;
  hostClient.signonidx = 0;
  hostClient.particleidx = 1;
  hostClient.lateidx = 0;
}

/**
 * What was sent once to everyone, and the svc_serverinfo of a rejoin cleared
 * at the client: an intermission. The text of a finale or a cutscene isn't
 * kept here, so it comes back empty.
 */
function svSendRejoinState(client: Client): void {
  if (client.hold.rejoinIntermission === 1) {
    msgWriteByte(client.message, svc_intermission);
  } else if (client.hold.rejoinIntermission !== 0) {
    msgWriteByte(
      client.message,
      client.hold.rejoinIntermission === 2 ? svc_finale : svc_cutscene,
    );
    msgWriteString(client.message, "");
  }
}

/** @see WinQuake/host_cmd.c Host_Spawn_f */
export function hostSpawnF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    conPrintf("spawn is not valid from the console\n");
    return;
  }

  const hostClient = hostCtxClient(ctx);
  if (hostClient.spawned) {
    // id's text says "allready"; QuakeSpasm and Ironwail spell it "already"
    conPrintf("Spawn not valid -- already spawned\n");
    return;
  }
  if (svTakeSignonAnswer(hostClient) === false) return;
  // Deviation: C, QuakeSpasm and Ironwail take spawn at any stage, so a
  // guest can skip prespawn; it needs prespawn taken, as begin needs spawn.
  // Keep this after svTakeSignonAnswer: it clears signon.owed first, and a
  // guard before it would leave a held serverinfo (a late answer from the
  // level before) unsent.
  if (hostClient.signon.stage !== 1) {
    conDPrintf("Spawn not valid -- prespawn first\n");
    return;
  }
  hostClient.signon.stage = 2;

  const globals = prGlobalStruct();

  // run the entrance script
  hostClient.knowntoqc = true; // QSS Host_Spawn_f
  const rejoining = hostClient.hold.rejoining;
  hostClient.hold.rejoining = false;
  if (rejoining) {
    // the player is in the level as it was (svReconnect)
  } else if (sv.loadgame) {
    // loaded games are fully inited allready
    // if this is the last client to be connected, unpause
    sv.paused = false;
  } else {
    // set up the edict
    const ent = hostClient.edict!;

    // clear entity fields (C does: memset(&ent->v, 0, progs->entityfields * 4))
    ent.clearFields();

    // set key fields after clearing
    const colormap = prNumForEdict(ent);
    const team = (hostClient.colors & 15) + 1;
    ent.v.colormap = colormap;
    ent.v.team = team;
    ent.v.netname = edNewString(hostClient.name);

    // copy spawn parms out of the Client
    for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
      globals[prParmKey(i)] = hostClient.spawnParms[i];
    }

    // call the spawn function
    globals.time = sv.time;
    globals.self = prEdictToProg(svUser.svPlayer!);
    prExecuteProgram(globals.ClientConnect);

    if (
      (sysFloatTime() -
        hostClient.netconnection!.connecttime) <=
        sv.time
    ) {
      sysPrintf("%s entered the game\n", hostClient.name);
    }

    prExecuteProgram(globals.PutClientInServer);
  }
  // pmove's held jump and water jump start over with the spawn
  hostClient.pmove.jumpHeld = 0;
  hostClient.pmove.waterJumpTime = 0;

  // send all current names, colors, and frag counts
  szClear(hostClient.message);

  // send time of update
  msgWriteByte(hostClient.message, svc_time);
  msgWriteFloat(hostClient.message, sv.time);

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    msgWriteByte(hostClient.message, svc_updatename);
    msgWriteByte(hostClient.message, i);
    msgWriteString(hostClient.message, client.name);
    msgWriteByte(hostClient.message, svc_updatefrags);
    msgWriteByte(hostClient.message, i);
    msgWriteShort(hostClient.message, client.oldFrags);
    msgWriteByte(hostClient.message, svc_updatecolors);
    msgWriteByte(hostClient.message, i);
    msgWriteByte(hostClient.message, client.colors);
  }

  // send all current light styles
  // The first 64 always, as id; a style past them only when the game set it
  // (Quakespasm-Spiked host_cmd.c Host_Spawn_f)
  for (let i = 0; i < MAX_SV_LIGHTSTYLES; i++) {
    if (i >= MAX_LIGHTSTYLES && !sv.lightstyles[i]) continue;
    msgWriteByte(hostClient.message, svc_lightstyle);
    msgWriteByte(hostClient.message, i);
    msgWriteString(hostClient.message, sv.lightstyles[i] || "");
  }

  // send some stats
  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_TOTALSECRETS);
  msgWriteLong(
    hostClient.message,
    globals.total_secrets,
  );

  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_TOTALMONSTERS);
  msgWriteLong(
    hostClient.message,
    globals.total_monsters,
  );

  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_SECRETS);
  msgWriteLong(
    hostClient.message,
    globals.found_secrets,
  );

  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_MONSTERS);
  msgWriteLong(
    hostClient.message,
    globals.killed_monsters,
  );

  // send a fixangle
  // Never send a roll angle, because savegames can catch the server
  // in a state where it is expecting the client to correct the angle
  // and it won't happen if the game was just loaded, so you wind up
  // with a permanent head tilt
  // Ironwail: a loaded game sends the view angles. The model's angles have
  // the pitch negated and divided by 3 (SV_ClientThink), so id's C left the
  // view pitched the wrong way after a load.
  const ent = prEdictNum(1 + svs.clients.indexOf(hostClient));
  msgWriteByte(hostClient.message, svc_setangle);
  for (let i = 0; i < 2; i++) {
    msgWriteAngle(
      hostClient.message,
      sv.loadgame || rejoining ? ent.v.v_angle[i] : ent.v.angles[i],
    );
  }
  msgWriteAngle(hostClient.message, 0);

  svWriteClientdataToMessage(
    svUser.svPlayer!,
    hostClient.message,
  );

  // Deviation: NetQuake doesn't tell a joiner. QuakeWorld does. A loaded game
  // has unpaused the server above, so its client isn't told.
  // @see QW/server/sv_user.c SV_Spawn_f
  if (sv.paused) {
    msgWriteByte(hostClient.message, svc_setpause);
    msgWriteByte(hostClient.message, 1);
  }
  if (rejoining) svSendRejoinState(hostClient);

  msgWriteByte(hostClient.message, svc_signonnum);
  msgWriteByte(hostClient.message, 3);
  hostClient.sendsignon = PRESPAWN_FLUSH;
  hostClient.signon.owed = true;
}

/** @see WinQuake/host_cmd.c Host_Begin_f */
export function hostBeginF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    conPrintf("begin is not valid from the console\n");
    return;
  }

  const client = hostCtxClient(ctx);
  if (svTakeSignonAnswer(client) === false) return;
  // Deviation: C, QuakeSpasm and Ironwail take begin at any stage, so a
  // guest could play in the slot's leftover edict, with no ClientConnect or
  // PutClientInServer. It needs the spawn that runs them. Keep this after
  // svTakeSignonAnswer, as for spawn.
  if (client.signon.stage !== 2) {
    conDPrintf("Begin not valid -- spawn first\n");
    return;
  }
  client.signon.stage = 3;
  client.spawned = true;
  client.hold.enteredGame = true;
  // Not in C: moves of the level before may still arrive after serverinfo,
  // and their sequences would hold back this level's, which start again at 0
  client.move.sequence = -1;
  // and so may their clc_delta. Reliable messages used to clear it here. From
  // now, a delta for a snapshot sent before this one is ignored (svReadClientMessage)
  client.deltaSequence = -1;
  client.levelSequence = client.outgoingSequence;
}
