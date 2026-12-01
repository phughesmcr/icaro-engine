// Progressive WebMCP adapter (Chrome 152+ standard `document.modelContext`).
// Registers Icaro's structured agent tools (window.icaro) so in-browser AI
// agents can discover and invoke them via JSON schemas without DOM scraping.
// Gracefully no-ops when `document.modelContext.registerTool` is unavailable.

export const WEBMCP_TOOL_NAMES = Object.freeze([
  "icaro_new_game",
  "icaro_step",
  "icaro_goto",
  "icaro_turn_to",
  "icaro_attack",
  "icaro_observe",
  "icaro_cmd",
  "icaro_screenshot",
]);

function _extractOpts(args) {
  const opts = {};
  if (typeof args.ents === "number") opts.ents = args.ents;
  if (typeof args.map === "number") opts.map = args.map;
  if (typeof args.max_tics === "number") opts.max_tics = args.max_tics;
  if (typeof args.stop_on_enemy === "boolean") {
    opts.stop_on_enemy = args.stop_on_enemy;
  }
  return opts;
}

function _safeExecute(fn) {
  return async (rawArgs) => {
    const args = rawArgs !== null && typeof rawArgs === "object" ? rawArgs : {};
    try {
      return await fn(args);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}

/** Builds the WebMCP tool descriptors bound to an Icaro agent API instance. */
export function WebMCP_BuildTools(api) {
  return [
    {
      name: "icaro_new_game",
      description:
        "Start a new Quake game on the specified map and skill level.",
      inputSchema: {
        type: "object",
        properties: {
          map: {
            type: "string",
            description: "Map name to load (e.g. lq_e1m1, start, e1m1).",
          },
          skill: {
            type: "integer",
            minimum: 0,
            maximum: 3,
            description: "Skill level: 0 easy, 1 normal, 2 hard, 3 nightmare.",
          },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.new_game !== "function") {
          throw new Error("icaro.new_game is unavailable");
        }
        return api.new_game(args.map, args.skill);
      }),
    },
    {
      name: "icaro_step",
      description:
        "Advance the simulation by N tics while applying movement, look, and button inputs.",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "object",
            description:
              "Action fields: buttons, forward, side, up, yaw, pitch, face, impulse.",
            properties: {
              buttons: {
                oneOf: [
                  { type: "string" },
                  { type: "array", items: { type: "string" } },
                ],
              },
              forward: { type: "number" },
              side: { type: "number" },
              up: { type: "number" },
              yaw: { type: "number" },
              pitch: { type: "number" },
              face: { type: "number" },
              impulse: { type: "integer", minimum: 0, maximum: 255 },
            },
          },
          tics: {
            type: "integer",
            minimum: 1,
            maximum: 720,
            description:
              "Number of 72 Hz simulation tics to advance (default 1).",
          },
          ents: { type: "integer", minimum: 0, maximum: 64 },
          map: { type: "integer", minimum: 0, maximum: 41 },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.step !== "function") {
          throw new Error("icaro.step is unavailable");
        }
        return api.step(
          args.action ?? {},
          args.tics ?? 1,
          _extractOpts(args),
        );
      }),
    },
    {
      name: "icaro_goto",
      description:
        "Navigate along the level walk graph to an entity id or [x, y, z] position.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "integer", minimum: 1, description: "Target entity id." },
          pos: {
            type: "array",
            items: { type: "number" },
            minItems: 3,
            maxItems: 3,
            description: "Target [x, y, z] world coordinates.",
          },
          max_tics: { type: "integer", minimum: 1, maximum: 8640 },
          stop_on_enemy: { type: "boolean" },
          ents: { type: "integer", minimum: 0, maximum: 64 },
          map: { type: "integer", minimum: 0, maximum: 41 },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.goto !== "function") {
          throw new Error("icaro.goto is unavailable");
        }
        let target;
        if (typeof args.id === "number") {
          target = args.id;
        } else if (Array.isArray(args.pos) && args.pos.length === 3) {
          target = args.pos;
        } else {
          throw new Error("icaro_goto requires id or pos [x, y, z]");
        }
        return api.goto(target, _extractOpts(args));
      }),
    },
    {
      name: "icaro_turn_to",
      description:
        "Turn the player view toward an entity id or absolute yaw/pitch angles without advancing time.",
      inputSchema: {
        type: "object",
        properties: {
          id: {
            type: "integer",
            minimum: 1,
            description: "Entity id to face.",
          },
          yaw: { type: "number", description: "Absolute yaw in degrees." },
          pitch: { type: "number", description: "Absolute pitch in degrees." },
          ents: { type: "integer", minimum: 0, maximum: 64 },
          map: { type: "integer", minimum: 0, maximum: 41 },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.turn_to !== "function") {
          throw new Error("icaro.turn_to is unavailable");
        }
        let target;
        if (typeof args.id === "number") {
          target = args.id;
        } else if (typeof args.yaw === "number") {
          target = typeof args.pitch === "number" ?
            { yaw: args.yaw, pitch: args.pitch } :
            { yaw: args.yaw };
        } else {
          throw new Error("icaro_turn_to requires id or yaw");
        }
        return api.turn_to(target, _extractOpts(args));
      }),
    },
    {
      name: "icaro_attack",
      description:
        "Aim at and fire upon a target entity id until defeated, lost, or max_tics elapses.",
      inputSchema: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "integer", minimum: 1, description: "Target entity id." },
          max_tics: { type: "integer", minimum: 1, maximum: 4320 },
          stop_on_enemy: { type: "boolean" },
          ents: { type: "integer", minimum: 0, maximum: 64 },
          map: { type: "integer", minimum: 0, maximum: 41 },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.attack !== "function") {
          throw new Error("icaro.attack is unavailable");
        }
        if (typeof args.id !== "number") {
          throw new Error("icaro_attack requires numeric id");
        }
        return api.attack(args.id, _extractOpts(args));
      }),
    },
    {
      name: "icaro_observe",
      description:
        "Return the current structured game observation (player status, nearby entities, events, optional ASCII map).",
      inputSchema: {
        type: "object",
        properties: {
          ents: { type: "integer", minimum: 0, maximum: 64 },
          map: { type: "integer", minimum: 0, maximum: 41 },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.observe !== "function") {
          throw new Error("icaro.observe is unavailable");
        }
        return api.observe(_extractOpts(args));
      }),
    },
    {
      name: "icaro_cmd",
      description:
        "Execute a Quake console command string (e.g. map, god, give).",
      inputSchema: {
        type: "object",
        required: ["text"],
        properties: {
          text: {
            type: "string",
            minLength: 1,
            description: "Console command text to execute.",
          },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.cmd !== "function") {
          throw new Error("icaro.cmd is unavailable");
        }
        if (typeof args.text !== "string" || args.text.length === 0) {
          throw new Error("icaro_cmd requires non-empty text");
        }
        return api.cmd(args.text);
      }),
    },
    {
      name: "icaro_screenshot",
      description:
        "Capture the current rendered frame + HUD overlay as a data URL image.",
      inputSchema: {
        type: "object",
        properties: {
          width: {
            type: "integer",
            minimum: 64,
            maximum: 1920,
            description: "Output width in pixels (default 320).",
          },
        },
        additionalProperties: false,
      },
      execute: _safeExecute((args) => {
        if (typeof api.screenshot !== "function") {
          throw new Error("icaro.screenshot is unavailable");
        }
        return api.screenshot(args.width);
      }),
    },
  ];
}

/**
 * Registers Icaro's agent tools with `doc.modelContext.registerTool` when
 * supported by the browser (Chrome 152+ WebMCP).
 */
export function WebMCP_Init(api, doc = globalThis.document) {
  const modelContext = doc?.modelContext;
  if (
    api === null || api === undefined ||
    modelContext === null || modelContext === undefined ||
    typeof modelContext.registerTool !== "function"
  ) {
    return { registered: 0, supported: false };
  }

  const tools = WebMCP_BuildTools(api);
  let registered = 0;
  for (const tool of tools) {
    try {
      modelContext.registerTool(tool);
      registered++;
    } catch {
      // Skip tools rejected by the host (e.g. already registered)
    }
  }
  return { registered, supported: true };
}
