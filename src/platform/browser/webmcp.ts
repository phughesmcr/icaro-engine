/// <reference lib="dom" />
// Origin: Icaro
// Progressive WebMCP adapter (Chrome 152+ standard `document.modelContext`).
// Registers Icaro's structured agent tools (window.icaro) so in-browser AI
// agents can discover and invoke them via JSON schemas without DOM scraping.
// Gracefully no-ops when `document.modelContext.registerTool` is unavailable.
//
// Opt-in: nothing is registered until the player sets the archived `webmcp`
// cvar to 1 (console or saved config). src/app/main.ts registers the cvar and calls
// WebMCP_Sync every frame, so changing it registers or removes the tools
// live. A URL can't set it (it has no URL_SAFE flag and no url_config.ts
// value check) and nor can a remote server (it has no SERVER_OK flag; see
// platform/trust.ts): icaro_cmd runs any console command, so only the player
// may turn this on.

/**
 * The `webmcp` cvar: 1 registers the agent tools with the browser's WebMCP
 * host, 0 (the default) registers none. Saved with the config.
 */
export const webmcp = {
  name: "webmcp",
  string: "0",
  value: 0,
  archive: true,
};

/** A tool's arguments as the WebMCP host passes them (checked before use) */
export interface WebMCP_Args {
  readonly [key: string]: unknown;
}

/** The observation options _extractOpts copies from a tool's arguments */
export interface WebMCP_Opts {
  ents?: number;
  map?: number;
  max_tics?: number;
  stop_on_enemy?: boolean;
}

/**
 * The agent API (window.icaro, agent.ts) as these tools call it. Every method
 * is optional: a tool checks for its method and fails without it.
 */
export interface WebMCP_Api {
  new_game?(map: unknown, skill: unknown): unknown;
  step?(action: unknown, tics: unknown, opts: WebMCP_Opts): unknown;
  goto?(target: number | unknown[], opts: WebMCP_Opts): unknown;
  turn_to?(
    target: number | { yaw: number; pitch?: number },
    opts: WebMCP_Opts,
  ): unknown;
  attack?(id: number, opts: WebMCP_Opts): unknown;
  observe?(opts: WebMCP_Opts): unknown;
  cmd?(text: string): unknown;
  screenshot?(width: unknown): unknown;
}

/** One tool descriptor, as WebMCP_BuildTools makes it */
export interface WebMCP_Tool {
  name: string;
  description: string;
  inputSchema: object;
  execute: (rawArgs: unknown) => Promise<unknown>;
}

/** The WebMCP draft's document.modelContext, as far as this module uses it */
export interface WebMCP_ModelContext {
  registerTool?(
    tool: WebMCP_Tool,
    options: { signal: AbortSignal },
  ): PromiseLike<unknown> | null | undefined;
  /** The older draft's removal by name */
  unregisterTool?(name: string): void;
}

/** A document that may have the WebMCP host (tests pass a stand-in) */
export interface WebMCP_Document {
  readonly modelContext?: WebMCP_ModelContext | null;
}

// The WebMCP draft (W3C Web Machine Learning Community Group,
// https://webmachinelearning.github.io/webmcp/) adds document.modelContext;
// TypeScript's DOM lib doesn't have it yet. Optional and readonly, declared
// only here, the one file that reads it.
declare global {
  interface Document {
    /** WebMCP (Chrome 152+), not yet in TypeScript's DOM lib */
    readonly modelContext?: WebMCP_ModelContext | null;
  }
}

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

function _extractOpts(args: WebMCP_Args): WebMCP_Opts {
  const opts: WebMCP_Opts = {};
  if (typeof args.ents === "number") opts.ents = args.ents;
  if (typeof args.map === "number") opts.map = args.map;
  if (typeof args.max_tics === "number") opts.max_tics = args.max_tics;
  if (typeof args.stop_on_enemy === "boolean") {
    opts.stop_on_enemy = args.stop_on_enemy;
  }
  return opts;
}

/** Whether a tool's raw arguments are an object to read fields from */
function _isArgs(rawArgs: unknown): rawArgs is WebMCP_Args {
  return rawArgs !== null && typeof rawArgs === "object";
}

