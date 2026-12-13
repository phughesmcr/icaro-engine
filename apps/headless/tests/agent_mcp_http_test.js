// apps/headless/agent_mcp_http.ts: MCP over HTTP for the play server. The request
// handler is called with Request objects, so no test opens a socket.

import {
  assert,
  assertEqual,
  assertJson,
  assertThrows,
} from "../../../tests/support/assert.js";
import { agent_mcp_server } from "../agent_mcp.ts";
import {
  agent_mcp_http_args,
  agent_mcp_http_handler,
  agent_mcp_http_listen,
  agent_mcp_http_token,
  HTTP_BURST,
  HTTP_DEFAULT_PORT,
  HTTP_IDLE_MS,
  HTTP_TOKEN_FILE,
} from "../agent_mcp_http.ts";
import {
  MODERN_META,
  MODERN_VERSION,
} from "../../../tests/support/agent_mcp_client.js";

const TOKEN = "t".repeat(64);
const PORT = HTTP_DEFAULT_PORT;
const URL_MCP = "http://127.0.0.1:" + PORT + "/mcp";

// A handler on a clock the test moves
function server() {
  const clock = { now: 0 };
  const handle = agent_mcp_http_handler({
    token: TOKEN,
    port: PORT,
    server: agent_mcp_server,
    now: () => clock.now,
  });
  return { clock, handle };
}

function request(message, headers = {}, method = "POST", url = URL_MCP) {
  const all = {
    authorization: "Bearer " + TOKEN,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...headers,
  };
  for (const name of Object.keys(all)) {
    if (all[name] === null) delete all[name];
  }
  return new Request(url, {
    method,
    headers: all,
    body: method === "POST" ?
      (typeof message === "string" ? message : JSON.stringify(message)) :
      undefined,
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "icaro-test", version: "1" },
  },
};
const TOOLS_LIST = { jsonrpc: "2.0", id: 2, method: "tools/list" };

async function status(handle, ...args) {
  const response = await handle(request(...args));
  await response.body?.cancel();
  return response.status;
}

// Opens the session and returns the headers that name it
async function open(handle) {
  const response = await handle(request(INITIALIZE));
  assertEqual(response.status, 200);
  const id = response.headers.get("mcp-session-id");
  assert(id !== null, "no session id");
  assertEqual((await response.json()).result.serverInfo.name, "icaro-engine");
  const session = {
    "mcp-session-id": id,
    "mcp-protocol-version": "2025-11-25",
  };
  assertEqual(
    await status(handle, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }, session),
    202,
  );
  return session;
}

Deno.test("--http and --port are taken out of the command line", () => {
  assertJson(agent_mcp_http_args(["-base", "id1"]), {
    port: null,
    rest: ["-base", "id1"],
  });
  assertJson(agent_mcp_http_args(["--http", "-rogue"]), {
    port: HTTP_DEFAULT_PORT,
    rest: ["-rogue"],
  });
  assertEqual(agent_mcp_http_args(["--port", "9000", "--http"]).port, 9000);
  for (
    const bad of [
      ["--port", "9000"],
      ["--http", "--port"],
      ["--http", "--port", "0"],
      ["--http", "--port", "65536"],
      ["--http", "--port", "0.0.0.0:80"],
    ]
  ) {
    assertThrows(() => agent_mcp_http_args(bad), /--port/, bad.join(" "));
  }
});

Deno.test("the token is made once, for its owner only, and then reused", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const first = await agent_mcp_http_token(dir + "/");
    assertEqual(first.path, dir + "/" + HTTP_TOKEN_FILE);
    assert(/^[0-9a-f]{64}$/.test(first.token), "not 32 random bytes");
    if (Deno.build.os !== "windows") {
      assertEqual((await Deno.stat(first.path)).mode & 0o777, 0o600);
    }
    assertEqual((await agent_mcp_http_token(dir)).token, first.token);

    await Deno.writeTextFile(first.path, "\n");
    const error = await agent_mcp_http_token(dir).then(() => "", String);
    assert(error.includes("holds no token"), error);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the listener binds 127.0.0.1", () => {
  let bound = null;
  agent_mcp_http_listen(
    { token: TOKEN, port: PORT, server: agent_mcp_server },
    (options) => bound = options,
  );
  assertEqual(bound.hostname, "127.0.0.1");
  assertEqual(bound.port, PORT);
});

Deno.test("a missing or wrong bearer token is refused", async () => {
  const { handle } = server();
  for (
    const authorization of [
      null,
      "Bearer ",
      "Bearer " + TOKEN + "x",
      "Bearer " + TOKEN.slice(1),
      "Basic " + TOKEN,
      TOKEN,
    ]
  ) {
    const response = await handle(request(INITIALIZE, { authorization }));
    assertEqual(response.status, 401, String(authorization));
    assertEqual(response.headers.get("www-authenticate"), "Bearer");
    await response.body?.cancel();
  }
});

Deno.test("a foreign Origin is refused, even with the token", async () => {
  const { handle } = server();
  for (
    const origin of [
      "https://example.com",
      "http://localhost:5173",
      "http://127.0.0.1.example.com:" + PORT,
      "null",
    ]
  ) {
    assertEqual(await status(handle, INITIALIZE, { origin }), 403, origin);
  }
  const own = { origin: "http://localhost:" + PORT };
  assertEqual(await status(handle, INITIALIZE, own), 200);
});

