// client_messages.ts: reading a client's messages. The command limit keeps one
// guest's message from overflowing (and so dropping) the other players.

import { assertEqual } from "../support/assert.ts";
import {
  guestClient,
  hostClient,
  quietly,
  reset,
  setup,
} from "../support/guest_server.ts";
import {
  clc_disconnect,
  clc_stringcmd,
} from "../../src/net/protocol/protocol_defs.ts";
import { MAX_NET_DRIVERS, netDrivers } from "../../src/net/socket.ts";
import { netMessage } from "../../src/net/framing.ts";
import { szClear, szWrite } from "../../src/net/sizebuf.ts";
import {
  svExecuteUserCommand,
  svReadClientMessage,
} from "../../src/server/client_messages.ts";
import {
  Client,
  sv,
  SV_COMMAND_FLOOD_BURST,
  SV_COMMAND_FLOOD_RATE,
  svUser,
} from "../../src/server/state.ts";

/** One reliable message holding each of `commands` as a clc_stringcmd */
function message(commands: string[], disconnect = false): Uint8Array {
  const bytes: number[] = [];
  for (const command of commands) {
    bytes.push(clc_stringcmd);
    for (let i = 0; i < command.length; i++) {
      bytes.push(command.charCodeAt(i));
    }
    bytes.push(0);
  }
  if (disconnect) bytes.push(clc_disconnect);
  return new Uint8Array(bytes);
}

function repeat(command: string, count: number): string[] {
  return new Array<string>(count).fill(command);
}

/** svReadClientMessage over `queue`, from a stub net driver */
async function read(client: Client, queue: Uint8Array[]): Promise<boolean> {
  const sock = client.netconnection!;
  const driver = MAX_NET_DRIVERS - 1;
  const saved = {
    driver: netDrivers[driver],
    sockDriver: sock.driver,
    disconnected: sock.disconnected,
    lastMessageTime: sock.lastMessageTime,
    data: netMessage.data,
    maxsize: netMessage.maxsize,
  };
  let next = 0;
  netDrivers[driver] = {
    initialized: true,
    qGetMessage() {
      if (next === queue.length) return 0;
      const bytes = queue[next++];
      szClear(netMessage);
      szWrite(netMessage, bytes, bytes.length);
      return 1;
    },
  } as unknown as typeof netDrivers[number];
  // the loopback socket stays the loopback's: its link reads through driver 0
  const loopback = sock.driver === 0;
  const slot = loopback ? 0 : driver;
  const loopDriver = netDrivers[0];
  if (loopback) netDrivers[0] = netDrivers[driver];
  sock.driver = slot;
  sock.disconnected = false;
  sock.lastMessageTime = Infinity; // never times out
  netMessage.data = new Uint8Array(70000);
  netMessage.maxsize = 70000;
  try {
    return await quietly(() => svReadClientMessage(client));
  } finally {
    netDrivers[0] = loopDriver;
    netDrivers[driver] = saved.driver;
    sock.driver = saved.sockDriver;
    sock.disconnected = saved.disconnected;
    sock.lastMessageTime = saved.lastMessageTime;
    netMessage.data = saved.data;
    netMessage.maxsize = saved.maxsize;
  }
}

/** Both players in the game, with full command budgets */
async function players(): Promise<{ host: Client; guest: Client }> {
  await setup();
  reset();
  const host = hostClient as unknown as Client;
  const guest = guestClient as unknown as Client;
  for (const c of [host, guest]) {
    c.rate.commandTokens = SV_COMMAND_FLOOD_BURST;
    c.rate.commandTime = 0;
    c.edict!.v.health = 100;
  }
  return { host, guest };
}

/** A client that has the serverinfo and has yet to answer it */
function join(client: Client): void {
  client.spawned = false;
  client.signon.stage = 0;
  client.signon.owed = false;
}

