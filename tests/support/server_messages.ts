// Server messages for the client parse tests: a fake connection, the
// message buffer, the Icaro hello and Host_Error checks.

import { assert, assertEqual } from "./assert.ts";
import { openSocket, useSockets } from "./net_sockets.ts";
import { fakeNetDriver } from "./fake_net_driver.ts";
import type { SizeBufLike } from "../../src/net/framing.ts";
import { msgState } from "../../src/net/msg_read.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const {
  clCancelMapWait,
  clMapPending,
  clParseServerMessage,
  clSetProtocol,
} = await import("../../src/client/net/parse/message.ts");
const { cl, cls } = await import("../../src/client/session.ts");
const { ca_connected } = await import(
  "../../src/host/client_port.ts"
);
const net = await import("../../src/net/socket.ts");
const net_framing = await import("../../src/net/framing.ts");
const sizebuf = await import("../../src/net/sizebuf.ts");
const msgIo = await import("../../src/net/msg_write.ts");
const { TC_BindClient } = await import(
  "./client_bind.ts"
);
const { szAlloc } = await import("../../src/net/sizebuf.ts");
const { comSetLooseFileBasePath } = await import(
  "../../src/fs/game_files.ts"
);
const { sysSetClockOverride } = await import("../../src/platform/sys.ts");
const {
  PROTOCOL_ICARO,
  svc_serverinfo,
} = await import("../../src/games/shared/protocol.ts");
const { szClear } = sizebuf;
const { msgWriteByte, msgWriteLong, msgWriteString } = msgIo;
const { msgWriteShort } = msgIo;

type WriteMessage = (m: SizeBufLike) => void;

/** What a lazyMapCase's check gets */
interface LazyMapChecks {
  /** The unreliable messages sent */
  sent: number[][];
  reliable: number[][];
  clock: { now: number };
}

/**
 * Connects the client over a fake driver, parses the message `write` puts in
 * netMessage and checks that the client stayed connected to wait for the
 * map. Then runs `check({ sent, reliable, clock })` and restores the state
 * it touched. `reliable` holds what went out reliably (CL_KeepaliveMessage's
 * nops). The clock stands at 0 unless a case sets `clock.now`. At 0 no
 * keepalive is due, since one goes out once 5 s pass after the last; by the
 * wall clock a slow run would get there.
 */
export async function lazyMapCase(
  write: WriteMessage,
  check: (checks: LazyMapChecks) => void | Promise<void>,
  prepare: ((dir: string) => void | Promise<void>) | null = null,
): Promise<void> {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  const restoreSockets = useSockets(1);
  const saved = {
    state: cls.state,
    netcon: cls.netcon,
    signon: cls.signon,
    demonum: cls.demonum,
    demoplayback: cls.demoplayback,
  };
  const savedMessage = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommonMessage = msgState.netMessage;
  const savedClientMessage = {
    data: cls.message.data,
    maxsize: cls.message.maxsize,
  };
  const tempDir = await Deno.makeTempDir();
  if (prepare !== null) await prepare(tempDir);

  const sent: number[][] = [];
  const reliable: number[][] = [];
  const clock = { now: 0 };
  let closes = 0;
  net.netDrivers[FAKE_DRIVER] = fakeNetDriver({
    sendUnreliableMessage(_sock, data) {
      sent.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    qSendMessage(_sock, data) {
      reliable.push(Array.from(data.data.subarray(0, data.cursize)));
      return 1;
    },
    close() {
      closes++;
    },
    // nothing from the server while the level loads (CL_KeepaliveMessage)
    qGetMessage() {
      return 0;
    },
  });

  sysSetClockOverride(() => clock.now);
  try {
    const sock = openSocket({
      driver: FAKE_DRIVER,
      address: "wts://127.0.0.1:4434",
    });

    // Connected to a remote server, as hostConnectF leaves it.
    cls.state = ca_connected;
    cls.netcon = sock;
    cls.signon = 0;
    cls.demonum = -1;
    cls.demoplayback = false;
    szAlloc(cls.message, 1024); // clInit allocates it
    comSetLooseFileBasePath(tempDir + "/");

    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(1024);
    net_framing.netMessage.maxsize = 1024;
    szClear(net_framing.netMessage);
    write(net_framing.netMessage);

    clParseServerMessage();

    assertEqual(cls.state, ca_connected, "client state");
    assertEqual(closes, 0, "NET_Close calls");
    assertEqual(sent.length, 0, "unreliable messages sent");
    assertEqual(clMapPending(), true, "waiting for the map");
    // The rest of the message (signon 1) is held: no "prespawn" queued yet
    assertEqual(cls.message.cursize, 0, "queued client message bytes");

    await check({ sent, reliable, clock });
  } finally {
    // a case that still waits for its map: let the fetch settle, then drop it
    await new Promise((resolve) => setTimeout(resolve, 50));
    clCancelMapWait();
    sysSetClockOverride(null);
    net.netDrivers[FAKE_DRIVER] = savedDriver;
    restoreSockets();
    cls.state = saved.state;
    cls.netcon = saved.netcon;
    cls.signon = saved.signon;
    cls.demonum = saved.demonum;
    cls.demoplayback = saved.demoplayback;
    cls.message.data = savedClientMessage.data;
    cls.message.maxsize = savedClientMessage.maxsize;
    szClear(cls.message);
    net_framing.netMessage.data = savedMessage.data;
    net_framing.netMessage.maxsize = savedMessage.maxsize;
    net_framing.netMessage.cursize = savedMessage.cursize;
    msgState.netMessage = savedCommonMessage;
    comSetLooseFileBasePath("static/");
    await Deno.remove(tempDir, { recursive: true });
  }
}

export function expectHostError(fn: () => void, prefix: string): void {
  let thrown: unknown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }

  const message = thrown instanceof Error ? thrown.message : null;
  assertEqual(
    message?.startsWith("Host_Error: " + prefix),
    true,
    "Host_Error " + prefix + " (got " + (message ?? "nothing") + ")",
  );
}

