// Network path benchmark: per-client server send cost (svSendClientMessages:
// clientdata, playerinfo, packet entities, datagram copy) with N fake clients
// placed around a map, then the client side parsing the bytes that produced
// (clParseServerMessage) and pmove/cl_pred replay of a command history.
//
//   deno run --allow-read tools/bench/net_bench.ts [-clients N] [-frames N] [-runs N]
//       [-maps a,b[:dm|:coop]] [-mtu N] [-predcalls N] [-noclient] [-json]
//       [-base rerelease] [-hipnotic | -rogue | -game <dir>]
//
// Maps named dm*, or suffixed :dm, run as deathmatch; the rest as coop.
// Everything is seeded (Math.random is replaced), so the checksum of the bytes
// written per client only changes when the wire output does. Not part of the
// engine or the test suite. Prints median milliseconds per stage.

import { comEnsureFile } from "../../src/fs/game_files.ts";
import { cmdInit } from "../../src/console/cmd.ts";
import { hostInitCommands } from "../../src/host/commands/register.ts";
import { quakeGame } from "../../src/games/quake/game.ts";
import { noClientPorts, wireServerPorts } from "../../src/wire/server.ts";
import {
  campaign,
  coop,
  deathmatch,
  horde,
  skill,
  sv_cheats,
} from "../../src/sim/rules_cvars.ts";
import { cvarRegisterVariable } from "../../src/console/cvar.ts";
import { prInit } from "../../src/vm/progs_init.ts";
import { prExecuteProgram } from "../../src/vm/exec.ts";
import {
  type Edict,
  prEdictNum,
  prEdictToProg,
} from "../../src/vm/edict_mem.ts";
import { prGetString } from "../../src/vm/progs_strings.ts";
import { prGlobalStruct } from "../../src/vm/progs.ts";
import {
  svClearDatagram,
  svSendClientMessages,
} from "../../src/server/datagram.ts";
import { svInit } from "../../src/server/server_init.ts";
import { svSpawnServer } from "../../src/server/spawn.ts";
import { svFatPVS } from "../../src/server/pvs.ts";
import { svPhysics } from "../../src/server/physics.ts";
import { svRunClients } from "../../src/server/player.ts";
import { svLinkEdict, svTestEntityPosition } from "../../src/sim/world.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import {
  MAX_NET_DRIVERS,
  netDrivers,
  NetSocket,
} from "../../src/net/socket.ts";
import {
  modInit,
  modRegisterUploader,
  rInitTextures,
} from "../../src/sim/model/load.ts";
import { GD_BENCH_MAPS } from "../../src/platform/deno/game_data.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { msgState } from "../../src/net/msg_read.ts";
import { arg, median, mulberry32 } from "./args.ts";
import { bench_mount } from "./mount.ts";

const args = Deno.args;
const CLIENT = !args.includes("-noclient");
const CLIENTS = Number(arg("-clients", "8"));
const FRAMES = Number(arg("-frames", "300"));
const RUNS = Number(arg("-runs", "5"));
const MTU = Number(arg("-mtu", "1200"));
const MAPS = arg("-maps", GD_BENCH_MAPS.net.join(",")).split(",");
const JSON_OUT = args.includes("-json");

