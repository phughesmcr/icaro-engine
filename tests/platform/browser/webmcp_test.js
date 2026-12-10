// Tests for progressive WebMCP adapter (document.modelContext.registerTool).

import { assert, assertEqual } from "../../support/assert.js";
import {
  webmcp,
  WebMCP_Init,
  WebMCP_Registered,
  WebMCP_Shutdown,
  WebMCP_Sync,
  WEBMCP_TOOL_NAMES,
} from "../../../src/platform/browser/webmcp.ts";
import {
  URLCfg_Parse,
  URLCfg_ParseCvarValue,
} from "../../../src/platform/browser/url_config.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_SetTransient,
} from "../../../src/core/console/cvar.ts";
import { Cmd_ServerMayRun } from "../../../src/core/console/cmd.ts";

Deno.test("WebMCP_Init gracefully no-ops when document.modelContext is unavailable", () => {
  const api = { observe: () => ({}) };
  assertEqual(
    JSON.stringify(WebMCP_Init(api, null)),
    JSON.stringify({ registered: 0, supported: false }),
    "null document",
  );
  assertEqual(
    JSON.stringify(WebMCP_Init(api, {})),
    JSON.stringify({ registered: 0, supported: false }),
    "document without modelContext",
  );
  assertEqual(
    JSON.stringify(WebMCP_Init(api, { modelContext: {} })),
    JSON.stringify({ registered: 0, supported: false }),
    "modelContext without registerTool",
  );
  assertEqual(
    JSON.stringify(
      WebMCP_Init(null, { modelContext: { registerTool() {} } }),
    ),
    JSON.stringify({ registered: 0, supported: false }),
    "null api",
  );
  WebMCP_Shutdown();
});

Deno.test("WebMCP_Init registers all 8 structured tools with valid schemas and delegates execute()", async () => {
  const calls = [];
  const api = {
    new_game: (map, skill) => {
      calls.push(["new_game", map, skill]);
      return { map: map ?? "lq_e1m1", skill: skill ?? 1 };
    },
    step: (action, tics, opts) => {
      calls.push(["step", action, tics, opts]);
      return { tics };
    },
    goto: (target, opts) => {
      calls.push(["goto", target, opts]);
      return { reached: true };
    },
    turn_to: (target, opts) => {
      calls.push(["turn_to", target, opts]);
      return { facing: target };
    },
    attack: (id, opts) => {
      calls.push(["attack", id, opts]);
      return { target: id, killed: true };
    },
    observe: (opts) => {
      calls.push(["observe", opts]);
      return { hp: 100 };
    },
    cmd: (text) => {
      calls.push(["cmd", text]);
      return { ran: text };
    },
    screenshot: (width) => {
      calls.push(["screenshot", width]);
      return "data:image/png;base64,abc";
    },
  };

  const tools = new Map();
  const fakeDoc = {
    modelContext: {
      registerTool(tool) {
        tools.set(tool.name, tool);
      },
    },
  };

  const res = WebMCP_Init(api, fakeDoc);
  WebMCP_Shutdown();
  assertEqual(res.supported, true, "supported");
  assertEqual(res.registered, WEBMCP_TOOL_NAMES.length, "registered 8 tools");

  for (const name of WEBMCP_TOOL_NAMES) {
    const tool = tools.get(name);
    assert(tool !== undefined, `${name} registered`);
    assert(
      typeof tool.description === "string" && tool.description.length > 0,
      `${name} has description`,
    );
    assertEqual(tool.inputSchema?.type, "object", `${name} schema type object`);
    assertEqual(typeof tool.execute, "function", `${name} has execute`);
  }

  // Exercise each tool's delegation
  const ng = await tools.get("icaro_new_game").execute({
    map: "start",
    skill: 2,
  });
  assertEqual(ng.map, "start", "new_game map");
  assertEqual(ng.skill, 2, "new_game skill");

  await tools.get("icaro_step").execute({
    action: { buttons: ["forward"] },
    tics: 10,
    ents: 5,
  });
  assertEqual(calls[1][0], "step", "step called");
  assertEqual(calls[1][2], 10, "step tics");
  assertEqual(calls[1][3].ents, 5, "step opts.ents");

  await tools.get("icaro_goto").execute({
    pos: [10, 20, 30],
    stop_on_enemy: false,
  });
  assertEqual(calls[2][0], "goto", "goto called");
  assertEqual(calls[2][1].join(","), "10,20,30", "goto pos");
  assertEqual(calls[2][2].stop_on_enemy, false, "goto stop_on_enemy");

  await tools.get("icaro_turn_to").execute({ yaw: 90, pitch: -10 });
  assertEqual(calls[3][0], "turn_to", "turn_to called");
  assertEqual(calls[3][1].yaw, 90, "turn_to yaw");

  await tools.get("icaro_attack").execute({ id: 7, max_tics: 100 });
  assertEqual(calls[4][0], "attack", "attack called");
  assertEqual(calls[4][1], 7, "attack id");

  const obs = await tools.get("icaro_observe").execute({ map: 21 });
  assertEqual(obs.hp, 100, "observe result");
  assertEqual(calls[5][1].map, 21, "observe map opt");

  const cmdRes = await tools.get("icaro_cmd").execute({ text: "god" });
  assertEqual(cmdRes.ran, "god", "cmd delegated");

  const shot = await tools.get("icaro_screenshot").execute({ width: 640 });
  assertEqual(shot, "data:image/png;base64,abc", "screenshot delegated");
  assertEqual(calls[7][1], 640, "screenshot width");
});