// Runs fn with netMessage holding the bytes write() puts there.
export function withServerMessage(write: WriteMessage, fn: () => void): void {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
  };
  const savedCommon = msgState.netMessage;
  try {
    msgState.netMessage = net_framing.netMessage; // hostInit does this
    net_framing.netMessage.data = new Uint8Array(1024);
    net_framing.netMessage.maxsize = 1024;
    szClear(net_framing.netMessage);
    write(net_framing.netMessage);
    fn();
  } finally {
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = savedCommon;
  }
}

/** Parses `bytes` under `protocol`, then restores what the parse touched */
export function withServerBytes(
  protocol: number,
  bytes: ArrayLike<number>,
  fn: () => void,
): void {
  const saved = {
    state: cls.state,
    viewentity: cl.viewentity,
    playerentity: cl.playerentity,
  };
  try {
    assert(clSetProtocol(protocol, 0), "unknown protocol");
    withServerMessage(
      (m) => sizebuf.szWrite(m, new Uint8Array(bytes), bytes.length),
      fn,
    );
  } finally {
    clSetProtocol(PROTOCOL_ICARO, 0);
    cls.state = saved.state;
    cl.viewentity = saved.viewentity;
    cl.playerentity = saved.playerentity;
  }
}

/**
 * Writes PROTOCOL_ICARO's versioned hello (protocol.ts), then a maxclients of
 * 0, so a client that reads the whole hello stops at "Bad maxclients (0)"
 */
export function writeHello(
  m: SizeBufLike,
  revision: number,
  game: string,
  maxclients = 0,
  csprogs: [checksum: number, size: number] = [0, 0],
): void {
  msgWriteByte(m, svc_serverinfo);
  msgWriteLong(m, PROTOCOL_ICARO);
  msgWriteByte(m, 0); // marker
  msgWriteShort(m, revision);
  msgWriteString(m, game);
  msgWriteLong(m, csprogs[0]);
  msgWriteLong(m, csprogs[1]);
  msgWriteByte(m, maxclients);
}

/**
 * Parses `write`'s serverinfo, expecting a hostError starting `prefix`, then
 * runs `check` before restoring Icaro's reader
 */
export function expectServerinfoError(
  write: WriteMessage,
  prefix: string,
  check: () => void = () => {},
): void {
  const savedState = cls.state;
  TC_BindClient(); // Quake's client half, as CL_Host_Register installs it
  try {
    withServerMessage(
      write,
      () => expectHostError(() => clParseServerMessage(), prefix),
    );
    check();
  } finally {
    cls.state = savedState;
    clSetProtocol(PROTOCOL_ICARO, 0);
  }
}
