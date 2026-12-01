// Tests for progressive WebMCP adapter (document.modelContext.registerTool).

import {
  WebMCP_Init,
  WEBMCP_TOOL_NAMES,
} from "../src/platform/browser/webmcp.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${expected}, got ${actual}`);
  }
}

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