const realLog = console.log;
(globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;
console.log = () => {};

await bench_mount(args, () => {
  wireServerPorts(noClientPorts);
  cmdInit(quakeGame.manifest.defaultCfg);
  hostInitCommands(quakeGame);
  prInit(quakeGame.progs);
  modInit();
  rInitTextures();
  svInit(quakeGame);
  cvarRegisterVariable(campaign);
  cvarRegisterVariable(horde);
  cvarRegisterVariable(sv_cheats);
});

// FNV-1a over bytes, continuing from h
function fnv(
  h: number,
  data: Uint8Array,
  start: number,
  end: number,
): number {
  for (let i = start; i < end; i++) {
    h = Math.imul(h ^ data[i], 16777619) >>> 0;
  }
  return h;
}

// Fake net driver: copies each datagram into an arena and records its size
const FAKE_DRIVER = MAX_NET_DRIVERS - 1;
const ARENA = 1 << 22;
const arena = new Uint8Array(ARENA);
let arenaPos = 0;
const sent = new Int32Array(3 * 4096); // per datagram: client index, offset, length
let sendCount = 0;
netDrivers[FAKE_DRIVER] = {
  name: "bench",
  initialized: true,
  init: () => true,
  listen() {},
  connect: () => null,
  checkNewConnections: () => null,
  close() {},
  shutdown() {},
  canSendMessage() {
    return true;
  },
  canSendUnreliableMessage() {
    return true;
  },
  qSendMessage() {
    return 1;
  },
  qGetMessage() {
    return 0;
  },
  sendUnreliableMessage(sock, data) {
    arena.set(data.data.subarray(0, data.cursize), arenaPos);
    if (typeof sock.driverdata !== "number") {
      throw new Error("not a benchmark client's socket");
    }
    sent[sendCount++] = sock.driverdata;
    sent[sendCount++] = arenaPos;
    sent[sendCount++] = data.cursize;
    arenaPos += data.cursize;
    return 1;
  },
};

// svs.clients for CLIENTS players
svs.maxclients = CLIENTS;
svs.maxclientslimit = Math.max(CLIENTS, 4);
svs.clients = [];
for (let i = 0; i < svs.maxclientslimit; i++) {
  svs.clients[i] = new Client();
}

// Put the clients at the spots (item, weapon, monster and spawn origins) from
// which the most entities are visible, so the send path has plenty to write
const _org = new Float32Array(3);
function visibleFrom(x: number, y: number, z: number): number {
  _org[0] = x;
  _org[1] = y;
  _org[2] = z;
  const pvs = svFatPVS(_org);
  let n = 0;
  for (let e = svs.maxclients + 1; e < sv.numEdicts; e++) {
    const ent = prEdictNum(e);
    if (ent.free === true || ent.v.modelindex === 0) {
      continue;
    }
    for (let i = 0; i < ent.numLeafs; i++) {
      const l = ent.leafnums[i];
      if (pvs[l >> 3] & (1 << (l & 7))) {
        n++;
        break;
      }
    }
  }

  return n;
}

/** The player entity connectClients gave a client */
function clientEdict(client: Client): Edict {
  if (client.edict === null) throw new Error(client.name + " has no edict");
  return client.edict;
}

function placeClients(): void {
  const spots: { e: number; score: number }[] = [];
  for (let e = svs.maxclients + 1; e < sv.numEdicts; e++) {
    const ent = prEdictNum(e);
    if (
      ent.free !== true && ent.v.modelindex !== 0 &&
      /^(item_|weapon_|monster_|info_player)/.test(
        prGetString(ent.v.classname),
      )
    ) {
      spots.push({
        e,
        score: visibleFrom(
          ent.v.origin[0],
          ent.v.origin[1],
          ent.v.origin[2] + 8,
        ),
      });
    }
  }

  spots.sort((a, b) => b.score - a.score || a.e - b.e);

  // a bot that starts inside a wall would be unsticking every move
  let placed = 0;
  for (let n = 0; n < spots.length && placed < svs.maxclients; n++) {
    const ent = clientEdict(svs.clients[placed]);
    const s = prEdictNum(spots[n].e);
    for (let k = 0; k < 3; k++) {
      ent.v.origin[k] = s.v.origin[k] + (k === 2 ? 8 : 0);
    }
    svLinkEdict(sv.world, ent, false);
    if (svTestEntityPosition(sv.world, ent) === null) {
      placed++;
    }
  }
}

function connectClients(): void {
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    Object.assign(client, new Client());
    client.active = true;
    client.spawned = true;
    client.name = "bot" + i;
    const ent = prEdictNum(i + 1);
    client.edict = ent;
    client.message.data = client.msgbuf;
    client.message.maxsize = client.msgbuf.length;
    client.message.allowoverflow = true;
    const socket = new NetSocket();
    socket.driver = FAKE_DRIVER;
    socket.driverdata = i; // its index in svs.clients
    socket.address = "10.0.0." + i;
    socket.maxdatagram = MTU;
    client.netconnection = socket;
    client.cmd = { forwardmove: 0, sidemove: 0, upmove: 0 };
    client.move.last = {
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
      impulse: 0,
    };
    ent.clearFields();
    ent.v.colormap = i + 1;
    ent.v.team = (i & 3) + 1;
    const globals = prGlobalStruct();
    globals.time = sv.time;
    globals.self = prEdictToProg(ent);
    prExecuteProgram(globals.ClientConnect);
    prExecuteProgram(globals.PutClientInServer);
  }
}