Deno.test("WebMCP_Init handles registration throws and invalid/failing execute() calls cleanly", async () => {
  const registered = [];
  const fakeDoc = {
    modelContext: {
      registerTool(tool) {
        if (tool.name === "icaro_cmd") {
          throw new Error("already registered");
        }
        registered.push(tool);
      },
    },
  };
  const api = {
    observe: () => {
      throw new Error("game not started");
    },
    goto: () => {},
    attack: () => {},
    turn_to: () => {},
    cmd: () => {},
  };

  const res = WebMCP_Init(api, fakeDoc);
  WebMCP_Shutdown();
  assertEqual(res.supported, true, "supported");
  assertEqual(
    res.registered,
    WEBMCP_TOOL_NAMES.length - 1,
    "continued registering after single throw",
  );

  const byName = new Map(registered.map((t) => [t.name, t]));

  const obsErr = await byName.get("icaro_observe").execute({});
  assertEqual(obsErr.ok, false, "thrown error wrapped");
  assertEqual(obsErr.error, "game not started", "error message preserved");

  const gotoErr = await byName.get("icaro_goto").execute({});
  assertEqual(gotoErr.ok, false, "missing goto target handled");

  const attackErr = await byName.get("icaro_attack").execute({});
  assertEqual(attackErr.ok, false, "missing attack id handled");

  const turnErr = await byName.get("icaro_turn_to").execute({});
  assertEqual(turnErr.ok, false, "missing turn_to target handled");
});

// A host like the WebMCP draft's: a name can't be registered twice, and
// aborting the signal a tool was registered with removes it
function FakeModelContext() {
  const tools = new Map();
  let calls = 0;
  return {
    tools,
    calls: () => calls,
    modelContext: {
      registerTool(tool, options) {
        calls++;
        if (tools.has(tool.name)) throw new Error("already registered");
        tools.set(tool.name, tool);
        options.signal.addEventListener("abort", () => {
          if (tools.get(tool.name) === tool) tools.delete(tool.name);
        });
      },
    },
  };
}

Deno.test("webmcp cvar is archived and off by default", () => {
  assertEqual(webmcp.name, "webmcp", "name");
  assertEqual(webmcp.string, "0", "default string");
  assertEqual(webmcp.value, 0, "default value");
  assertEqual(webmcp.archive, true, "archived");
});

