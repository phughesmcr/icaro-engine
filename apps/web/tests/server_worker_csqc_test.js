// A client program (csprogs.dat) on the page with the server in a module
// Worker (apps/web/src/server_worker.ts): a custom stat and a CSQC entity
// reach it, and the view* commands reach the server's viewthing; serverflags
// also outlast a level change. The server program is synthetic
// (synthetic_progs.ts), since the base's QuakeC has none of these and
// LibreQuake's restores serverflags itself, and hostInit runs once per
// process, so this is its own file.

import { assert, assertEqual } from "../../../tests/support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cl, cls } from "../../../src/client/session.ts";
import { SIGNONS } from "../../../src/host/client_port.ts";
import { clLoadCSProgsFrom } from "../../../src/client/csqc/program.ts";
import { comLoadFile } from "../../../src/fs/game_files.ts";
import { cbufAddText } from "../../../src/console/cmd.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import { clQcvm } from "../../../src/vm/progs_state.ts";
import {
  ev_float,
  ev_function,
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
  OP_ADDRESS,
  OP_CALL0,
  OP_CALL1,
  OP_CALL2,
  OP_CALL3,
  OP_DONE,
  OP_RETURN,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STOREP_F,
  OP_STOREP_FNC,
  OP_STOREP_S,
} from "../../../src/vm/opcodes.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { parm, ProgsWriter } from "../../../tests/support/synthetic_progs.ts";
import { TD_BasePakBytes } from "../../../tests/support/test_data.ts";

// progdefs.h globalvars_t and entvars_t offsets
const SELF = 28;
const SERVERFLAGS = 38;
const CLIENT_KILL = 86;
const FIRST_SYSTEM_FUNC = 82; // main .. SetChangeParms, the last at 91
const PUT_CLIENT_IN_SERVER = 88;
const CLASSNAME = 28;
const HEALTH = 48;
// the fields this program adds after entvars_t
const SEND_ENTITY = 105;
const SEND_FLAGS = 106;
const PVS_FLAGS = 107;
const MY_STAT = 108;

const STAT = 32;
const PVSF_IGNOREPVS = 3;
const MSG_ENTITY = 5;
const SENT_BYTE = 0x5a;
const RUNES = 5;

/**
 * A server program whose player has a custom stat, whose ClientKill sets
 * serverflags, and whose worldspawn makes a viewthing and an entity that sends
 * one byte to the client program.
 */