// One server frame of bot input: look around, run forward
function driveClients(frame: number): void {
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    const lc = client.move.last;
    lc.angles[1] = (frame * 3 + i * 40) % 360;
    lc.forwardmove = 200;
    lc.sidemove = ((frame >> 4) & 1) === 0 ? 100 : -100;
    client.cmd.forwardmove = lc.forwardmove;
    client.cmd.sidemove = lc.sidemove;
    client.cmd.upmove = 0;
    clientEdict(client).v.v_angle[1] = lc.angles[1];
  }
}

// Client half: parse the datagrams client 0 was sent, then replay commands
async function loadClient() {
  const modules = {
    parse: await import("../../src/client/net/parse/message.ts"),
    slots: await import("../../src/client/slots.ts"),
    client: await import("../../src/client/session.ts"),
    host: await import("../../src/host/client_port.ts"),
    pred: await import("../../src/client/predict/prediction.ts"),
    sizebuf: await import("../../src/net/sizebuf.ts"),
    protocol: await import("../../src/games/shared/protocol.ts"),
    entity: await import("../../src/sim/entity_types.ts"),
  };
  const msg = new modules.sizebuf.SizeBuf();
  msg.data = new Uint8Array(65536);
  msg.maxsize = 65536;
  msgState.netMessage = msg;
  // a particle or a centerprint in the stream calls up through these
  (await import("../../src/wire/client_calls.ts")).wireClientCalls();
  // the Quake profile, as src/wire/client_setup.ts installs a game's
  const { gameClientState } = await import("../../src/host/game_client.ts");
  const { clParseSvcClientdataIcaro } = await import(
    "../../src/client/net/parse/svc.ts"
  );
  gameClientState.svcs = [[
    modules.protocol.svc_clientdata,
    clParseSvcClientdataIcaro,
  ]];
  modules.pred.clInitPrediction(); // cvars and the pmove box hull
  return { ...modules, msg };
}

type ClientHalf = Awaited<ReturnType<typeof loadClient>>;

const clientHalf = CLIENT ? await loadClient() : null;
if (clientHalf !== null) {
  // Keep server spawns CPU-only so Three.js DataTexture UUID generation
  // doesn't consume Math.random() from the seeded PRNG during svSpawnServer.
  modRegisterUploader(null);
}

const PRED_CALLS = Number(arg("-predcalls", "2000"));

/** What clientBench measured, as -json prints it */
interface ClientResult {
  parse_us_per_packet: number;
  parse_check: string;
  predict_us_per_call: number;
  predict_check: string;
}