function _safeExecute(
  fn: (args: WebMCP_Args) => unknown,
): (rawArgs: unknown) => Promise<unknown> {
  return async (rawArgs: unknown) => {
    const args: WebMCP_Args = _isArgs(rawArgs) ? rawArgs : {};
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
export function WebMCP_BuildTools(api: WebMCP_Api): WebMCP_Tool[] {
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

// The registration WebMCP_Init made: the signal its tools were registered
// with (aborting it removes them), the host, and the names it accepted
let webmcp_controller: AbortController | null = null;
let webmcp_context: WebMCP_ModelContext | null = null;
let webmcp_names: string[] = [];
// Whether the tools were last asked for (WebMCP_Sync acts on a change only)
let webmcp_applied = false;

function WebMCP_IgnoreRejection() {
  // a tool the host refused (e.g. a name another script registered)
}

/**
 * Registers Icaro's agent tools with `doc.modelContext.registerTool` when
 * supported by the browser (Chrome 152+ WebMCP), first removing any this
 * module registered before. Each tool is registered with an AbortSignal that
 * WebMCP_Shutdown aborts.
 */
export function WebMCP_Init(
  api: WebMCP_Api | null | undefined,
  doc: WebMCP_Document | null | undefined = globalThis.document,
): { registered: number; supported: boolean } {
  WebMCP_Shutdown();
  webmcp_applied = true;
  const modelContext = doc?.modelContext;
  if (
    api === null || api === undefined ||
    modelContext === null || modelContext === undefined ||
    typeof modelContext.registerTool !== "function"
  ) {
    return { registered: 0, supported: false };
  }

  const controller = new AbortController();
  const tools = WebMCP_BuildTools(api);
  const names: string[] = [];
  for (const tool of tools) {
    try {
      // The draft's registerTool returns a promise: a host that refuses the
      // tool rejects it, so catch that rather than leave it unhandled
      const pending = modelContext.registerTool(tool, {
        signal: controller.signal,
      });
      if (
        pending !== null && typeof pending === "object" &&
        typeof pending.then === "function"
      ) {
        pending.then(undefined, WebMCP_IgnoreRejection);
      }
      names.push(tool.name);
    } catch {
      // Skip tools rejected by the host (e.g. already registered)
    }
  }
  webmcp_controller = controller;
  webmcp_context = modelContext;
  webmcp_names = names;
  return { registered: names.length, supported: true };
}

/**
 * Removes the tools WebMCP_Init registered: aborts their signal (the WebMCP
 * draft's way) and, where the host also has the older unregisterTool(name),
 * calls that too. Returns how many tools it removed.
 */
export function WebMCP_Shutdown(): number {
  webmcp_applied = false;
  if (webmcp_controller === null) return 0;
  const removed = webmcp_names.length;
  webmcp_controller.abort();
  const context = webmcp_context!; // set with webmcp_controller
  if (typeof context.unregisterTool === "function") {
    for (const name of webmcp_names) {
      try {
        context.unregisterTool(name);
      } catch {
        // already removed by the abort
      }
    }
  }
  webmcp_controller = null;
  webmcp_context = null;
  webmcp_names = [];
  return removed;
}

/** Whether WebMCP_Init's tools are registered now */
export function WebMCP_Registered(): boolean {
  return webmcp_controller !== null;
}

/**
 * Applies the `webmcp` cvar: registers the tools when enabled turns true and
 * removes them when it turns false. Called every frame; returns null (and
 * allocates nothing) when enabled hasn't changed since the last call,
 * otherwise { enabled, registered, supported } for a console message
 * (registered is the count removed when enabled is false).
 */
export function WebMCP_Sync(
  api: WebMCP_Api | null | undefined,
  enabled: boolean,
  doc: WebMCP_Document | null | undefined = globalThis.document,
): { enabled: boolean; registered: number; supported: boolean } | null {
  if (enabled === webmcp_applied) return null;
  if (enabled === true) {
    const result = WebMCP_Init(api, doc);
    return {
      enabled: true,
      registered: result.registered,
      supported: result.supported,
    };
  }
  return { enabled: false, registered: WebMCP_Shutdown(), supported: true };
}