/** The client's signon commands, each in a message of its own */
async function signon(client: Client): Promise<void> {
  const commands = [
    "prespawn",
    'name "Joiner"\n',
    "color 4 4\n",
    "spawn ",
    "begin",
  ];
  for (const command of commands) {
    await read(client, [message([command])]);
  }
}

/** How many times the guest's suicide was announced to c */
function suicides(c: Client): number {
  const text = new TextDecoder().decode(
    c.message.data.subarray(0, c.message.cursize),
  );
  return text.split(" suicides").length - 1;
}

Deno.test("one message full of commands overflows no other player", async () => {
  const { host, guest } = await players();
  const kills = repeat("kill", 10600); // about 64,000 bytes
  // the disconnect at the end shows the rest of the message is still read
  assertEqual(await read(guest, [message(kills, true)]), false, "read on");
  assertEqual(host.message.overflowed, false, "host's buffer");
  assertEqual(suicides(host), SV_COMMAND_FLOOD_BURST, "commands run");
});

Deno.test("a flood over several frames is held to the sustained rate", async () => {
  const { host, guest } = await players();
  const frame = new Array<Uint8Array>(10).fill(message(repeat("kill", 172)));
  for (let i = 0; i < 20; i++) await read(guest, frame);
  assertEqual(host.message.overflowed, false, "host's buffer");
  // a little over the burst: the bucket refills while the test runs
  const first = suicides(host);
  assertEqual(first < SV_COMMAND_FLOOD_BURST + 40, true, "bounded: " + first);

  // a second later, a second's worth more
  szClear(host.message);
  guest.rate.commandTokens = 0;
  guest.rate.commandTime -= 1;
  await read(guest, frame);
  const later = suicides(host);
  assertEqual(
    later >= SV_COMMAND_FLOOD_RATE && later < SV_COMMAND_FLOOD_RATE + 10,
    true,
    "refilled: " + later,
  );
});

Deno.test("a client whose own buffer overflowed runs no more commands", async () => {
  const { host, guest } = await players();
  guest.message.overflowed = true;
  await read(guest, [message(["kill"])]);
  guest.message.overflowed = false;
  assertEqual(suicides(host), 0, "not run");
});

Deno.test("the local player's commands are not limited", async () => {
  const { host } = await players();
  host.rate.commandTokens = 0;
  host.rate.commandTime = Number.MAX_VALUE;
  await read(host, [message(["kill"])]);
  assertEqual(suicides(host), 1, "run");
});

Deno.test("a join with a burst of commands still gets in", async () => {
  const { guest } = await players();
  join(guest);
  // a config's commands, more than the budget, in honest-sized messages
  const burst = message(repeat("ping", 170));
  await read(guest, [burst, burst]);
  szClear(guest.message); // sent
  await signon(guest);
  assertEqual(guest.signon.stage, 3, "signon stage");
  assertEqual(guest.spawned, true, "spawned");
});

Deno.test("a normal join with a config's commands all runs", async () => {
  const { host, guest } = await players();
  join(guest);
  const config = message(repeat("kill", 100));
  await read(guest, [config]);
  assertEqual(suicides(host), 100, "every one of the config's run");
  szClear(guest.message); // sent
  await signon(guest);
  assertEqual(guest.name, "Joiner", "named");
  assertEqual(guest.spawned, true, "spawned");
});

Deno.test("one guest's long chat while paused overflows no other player", async () => {
  const { host, guest } = await players();
  sv.paused = true; // no chat flood protection, so this limit is the only one
  const chat = repeat("say " + "x".repeat(250), 250); // about 64,000 bytes
  await read(guest, [message(chat)]);
  sv.paused = false;
  assertEqual(host.message.overflowed, false, "host's buffer");
});

Deno.test("QuakeC's clientcommand is not charged", async () => {
  const { host, guest } = await players();
  guest.rate.commandTokens = 0;
  svUser.svPlayer = guest.edict;
  await quietly(() => svExecuteUserCommand(guest, "kill", true));
  assertEqual(suicides(host), 1, "run");
});