function clientBench(half: ClientHalf, packets: Uint8Array[]): ClientResult {
  const { parse, slots, client, host, pred, protocol, entity, msg } = half;
  const { cl, cls } = client;
  const parseTimes: number[] = [];
  const predTimes: number[] = [];
  let parseHash = 0, predAcc = 0;

  for (let run = 0; run < RUNS; run++) {
    pred.clResetPrediction();
    cl.worldmodel = sv.worldmodel;
    cl.viewentity = 1;
    cl.maxclients = CLIENTS;
    parse.clSetProtocol(protocol.PROTOCOL_ICARO, 0);
    cl.numEntities = 0;
    cls.signon = host.SIGNONS;
    cls.state = host.ca_connected;
    cls.netcon = null;
    for (
      let i = 0;
      i < sv.modelPrecache.length && sv.modelPrecache[i] !== null;
      i++
    ) {
      cl.modelPrecache[i] = sv.models[i] ?? null;
    }
    for (let e = 1; e < sv.numEdicts; e++) {
      slots.clEntityNum(e).baseline.copyFrom(prEdictNum(e).baseline);
    }

    const peState = new entity.EntityState();
    let t = 0;
    let h = 2166136261;
    for (const pkt of packets) {
      msg.data.set(pkt);
      msg.cursize = pkt.length;
      const t0 = performance.now();
      parse.clParseServerMessage();
      t += performance.now() - t0;

      // what the client now holds: the newest entity frame and the stats
      const pe =
        pred.clGetEntityFrame(pred.clGetServerSequence()).packetEntities;
      h = Math.imul(h ^ pe.numEntities, 16777619) >>> 0;
      for (let i = 0; i < pe.numEntities; i++) {
        const st = pe.load(i, peState);
        h = Math.imul(h ^ st.number, 16777619) >>> 0;
        h = Math.imul(
          h ^ st.modelindex ^ (st.frame << 8) ^ (st.effects << 20) ^
            (st.solid << 24),
          16777619,
        ) >>> 0;
        h = Math.imul(
          h ^ (st.origin[0] * 8 | 0) ^ (st.origin[1] * 8 | 0) * 3 ^
            (st.origin[2] * 8 | 0) * 5,
          16777619,
        ) >>> 0;
        h = Math.imul(h ^ (st.angles[1] | 0) ^ st.alpha << 16, 16777619) >>> 0;
      }

      for (let i = 0; i < 8; i++) {
        h = Math.imul(h ^ cl.stats[i], 16777619) >>> 0;
      }
      for (let j = 0; j < CLIENTS; j++) {
        const pp = pred.clGetPredictedPlayer(j);
        if (pp !== null) {
          h = Math.imul(
            h ^ (pp.stateOrigin[0] * 8 | 0) ^ pp.flags ^ pp.modelindex << 16,
            16777619,
          ) >>> 0;
        }
      }
    }

    parseTimes.push(t);
    parseHash = h;

    // prediction: replay 8 commands from the acknowledged state, per call
    const wasActive = sv.active;
    sv.active = false;
    cl.stats[0] = 100; // the bot may be dead; prediction skips the dead
    const cmd = {
      msec: 16,
      angles: new Float32Array(3),
      forwardmove: 200,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
      impulse: 0,
    };
    const org = clientEdict(svs.clients[0]).v.origin;
    const vel = new Float32Array(3);
    let acc = 0;
    t = performance.now();
    for (let it = 0; it < PRED_CALLS; it++) {
      pred.clAcknowledgeCommand(pred.clGetOutgoingSequence() - 1);
      pred.clSetServerState(org, vel, true);
      for (let k = 0; k < 8; k++) {
        cmd.angles[1] = (it * 7 + k * 5) % 360;
        cmd.sidemove = (k & 1) !== 0 ? 100 : -100;
        cmd.buttons = (it & 15) === 0 ? 2 : 0; // a jump now and then
        pred.clStoreCommand(cmd, -1 + k * 0.01);
      }

      pred.clPredictMove();
      acc += pred.clSimorg[0] + 3 * pred.clSimorg[1] + 5 * pred.clSimorg[2];
    }

    predTimes.push(performance.now() - t);
    predAcc = acc;
    sv.active = wasActive;
  }

  return {
    parse_us_per_packet: +(median(parseTimes) / packets.length * 1000).toFixed(
      2,
    ),
    parse_check: parseHash.toString(16),
    predict_us_per_call: +(median(predTimes) / PRED_CALLS * 1000).toFixed(2),
    predict_check: predAcc.toFixed(3),
  };
}

/** One map's row, as -json prints it; no client half with -noclient */
interface MapResult extends Partial<ClientResult> {
  mode: "dm" | "coop";
  edicts: number;
  send_ms_per_frame: number;
  send_us_per_client_frame: number;
  ents: number;
  bytes_per_packet: number;
  checksum: string;
}

const results: Record<string, MapResult> = {};

