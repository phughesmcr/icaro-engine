// Test helper: a connection to apps/headless/agent_mcp.ts over in-memory stdio
// streams, speaking raw JSON-RPC lines, so the tests see the SDK's real
// framing and replies. Sessions are child processes (the test needs
// --allow-run=deno), or with local_open the engine of the test's own process,
// for a test that reads engine state.
// @ts-nocheck: converted from JavaScript, not typed yet

import { PassThrough } from "node:stream";
import { agent_mcp_serve } from "../../apps/headless/agent_mcp.ts";
import {
  session_child_open,
  session_child_run,
} from "../../apps/headless/mcp/session_child.ts";

export const MODERN_VERSION = "2026-07-28";

// The _meta envelope a 2026-07-28 request carries
export const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "icaro-test", version: "1" },
};

// The process's one engine, for local_open: the host runs once a process
let local_engine_p = null;
let local_content = null;
let local_queue = Promise.resolve();

/**
 * An agent_mcp_serve opener that runs every session on this process's engine,
 * one call at a time, as the server ran before it had a child per session.
 * Its sessions share one game, and the first open's content.
 */
export function local_open(content) {
  const key = JSON.stringify(content);
  if (local_content !== null && local_content !== key) {
    throw new Error("local_open: the engine has other content");
  }
  local_content = key;
  local_engine_p ??= session_child_open({ content });
  return Promise.resolve({
    ended: null,
    request(op, args) {
      const run = local_queue.then(async () =>
        session_child_run(await local_engine_p, op, args)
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
export function local_engine() {
  local_content ??= JSON.stringify({ base: null, argv: [], gamedirs: [] });
  local_engine_p ??= session_child_open({ content: JSON.parse(local_content) });
  return local_engine_p;
}

// options: agent_mcp_serve's (open)
export function mcp_connect(options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const handle = agent_mcp_serve(input, output, options);
  const waiting = new Map();
  const unmatched = [];
  let buf = "";
  let next_id = 1;
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl));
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
    write(text) {
      input.write(text);
    },
    notify(method, params) {
      input.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
    // Resolves with the whole response (result or error)
    request(method, params, id = next_id++) {
      return new Promise((resolve) => {
        waiting.set(id, resolve);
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
export async function mcp_client(options = {}) {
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

  // The tools/call result: { content, isError? }
  async function raw(name, args = {}) {
    const r = await c.request("tools/call", { name, arguments: args });
    if (r.result === undefined) {
      throw new Error(name + ": " + JSON.stringify(r));
    }
    // Every answer has structured output of a named version, as its tool says
    if (
      r.result.isError !== true &&
      !/^icaro\.\w+\/1$/.test(r.result.structuredContent?.schema)
    ) {
      throw new Error(name + " has no structured output: " + JSON.stringify(r));
    }
    return r.result;
  }

  // The result's text; a tool error throws
  async function call(name, args = {}) {
    const r = await raw(name, args);
    if (r.isError === true) {
      throw new Error(name + " failed: " + r.content[0].text);
    }
    return r.content[0].text;
  }

  // Opens a session and resolves with its id
  async function open(args = {}) {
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
export async function mcp_session(options = {}) {
  const { content = {}, ...serve } = options;
  const c = await mcp_client(serve);
  const session = await c.open(content);
  const named = (name, args) => name === "open" ? args : { session, ...args };
  return {
    ...c,
    session,
    raw: (name, args = {}) => c.raw(name, named(name, args)),
    call: (name, args = {}) => c.call(name, named(name, args)),
  };
}