function serverProgs() {
  const p = new ProgsWriter();
  p.field("classname", 1, CLASSNAME);
  p.field("SendEntity", ev_function, SEND_ENTITY);
  p.field("SendFlags", ev_float, SEND_FLAGS);
  p.field("pvsflags", ev_float, PVS_FLAGS);
  p.field("mystat", ev_float, MY_STAT);
  const precacheModel = p.builtin("precache_model", 20);
  const spawn = p.builtin("spawn", 14);
  const setModel = p.builtin("setmodel", 3);
  const writeByte = p.builtin("WriteByte", 52);
  const clientStat = p.builtin("clientstat", 232);
  const model = p.stringConstant("progs/one.mdl");
  const viewthing = p.stringConstant("viewthing");
  // the engine sends each player this model
  const player = p.stringConstant("progs/player.mdl");
  const thing = p.global();
  const sender = p.global();
  const pointer = p.global();
  const one = p.float(1);
  const seven = p.float(7);
  const dest = p.float(MSG_ENTITY);
  const byte = p.float(SENT_BYTE);
  const ignorePvs = p.float(PVSF_IGNOREPVS);
  const statIndex = p.float(STAT);
  const statType = p.float(ev_float);
  const classnameField = p.int(CLASSNAME);
  const sendEntityField = p.int(SEND_ENTITY);
  const sendFlagsField = p.int(SEND_FLAGS);
  const pvsFlagsField = p.int(PVS_FLAGS);
  const myStatField = p.int(MY_STAT);
  const healthField = p.int(HEALTH);
  const hundred = p.float(100);
  const runes = p.float(RUNES);

  const empty = p.function("empty", {}, () => [[OP_DONE]]);
  const send = p.function("send", { parms: 2 }, () => [
    [OP_STORE_F, dest, parm(0)],
    [OP_STORE_F, byte, parm(1)],
    [OP_CALL2, writeByte],
    [OP_RETURN, one],
  ]);
  const putClient = p.function("PutClientInServer", {}, () => [
    [OP_ADDRESS, SELF, myStatField, pointer],
    [OP_STOREP_F, seven, pointer],
    // kill refuses a dead player
    [OP_ADDRESS, SELF, healthField, pointer],
    [OP_STOREP_F, hundred, pointer],
    [OP_DONE],
  ]);
  const clientKill = p.function("ClientKill", {}, () => [
    [OP_STORE_F, runes, SERVERFLAGS],
    [OP_DONE],
  ]);
  p.function("worldspawn", {}, () => [
    [OP_STORE_F, statIndex, OFS_PARM0],
    [OP_STORE_F, statType, OFS_PARM1],
    [OP_STORE_F, myStatField, OFS_PARM2],
    [OP_CALL3, clientStat],
    [OP_STORE_F, player, parm(0)],
    [OP_CALL1, precacheModel],
    [OP_STORE_F, model, parm(0)],
    [OP_CALL1, precacheModel],
    [OP_CALL0, spawn],
    [OP_STORE_ENT, OFS_RETURN, thing],
    [OP_STORE_ENT, thing, parm(0)],
    [OP_STORE_F, model, parm(1)],
    [OP_CALL2, setModel],
    [OP_ADDRESS, thing, classnameField, pointer],
    [OP_STOREP_S, viewthing, pointer],
    [OP_CALL0, spawn],
    [OP_STORE_ENT, OFS_RETURN, sender],
    [OP_ADDRESS, sender, sendEntityField, pointer],
    [OP_STOREP_FNC, send.global, pointer],
    [OP_ADDRESS, sender, sendFlagsField, pointer],
    [OP_STOREP_F, one, pointer],
    [OP_ADDRESS, sender, pvsFlagsField, pointer],
    [OP_STOREP_F, ignorePvs, pointer],
    [OP_DONE],
  ]);
  for (let ofs = FIRST_SYSTEM_FUNC; ofs < FIRST_SYSTEM_FUNC + 10; ofs++) {
    const func = ofs === PUT_CLIENT_IN_SERVER ?
      putClient :
      ofs === CLIENT_KILL ?
      clientKill :
      empty;
    p.globals.push({ ofs, int: func.number });
  }
  return p.build({ crc: PROGHEADER_CRC });
}

/**
 * A client program that keeps the byte its entity's update carries, and the
 * custom stat as it reads it then
 */
function clientProgs() {
  const p = new ProgsWriter();
  const got = p.global("got", ev_float);
  const stat = p.global("stat", ev_float);
  const statIndex = p.float(STAT);
  const getStatF = p.builtin("getstatf", 331);
  const readByte = p.builtin("readbyte", 360);
  p.function("CSQC_Init", {}, () => [[OP_DONE]]);
  p.function("CSQC_UpdateView", {}, () => [[OP_DONE]]);
  p.function("CSQC_Ent_Update", {}, () => [
    [OP_CALL0, readByte],
    [OP_STORE_F, OFS_RETURN, got],
    [OP_STORE_F, statIndex, OFS_PARM0],
    [OP_CALL1, getStatF],
    [OP_STORE_F, OFS_RETURN, stat],
    [OP_DONE],
  ]);
  return { data: p.build({ crc: PROGHEADER_CRC }), got, stat };
}

