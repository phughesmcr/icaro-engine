// One connect prints "Connecting to ..." once. WinQuake prints no such line;
// clEstablishConnection (connection.ts) is its only source here.
// @ts-nocheck: converted from JavaScript, not typed yet

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const zone = await import("../../src/console/flush_command.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
const netMain = await import("../../src/net/driver.ts");
const { netRegisterBrowserTransports } = await import(
  "../../apps/web/src/net_browser.ts"
);
netRegisterBrowserTransports();
const sprintf_ns = await import("../../src/console/sprintf.ts");
const { cls } = await import("../../src/client/session.ts");
const { ca_disconnected } = await import(
  "../../src/host/client_port.ts"
);
const { clDisconnect, clEstablishConnection } = await import(
  "../../src/client/connection.ts"
);
const { TC_BindClientHost } = await import("../support/client_host_bind.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
const { clrGiveUp } = await import(
  "../../src/client/net/reconnect.ts"
);
wireServerPorts({ ...noClientPorts, giveUpReconnect: clrGiveUp });

const printed = [];
const capture = (fmt, ...args) =>
  printed.push(
    args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
  );
common.conSetPrintFunctions(capture, () => {});

zone.memoryInit();
cmd.cbufInit();
cmd.cmdInit();
hostInitCommands(quakeGame);
netMain.netInit();
cls.state = ca_disconnected;
// The client host/commands/connect_commands.ts's connect reaches (hostInit installs it)
TC_BindClientHost({ clDisconnect, clEstablishConnection });

// An unparseable ws:// address: the WebSocket driver's connect is async, like
// every remote transport's, and fails before it opens a socket.
const REMOTE = "ws://[";

/** The "Connecting to" lines printed while run() and what it starts run. */
async function connectingLines(run) {
  printed.length = 0;
  try {
    await run();
    // `connect` doesn't return its promise; let it settle
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    clDisconnect();
  }
  // Case-sensitive: the drivers' own "WebSocket connecting to" doesn't count
  return printed.join("").split("\n").filter((line) =>
    line.startsWith("Connecting to ")
  );
}

function assertOneLine(lines, host) {
  const expected = JSON.stringify([`Connecting to ${host}...`]);
  if (JSON.stringify(lines) !== expected) {
    throw new Error(`expected ${expected}, got ${JSON.stringify(lines)}`);
  }
}

Deno.test("connect: a remote server prints Connecting to once", async () => {
  const lines = await connectingLines(() =>
    cmd.cmdExecuteString(`connect "${REMOTE}"`, cmd_state.srcCommand)
  );
  assertOneLine(lines, REMOTE);
});

// A lost connection's retries and the rejoin after a map download both call
// clEstablishConnection quietly (reconnect.ts)
Deno.test("connect: a quiet retry prints Connecting to once", async () => {
  const lines = await connectingLines(() =>
    clEstablishConnection(REMOTE, true)
  );
  assertOneLine(lines, REMOTE);
});

Deno.test("connect: a local server prints Connecting to once", async () => {
  const lines = await connectingLines(() =>
    cmd.cmdExecuteString("connect local", cmd_state.srcCommand)
  );
  assertOneLine(lines, "local");
});