for (const spec of MAPS) {
  const [map, mode] = spec.split(":");
  const dm = mode === "dm" || (mode === undefined && /dm/.test(map));
  if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
    realLog("skip " + map + " (not found)");
    continue;
  }

  const send: number[] = [];
  const captured: Uint8Array[] = [];
  let checksum = 0, bytes = 0, packets = 0, visible = 0;
  for (let run = 0; run < RUNS; run++) {
    deathmatch.value = dm ? 1 : 0;
    deathmatch.string = dm ? "1" : "0";
    coop.value = dm ? 0 : 1;
    coop.string = dm ? "0" : "1";
    skill.value = 1;
    skill.string = "1";

    Math.random = mulberry32(42);
    for (const c of svs.clients) {
      c.active = false;
    }
    svSpawnServer(map);
    if (sv.active !== true) {
      throw new Error("could not spawn " + map);
    }
    hostTiming.hostFrametime = 0.1;

    connectClients();
    placeClients();

    let h = 2166136261;
    bytes = 0;
    packets = 0;
    let total = 0;
    for (let f = 0; f < FRAMES; f++) {
      svClearDatagram();
      driveClients(f);
      svRunClients();
      svPhysics();
      for (const c of svs.clients) {
        if (c.active === true) {
          c.deltaSequence = c.outgoingSequence > 0 ?
            c.outgoingSequence - 1 :
            -1; // acked a frame late
        }
      }

      arenaPos = 0;
      sendCount = 0;
      // frames run back to back here: no client's rate budget holds one back
      for (const c of svs.clients) {
        c.rate.cleartime = 0;
      }
      const t = performance.now();
      svSendClientMessages();
      total += performance.now() - t;

      for (let k = 0; k < sendCount; k += 3) {
        if (sent[k] === 0 && run === RUNS - 1) {
          captured.push(arena.slice(sent[k + 1], sent[k + 1] + sent[k + 2]));
        }
        h = Math.imul(h ^ sent[k], 16777619) >>> 0;
        h = fnv(h, arena, sent[k + 1], sent[k + 1] + sent[k + 2]);
        bytes += sent[k + 2];
        packets++;
      }
    }

    visible = 0;
    for (const c of svs.clients) {
      if (c.active === true) {
        visible += c.frames[(c.outgoingSequence - 1) & 63].entities.numEntities;
      }
    }
    visible = Math.round(visible / CLIENTS);
    send.push(total);
    checksum = h;
  }

  const cres = clientHalf !== null ? clientBench(clientHalf, captured) : null;

  results[map] = {
    ...cres,
    mode: dm ? "dm" : "coop",
    edicts: sv.numEdicts,
    send_ms_per_frame: +(median(send) / FRAMES).toFixed(4),
    send_us_per_client_frame: +(median(send) / FRAMES / CLIENTS * 1000).toFixed(
      2,
    ),
    ents: visible,
    bytes_per_packet: Math.round(bytes / packets),
    checksum: checksum.toString(16),
  };
}

console.log = realLog;
if (JSON_OUT) {
  console.log(JSON.stringify(results, null, "\t"));
} else {
  console.log(
    `clients=${CLIENTS} frames=${FRAMES} runs=${RUNS} mtu=${MTU} (medians)`,
  );
  console.log(
    "map".padEnd(10) + "mode".padEnd(6) + "edicts".padStart(7) +
      "ents".padStart(6) + "B/pkt".padStart(7) + "send us/cl".padStart(12) +
      "parse us".padStart(10) + "pred us".padStart(9) +
      "  send checksum / parse / pred",
  );
  for (const [map, r] of Object.entries(results)) {
    console.log(
      map.padEnd(10) + r.mode.padEnd(6) + String(r.edicts).padStart(7) +
        String(r.ents).padStart(6) + String(r.bytes_per_packet).padStart(7) +
        String(r.send_us_per_client_frame).padStart(12) +
        String(r.parse_us_per_packet ?? "-").padStart(10) +
        String(r.predict_us_per_call ?? "-").padStart(9) + "  " + r.checksum +
        " " + (r.parse_check ?? "-") + " " + (r.predict_check ?? "-"),
    );
  }
}
