// A two-player server with the player on the loopback connection and a guest on
// the network, for the command tests of what a guest may do.

import type { NetSocket } from "../../src/net/socket.ts";
import type { Client } from "../../src/server/state.ts";
import { assertEqual, assertExists } from "./assert.ts";
import { stubGlobal } from "./stub_global.ts";
import { TD_MountBase } from "./test_data.ts";
import { MOVETYPE_WALK } from "../../src/sim/edict_constants.ts";
import { svUser } from "../../src/server/state.ts";
import { printed } from "./host_commands.ts";

const sizebuf = await import("../../src/net/sizebuf.ts");
await import("../../src/fs/game_files.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");
const pr_edict = await import("../../src/vm/progs_init.ts");
const edict_mem = await import("../../src/vm/edict_mem.ts");
const server_init = await import("../../src/server/server_init.ts");
await import("../../src/server/physics.ts");
const sv_user = await import("../../src/server/client_messages.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const server = await import("../../src/server/state.ts");
const client = await import("../../src/client/session.ts");
const client_host = await import("../../src/host/client_port.ts");
const net = await import("../../src/net/socket.ts");
const net_main = await import("../../src/net/driver.ts");
const net_loop = await import("../../src/net/loopback.ts");

export async function quietly<T>(fn: () => T | Promise<T>): Promise<T> {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

let ready: Promise<void> | null = null;
// null until setup()
export let hostClient: Client | null = null;
export let guestClient: Client | null = null;
export let guestSocket: NetSocket | null = null;

/**
 * A two-player server on start: client 0 is the player on the loopback
 * connection, client 1 a guest on a network socket (driver 1, never called:
 * the socket is marked disconnected, so dropping it sends nothing).
 */
export function setup(): Promise<void> {
  if (ready === null) ready = setupOnce();
  return ready;
}

async function setupOnce(): Promise<void> {
  await TD_MountBase();
  client.cls.state = client_host.ca_dedicated; // map doesn't connect a local client
  server.svs.maxclients = 2;
  server.svs.maxclientslimit = 2;
  server.svs.clients = [new server.Client(), new server.Client()];

  {
    using _window = "window" in globalThis ?
      null :
      stubGlobal("window", { addEventListener() {} });
    await quietly(() => net_main.netInit());
  }

  printed.length = 0;
  pr_edict.prInit(quakeGame.progs);
  model_mod.modInit();
  server_init.svInit(null);
  cmd.cmdExecuteString("map start", cmd_state.srcCommand);
  assertEqual(server.sv.active, true, "map start ran");

  net_loop.loopConnect("local");
  const loopSocket = net_loop.loopCheckNewConnections();
  assertEqual(net_loop.loopIsServerSocket(loopSocket), true, "loopback");

  guestSocket = new net.NetSocket();
  guestSocket.address = "rtc:GUEST";
  guestSocket.driver = 1;
  guestSocket.disconnected = true;

  hostClient = server.svs.clients[0];
  guestClient = server.svs.clients[1];
  const sockets = [loopSocket, guestSocket];
  const names = ["Host", "Guest"];
  for (let i = 0; i < 2; i++) {
    const c = server.svs.clients[i];
    c.netconnection = sockets[i];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = edict_mem.prEdictNum(i + 1);
    c.name = names[i];
  }
}

/** Activates both clients, as players in the game. */
export function reset(): void {
  for (const c of server.svs.clients) {
    c.active = true;
    c.spawned = true;
    c.name = c === hostClient ? "Host" : "Guest"; // svDropClient clears it
    c.privileged = false;
    assertExists(c.edict);
    c.edict.v.flags = 0;
    c.edict.v.movetype = MOVETYPE_WALK;
    c.flood.lockedtill = 0;
    c.flood.whensaid.fill(0);
    c.flood.whensaidhead = 0;
    c.flood.lastnametime = 0;
    c.flood.lastnamecount = 0;
    c.flood.lastcolortime = 0;
    c.flood.lastcolorcount = 0;
    sizebuf.szClear(c.message);
  }
  server.sv.paused = false;
}

/** Runs text as client c's clc_stringcmd does once it is allowed. */
export function runAs(c: Client, text: string): void {
  assertEqual(sv_user.svClientCommandAllowed(text), true, "allowed " + text);
  svUser.svPlayer = c.edict;
  printed.length = 0;
  const log = console.log; // hostSay echoes chat with sysPrintf
  console.log = () => {};
  try {
    cmd.cmdExecuteString(text, cmd_state.srcClient, { client: c });
  } finally {
    console.log = log;
  }
}

/** The text svClientPrintf has queued for c since the last reset. */
export function queued(c: Client): string {
  const bytes = c.message.data.subarray(0, c.message.cursize);
  return new TextDecoder().decode(bytes);
}