Deno.test("WebMCP_Sync registers nothing while webmcp is 0", () => {
  const host = FakeModelContext();
  try {
    for (let i = 0; i < 3; i++) {
      assertEqual(
        WebMCP_Sync({}, webmcp.value !== 0, host),
        null,
        "no change while off",
      );
    }
    assertEqual(host.calls(), 0, "registerTool never called");
    assertEqual(WebMCP_Registered(), false, "not registered");
  } finally {
    WebMCP_Shutdown();
  }
});

Deno.test("WebMCP_Sync registers on opt-in and removes on opt-out, repeatedly", () => {
  const host = FakeModelContext();
  try {
    for (let round = 0; round < 2; round++) {
      const on = WebMCP_Sync({}, true, host);
      assertEqual(on.enabled, true, "enabled");
      assertEqual(on.supported, true, "supported");
      assertEqual(
        on.registered,
        WEBMCP_TOOL_NAMES.length,
        "all tools registered, round " + round,
      );
      assertEqual(host.tools.size, WEBMCP_TOOL_NAMES.length, "host has tools");
      assertEqual(WebMCP_Registered(), true, "registered");
      assertEqual(WebMCP_Sync({}, true, host), null, "no change while on");

      const off = WebMCP_Sync({}, false, host);
      assertEqual(off.enabled, false, "disabled");
      assertEqual(off.registered, WEBMCP_TOOL_NAMES.length, "count removed");
      assertEqual(host.tools.size, 0, "abort removed every tool");
      assertEqual(WebMCP_Registered(), false, "not registered");
      assertEqual(WebMCP_Sync({}, false, host), null, "no change while off");
    }
    assertEqual(
      host.calls(),
      WEBMCP_TOOL_NAMES.length * 2,
      "one registerTool per tool per opt-in",
    );
  } finally {
    WebMCP_Shutdown();
  }
});

Deno.test("turning WebMCP off calls unregisterTool where the host has it", () => {
  const removed = [];
  const host = {
    modelContext: {
      registerTool() {},
      unregisterTool(name) {
        removed.push(name);
      },
    },
  };
  try {
    WebMCP_Sync({}, true, host);
    WebMCP_Sync({}, false, host);
    assertEqual(removed.join(","), WEBMCP_TOOL_NAMES.join(","), "unregistered");
  } finally {
    WebMCP_Shutdown();
  }
});

Deno.test("WebMCP_Init catches a host's promise rejections (the draft's registerTool is async)", async () => {
  const host = {
    modelContext: {
      registerTool() {
        return Promise.reject(new Error("already registered"));
      },
    },
  };
  try {
    WebMCP_Sync({}, true, host);
    // an unhandled rejection would fail this test once the microtasks run
    await new Promise((resolve) => setTimeout(resolve, 0));
    assertEqual(WebMCP_Registered(), true, "still opted in");
  } finally {
    WebMCP_Shutdown();
  }
});

Deno.test("WebMCP_Sync reports an unsupported browser once, without retrying", () => {
  try {
    const on = WebMCP_Sync({}, true, {});
    assertEqual(on.supported, false, "unsupported");
    assertEqual(on.registered, 0, "nothing registered");
    assertEqual(WebMCP_Sync({}, true, {}), null, "no retry every frame");
  } finally {
    WebMCP_Shutdown();
  }
});

Deno.test("a URL or a remote server can't turn webmcp on", () => {
  const result = URLCfg_ParseCvarValue("webmcp", "1");
  assert(result.error !== undefined, "?cfg.webmcp is refused");
  const cfg = URLCfg_Parse("?cfg.webmcp=1");
  assertEqual(cfg.cvars.length, 0, "no cvar from the link");

  // the trust gates themselves, with the cvar registered as in a browser
  if (Cvar_FindVar("webmcp") === null) Cvar_RegisterVariable(webmcp);
  Cvar_SetTransient("webmcp", "1");
  assertEqual(webmcp.string, "0", "Cvar_SetTransient refuses it");
  assertEqual(Cmd_ServerMayRun("webmcp"), false, "a stuffcmd can't set it");
});