/** The base's player model cut to its first frame (mdl_t numframes) */
function oneFrameModel() {
  const pak = TD_BasePakBytes();
  const view = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  const dir = view.getInt32(4, true);
  for (let at = dir; at < dir + view.getInt32(8, true); at += 64) {
    const name = new TextDecoder().decode(pak.subarray(at, at + 56));
    if (name.split("\0")[0] !== "progs/player.mdl") continue;
    const start = view.getInt32(at + 56, true);
    const mdl = pak.slice(start, start + view.getInt32(at + 60, true));
    new DataView(mdl.buffer).setInt32(68, 1, true);
    return mdl;
  }
  throw new Error("no progs/player.mdl in the base pak");
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

async function framesUntil(until, max, what) {
  for (let i = 0; i < max; i++) {
    if (until()) return;
    headlessFrame();
    await nextTask();
  }
  if (until() === false) throw new Error(what + " after " + max + " frames");
}

Deno.test("custom stats, serverflags, CSQC and the viewthing with the server in a Worker", async () => {
  const csqc = clientProgs();
  const gameDir = await Deno.makeTempDir({ prefix: "icaro-worker-csqc-" });
  globalThis.addEventListener(
    "unload",
    () => Deno.removeSync(gameDir, { recursive: true }),
  );
  await Deno.writeFile(gameDir + "/progs.dat", new Uint8Array(serverProgs()));
  await Deno.writeFile(gameDir + "/csprogs.dat", new Uint8Array(csqc.data));
  await Deno.mkdir(gameDir + "/progs");
  await Deno.writeFile(gameDir + "/progs/one.mdl", oneFrameModel());
  const pakPath = gameDir + "/pak0.pak";
  await Deno.writeFile(pakPath, TD_BasePakBytes());

  await headlessInit(contentGame, {
    pak: pakPath,
    gameDirs: [gameDir],
    serverWorker: true,
    menuPorts: null,
  });
  const worker = headlessServerWorker();
  assert(worker !== null, "no server Worker");
  const printed = [];
  try {
    await headlessMap(GD_BASE_MAPS.hub, 3000);
    await framesUntil(() => cl.statsf[STAT] === 7, 500, "no custom stat");

    // serverflags reach the client in its items' top bits. Nothing in this
    // program carries them to the next map: the engine has to
    cbufAddText("kill\n");
    await framesUntil(() => cl.items >>> 28 === RUNES, 500, "no serverflags");
    cbufAddText("changelevel " + GD_BASE_MAPS.next + "\n");
    await framesUntil(
      () =>
        cl.worldmodel?.name === "maps/" + GD_BASE_MAPS.next + ".bsp" &&
        cls.signon === SIGNONS && cl.statsf[STAT] === 7,
      3000,
      "no level change",
    );
    assertEqual(cl.items >>> 28, RUNES, "serverflags on the next map");
    // as clLoadCSProgs does at signon on a page with a renderer. Matching the
    // server's hash, it is the server's program, which asks for its entities
    assert(clLoadCSProgsFrom(comLoadFile), "the client program didn't load");
    await framesUntil(
      () => clQcvm.prGlobalsFloat[csqc.got] === SENT_BYTE,
      500,
      "the entity didn't reach the client program",
    );
    assertEqual(clQcvm.prGlobalsFloat[csqc.stat], 7, "getstatf in the program");

    // the viewthing's model has one frame; the page swaps in one with two,
    // and the server steps within those
    conSetAgentHook((text) => printed.push(text));
    const frameLine = () => printed.join("").match(/frame (\d+): /)?.[1];
    cbufAddText("viewmodel progs/player.mdl\nviewframe 9\n");
    for (let i = 0; i < 20; i++) {
      headlessFrame();
      await nextTask();
    }
    cbufAddText("viewnext\n");
    await framesUntil(() => frameLine() !== undefined, 200, "no viewnext");
    assertEqual(frameLine(), "1", "held to the swapped model's frames");
    printed.length = 0;
    cbufAddText("viewprev\n");
    await framesUntil(() => frameLine() !== undefined, 200, "no viewprev");
    assertEqual(frameLine(), "0", "stepped back");
  } finally {
    conSetAgentHook(null);
    cbufAddText("disconnect\n");
    headlessFrame();
    worker.stop();
  }
});
