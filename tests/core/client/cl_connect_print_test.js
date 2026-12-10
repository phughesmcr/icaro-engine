// One connect prints "Connecting to ..." once. WinQuake prints no such line;
// CL_EstablishConnection (cl_main.ts) is its only source here.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/gl_rsurf.ts");

const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const zone = await import("../../../src/core/common/zone.ts");
const host_cmd = await import("../../../src/core/host/host_cmd.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const netMain = await import("../../../src/core/net/net_main.ts");
const { NET_RegisterBrowserTransports } = await import(
  "../../../src/app/net_browser.ts"
);
NET_RegisterBrowserTransports();
const consolejs = await import("../../../src/core/console/console.ts");
const { cls, ca_disconnected } = await import(
  "../../../src/core/client/client.ts"
);
const { CL_Disconnect, CL_EstablishConnection } = await import(
  "../../../src/core/client/cl_main.ts"
);
const { TC_BindClientHost } = await import("../../support/client_host_bind.js");

const printed = [];
const capture = (fmt, ...args) =>
  printed.push(
    args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
  );
common.Con_SetPrintFunctions(capture, () => {});

zone.Memory_Init();
cmd.Cbuf_Init();
cmd.Cmd_Init();
host_cmd.Host_InitCommands(quakeGame);
netMain.NET_Init();
cls.state = ca_disconnected;
// The client host_cmd.ts's connect reaches (Host_Init installs it)
TC_BindClientHost({ CL_Disconnect, CL_EstablishConnection });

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
    CL_Disconnect();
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
    cmd.Cmd_ExecuteString(`connect "${REMOTE}"`, cmd.src_command)
  );
  assertOneLine(lines, REMOTE);
});

// A lost connection's retries and the rejoin after a map download both call
// CL_EstablishConnection quietly (cl_reconnect.ts)
Deno.test("connect: a quiet retry prints Connecting to once", async () => {
  const lines = await connectingLines(() =>
    CL_EstablishConnection(REMOTE, true)
  );
  assertOneLine(lines, REMOTE);
});

Deno.test("connect: a local server prints Connecting to once", async () => {
  const lines = await connectingLines(() =>
    cmd.Cmd_ExecuteString("connect local", cmd.src_command)
  );
  assertOneLine(lines, "local");
});