Deno.test("other paths, methods and bodies are refused", async () => {
  const { handle } = server();
  assertEqual(
    await status(handle, INITIALIZE, {}, "POST", URL_MCP + "/x"),
    404,
  );
  assertEqual(await status(handle, null, {}, "GET"), 405);
  assertEqual(await status(handle, "{"), 400);
  assertEqual(await status(handle, " ".repeat(1024 * 1024 + 1)), 413);
  assertEqual(await status(handle, TOOLS_LIST), 400); // no session yet
});

Deno.test("a second session is refused until the first is deleted", async () => {
  const { handle } = server();
  const first = await open(handle);
  assertEqual(await status(handle, INITIALIZE), 409);
  assertEqual(
    await status(handle, TOOLS_LIST, { ...first, "mcp-session-id": "other" }),
    404,
  );
  assertEqual(await status(handle, TOOLS_LIST, first), 200);

  assertEqual(await status(handle, null, first, "DELETE"), 200);
  assertEqual(await status(handle, TOOLS_LIST, first), 404);
  await open(handle);
});

Deno.test("two initializes at once make one session", async () => {
  const { handle } = server();
  const both = await Promise.all([
    status(handle, INITIALIZE),
    status(handle, INITIALIZE),
  ]);
  assertJson(both.sort(), [200, 409]);
});

Deno.test("an idle session gives way to a new one", async () => {
  const { clock, handle } = server();
  const first = await open(handle);
  clock.now += HTTP_IDLE_MS - 1;
  assertEqual(await status(handle, INITIALIZE), 409);
  clock.now += 1;
  const second = await open(handle);
  assertEqual(await status(handle, TOOLS_LIST, first), 404);
  assertEqual(await status(handle, TOOLS_LIST, second), 200);
});

Deno.test("an initialize the transport refuses leaves no session", async () => {
  const { handle } = server();
  assertEqual(
    await status(handle, INITIALIZE, { accept: "application/json" }),
    406,
  );
  await open(handle);
});

Deno.test("a 2026-07-28 request gets an error to fall back from", async () => {
  const { handle } = server();
  const discover = {
    jsonrpc: "2.0",
    id: 1,
    method: "server/discover",
    params: { _meta: MODERN_META },
  };
  const headers = { "mcp-protocol-version": MODERN_VERSION };
  assertEqual(await status(handle, discover, headers), 400);
  const session = await open(handle);
  assertEqual(
    await status(handle, discover, { ...session, ...headers }),
    400,
  );
});

Deno.test("a flood is refused, and the allowance comes back", async () => {
  const { clock, handle } = server();
  const codes = [];
  for (let i = 0; i < HTTP_BURST + 5; i++) {
    codes.push(await status(handle, TOOLS_LIST));
  }
  assertEqual(codes.filter((c) => c === 429).length, 5);
  assertEqual(codes[HTTP_BURST - 1], 400);
  // requests without the token spend nothing
  assertEqual(
    await status(handle, TOOLS_LIST, { authorization: null }),
    401,
  );
  clock.now += 1000;
  assertEqual(await status(handle, TOOLS_LIST), 400);
});

// agent.ts keeps a MessageChannel open for its yields, and the host runs
// once per process
Deno.test({
  name:
    "server-only tiers are refused without a local server, and no room can be joined",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { handle } = server();
    const session = await open(handle);
    let id = 10;
    const call = async (name, args = {}) => {
      const response = await handle(request({
        jsonrpc: "2.0",
        id: id++,
        method: "tools/call",
        params: { name, arguments: args },
      }, session));
      assertEqual(response.status, 200);
      const { result } = await response.json();
      return {
        error: result.isError === true,
        text: result.content[0].text,
      };
    };
    const refused = async (name, args) => {
      const r = await call(name, args);
      assert(r.error, name + " was not refused: " + r.text);
      assert(r.text.includes("needs a local server"), r.text);
    };

    const tools = await handle(request(TOOLS_LIST, session));
    assertJson(
      (await tools.json()).result.tools.map((t) => t.name),
      [
        "start",
        "step",
        "goto",
        "turn_to",
        "attack",
        "observe",
        "rl_spec",
        "rl_step",
        "cmd",
        "key",
        "menu",
        "screenshot",
      ],
    );

    await refused("observe", { map: 21 });
    await refused("observe", { truth: true });
    await refused("step", { map: 5 });
    assertEqual((await call("observe")).error, false);
    assertEqual((await call("rl_spec", { map: 5 })).error, false);

    assertEqual((await call("start", { seed: 1 })).error, false);
    const seen = await call("observe", { map: 5, truth: true });
    assertEqual(seen.error, false, seen.text);

    await call("cmd", { text: "disconnect" });
    await refused("observe", { map: 5 });

    // No remote transports (and here no net permission): no public room
    await call("cmd", { text: "connect wss://rooms.example/room/1" });
    await call("step", { tics: 8 });
    const { cls } = await import("../../../src/client/session.ts");
    const { ca_connected } = await import("../../../src/host/client_port.ts");
    assert(cls.state !== ca_connected, "joined a remote server");
    await refused("observe", { map: 5 });
  },
});
