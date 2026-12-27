// Test helper: a connection to apps/headless/agent_mcp.ts over in-memory stdio
// streams, speaking raw JSON-RPC lines, so the tests see the SDK's real
// framing and replies. Sessions are child processes (the test needs
// --allow-run=deno), or with local_open the engine of the test's own process,
// for a test that reads engine state.

import { PassThrough } from "node:stream";
import {
  agent_mcp_serve,
  type AgentMcpServeOptions,
  type AgentMcpSession,
} from "../../apps/headless/agent_mcp.ts";
import type { AgentMcpContent } from "../../apps/headless/mcp/content.ts";
import {
  session_child_open,
  session_child_run,
  type SessionEngine,
} from "../../apps/headless/mcp/session_child.ts";

export const MODERN_VERSION = "2026-07-28";

// The _meta envelope a 2026-07-28 request carries
export const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "icaro-test", version: "1" },
};

/**
 * A JSON-RPC message from the server: a response, or a notification. R is the
 * parts of the result that the caller reads.
 */
export interface RpcMessage<R = unknown> {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: R;
  error?: { code: number; message: string; data?: unknown };
}

/** A tools/call result. S is the parts of its structured output that are read */
export interface ToolResult<S = unknown> {
  /** an image has data (base64) and mimeType in place of text */
  content: {
    type: string;
    text: string;
    data?: string;
    mimeType?: string;
  }[];
  isError?: boolean;
  structuredContent?: S & { schema?: string };
}

export type ToolArguments = Record<string, unknown>;

// The process's one engine, for local_open: the host runs once a process
let local_engine_p: Promise<SessionEngine> | null = null;
let local_content: string | null = null;
let local_queue: Promise<unknown> = Promise.resolve();

/**
 * An agent_mcp_serve opener that runs every session on this process's engine,
 * one call at a time, as the server ran before it had a child per session.
 * Its sessions share one game, and the first open's content.
 */
export function local_open(content: AgentMcpContent): Promise<AgentMcpSession> {
  const key = JSON.stringify(content);
  if (local_content !== null && local_content !== key) {
    throw new Error("local_open: the engine has other content");
  }
  local_content = key;
  const engine = local_engine_p ??= session_child_open({ content });
  return Promise.resolve({
    ended: null,
    request(op, args) {
      const run = local_queue.then(async () =>
        session_child_run(await engine, op, args)
      );
      local_queue = run.catch(() => {});
      return run;
    },
    close: () => Promise.resolve(),
    kill: () => {},
    cancel: () => {},
  });
}

/** The process's engine, as local_open starts it (on the repository's data) */
export function local_engine(): Promise<SessionEngine> {
  local_content ??= JSON.stringify({ base: null, argv: [], gamedirs: [] });
  local_engine_p ??= session_child_open({ content: JSON.parse(local_content) });
  return local_engine_p;
}

// options: agent_mcp_serve's (open)
export function mcp_connect(options: AgentMcpServeOptions = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const handle = agent_mcp_serve(input, output, options);
  const waiting = new Map<RpcMessage["id"], (msg: RpcMessage) => void>();
  const unmatched: RpcMessage[] = [];
  let buf = "";
  let next_id = 1;
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const msg: RpcMessage = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      const resolve = waiting.get(msg.id);
      if (resolve !== undefined) {
        waiting.delete(msg.id);
        resolve(msg);
      } else {
        unmatched.push(msg);
      }
    }
  });

  return {
    unmatched,
    sessions: handle.sessions,
    write(text: string) {
      input.write(text);
    },
    notify(method: string, params?: unknown) {
      input.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
    // Resolves with the whole response (result or error)
    request<R = unknown>(
      method: string,
      params?: unknown,
      id: number | string = next_id++,
    ): Promise<RpcMessage<R>> {
      return new Promise((resolve) => {
        waiting.set(id, (msg) => resolve(msg as RpcMessage<R>));
        input.write(
          JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
        );
      });
    },
    // Ends the connection and its sessions
    close() {
      input.end();
      return handle.close();
    },
  };
}

// A connection opened with the initialize handshake, and tool call helpers
export async function mcp_client(options: AgentMcpServeOptions = {}) {
  const c = mcp_connect(options);
  const init = await c.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "icaro-test", version: "1" },
  });
  if (init.result === undefined) {
    throw new Error("initialize: " + JSON.stringify(init));
  }
  c.notify("notifications/initialized");

  // The tools/call result
  async function raw<S = unknown>(
    name: string,
    args: ToolArguments = {},
  ): Promise<ToolResult<S>> {
    const r = await c.request<ToolResult<S>>("tools/call", {
      name,
      arguments: args,
    });
    if (r.result === undefined) {
      throw new Error(name + ": " + JSON.stringify(r));
    }
    const { result } = r;
    // Every answer has structured output of a named version, as its tool says
    if (
      result.isError !== true &&
      !/^icaro\.\w+\/1$/.test(result.structuredContent?.schema ?? "")
    ) {
      throw new Error(name + " has no structured output: " + JSON.stringify(r));
    }
    return result;
  }

  // The result's text; a tool error throws
  async function call(
    name: string,
    args: ToolArguments = {},
  ): Promise<string> {
    const r = await raw(name, args);
    if (r.isError === true) {
      throw new Error(name + " failed: " + r.content[0].text);
    }
    return r.content[0].text;
  }

  // Opens a session and resolves with its id
  async function open(args: ToolArguments = {}): Promise<string> {
    const text = await call("open", args);
    const m = /^session (s[0-9]+): /.exec(text);
    if (m === null) throw new Error("open: " + text);
    return m[1];
  }

  return { ...c, init: init.result, raw, call, open };
}

/**
 * A client with one session open (options.content: open's arguments), whose
 * raw and call name it unless the arguments name a session
 */
export async function mcp_session(
  options: AgentMcpServeOptions & { content?: ToolArguments } = {},
) {
  const { content = {}, ...serve } = options;
  const c = await mcp_client(serve);
  const session = await c.open(content);
  const named = (name: string, args: ToolArguments): ToolArguments =>
    name === "open" ? args : { session, ...args };
  return {
    ...c,
    session,
    raw: <S = unknown>(name: string, args: ToolArguments = {}) =>
      c.raw<S>(name, named(name, args)),
    call: (name: string, args: ToolArguments = {}) =>
      c.call(name, named(name, args)),
  };
}
