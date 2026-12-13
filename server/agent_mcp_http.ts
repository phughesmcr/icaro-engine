// Origin: Icaro
//
// MCP over HTTP for the play server (agent_mcp.ts, `--http`): the MCP
// specification's Streamable HTTP transport, 2025 revisions. Web-only
// addition: no C counterpart.
//
// It listens on the network, so (docs/architecture-plan.md, Phase 9, decision
// 3):
// - it binds 127.0.0.1 only, and there is no option to bind elsewhere;
// - a request with an Origin header that isn't this server's own is refused;
// - every request needs the bearer token kept in the data folder;
// - requests are rate limited;
// - it holds one session (Mcp-Session-Id). A second initialize is refused
//   until the client sends DELETE, or has been idle for HTTP_IDLE_MS (a
//   client that died without DELETE must not lock the server).
//
// 2026-07-28 has no sessions, so "one session" can't hold for it: its
// requests get 400 here (stdio serves it), from which the specification has a
// client that speaks both fall back to initialize. Replies are JSON, never a stream: the server sends
// nothing unasked, so GET is 405.
//
// This module doesn't import agent_mcp.ts, which loads it: the caller passes
// the server factory.

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { createHash, timingSafeEqual } from "node:crypto";

/** The only address the server listens on. */
export const HTTP_HOSTNAME = "127.0.0.1";
export const HTTP_DEFAULT_PORT = 8790;
export const HTTP_PATH = "/mcp";
/** The token's file name, at the root of the data folder. */
export const HTTP_TOKEN_FILE = "agent-mcp-token";
/** Requests allowed at once, and per second after that. */
export const HTTP_BURST = 60;
export const HTTP_PER_SECOND = 30;
/** An idle session this old gives way to a new initialize. */
export const HTTP_IDLE_MS = 10 * 60 * 1000;
const HTTP_MAX_BODY = 1024 * 1024;
const TOKEN_MIN_LENGTH = 32;

/**
 * Takes `--http` and `--port <n>` out of the command line. port is null
 * without --http (stdio); rest is for agent_mcp_parse_args.
 */
export function agent_mcp_http_args(
  args: string[],
): { port: number | null; rest: string[] } {
  let http = false;
  let port: number | null = null;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--http") {
      http = true;
    } else if (args[i] === "--port") {
      const text = args[++i] ?? "";
      port = Number(text);
      if (/^\d+$/.test(text) === false || port < 1 || port > 65535) {
        throw new Error("--port takes 1 to 65535, not " + JSON.stringify(text));
      }
    } else {
      rest.push(args[i]);
    }
  }
  if (http === false) {
    if (port !== null) throw new Error("--port needs --http");
    return { port: null, rest };
  }
  return { port: port ?? HTTP_DEFAULT_PORT, rest };
}

/**
 * The bearer token in dir (the data folder), made on first use, readable by
 * its owner only. Delete the file to change it.
 */
export async function agent_mcp_http_token(
  dir: string,
): Promise<{ token: string; path: string }> {
  const path = dir.replace(/\/?$/, "/") + HTTP_TOKEN_FILE;
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
      .join("");
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeTextFile(path, token + "\n", {
      createNew: true,
      mode: 0o600,
    });
    return { token, path };
  } catch (err) {
    if (err instanceof Deno.errors.AlreadyExists === false) throw err;
  }
  const token = (await Deno.readTextFile(path)).trim();
  if (token.length < TOKEN_MIN_LENGTH) {
    throw new Error(path + " holds no token: delete it to make a new one");
  }
  return { token, path };
}

// Compared as digests, so the time taken tells nothing, the length included
function same_secret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function refuse(
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status, headers },
  );
}

// The body as text, or null when it is longer than HTTP_MAX_BODY
async function read_body(request: Request): Promise<string | null> {
  if (request.body === null) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > HTTP_MAX_BODY) return null; // leaving the loop cancels the rest
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

type Session = {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  busy: number; // requests in flight
  used: number; // when the last one started or ended
};

export type AgentMcpHttpOptions = {
  token: string;
  port: number;
  server: () => McpServer;
  /** Milliseconds; for tests. */
  now?: () => number;
};

/** The request handler, apart from the listener, so tests need no socket. */
export function agent_mcp_http_handler(
  options: AgentMcpHttpOptions,
): (request: Request) => Promise<Response> {
  const now = options.now ?? (() => performance.now());
  const origins = [
    "http://" + HTTP_HOSTNAME + ":" + options.port,
    "http://localhost:" + options.port,
  ];
  let session: Session | null = null;
  let allowance = HTTP_BURST;
  let refilled = now();

  const take_token = (): boolean => {
    const t = now();
    allowance = Math.min(
      HTTP_BURST,
      allowance + (t - refilled) * HTTP_PER_SECOND / 1000,
    );
    refilled = t;
    if (allowance < 1) return false;
    allowance--;
    return true;
  };

  const open = async (): Promise<Session> => {
    const server = options.server();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: true,
    });
    const opened = { server, transport, busy: 0, used: now() };
    // Taken before the first await: a concurrent initialize must see it
    session = opened;
    server.server.onclose = () => {
      if (session === opened) session = null;
    };
    await server.connect(transport);
    return opened;
  };

  return async (request) => {
    const origin = request.headers.get("origin");
    if (origin !== null && origins.includes(origin) === false) {
      return refuse(403, "Forbidden: foreign Origin");
    }
    if (new URL(request.url).pathname !== HTTP_PATH) {
      return refuse(404, "Not found: the endpoint is " + HTTP_PATH);
    }
    const auth = request.headers.get("authorization") ?? "";
    if (
      auth.startsWith("Bearer ") === false ||
      same_secret(auth.slice(7), options.token) === false
    ) {
      return refuse(401, "Unauthorized: bearer token missing or wrong", {
        "WWW-Authenticate": "Bearer",
      });
    }
    if (take_token() === false) {
      return refuse(429, "Too many requests", { "Retry-After": "1" });
    }
    if (request.method !== "POST" && request.method !== "DELETE") {
      return refuse(405, "Method not allowed", { Allow: "POST, DELETE" });
    }

    let body: unknown = undefined;
    if (request.method === "POST") {
      const text = await read_body(request);
      if (text === null) return refuse(413, "Request body too large");
      try {
        body = JSON.parse(text);
      } catch {
        return refuse(400, "Parse error: the body is not JSON");
      }
    }

    const id = request.headers.get("mcp-session-id");
    let target: Session;
    if (id !== null) {
      // 404 tells the client to initialize again
      if (session === null || session.transport.sessionId !== id) {
        return refuse(404, "Session not found");
      }
      target = session;
    } else {
      const method = (body as { method?: unknown } | null | undefined)?.method;
      if (method !== "initialize") {
        return refuse(400, "Bad request: no session; send initialize first");
      }
      if (session !== null) {
        if (session.busy > 0 || now() - session.used < HTTP_IDLE_MS) {
          return refuse(409, "Conflict: another session is open");
        }
        // open() replaces it below, before anything is awaited
        session.server.close().catch(() => {});
      }
      target = await open();
    }

    target.busy++;
    target.used = now();
    try {
      return await target.transport.handleRequest(request, {
        parsedBody: body,
      });
    } finally {
      target.busy--;
      target.used = now();
      // An initialize the transport refused leaves no session behind
      if (target.transport.sessionId === undefined && session === target) {
        session = null;
        await target.server.close();
      }
    }
  };
}

/** Listens on 127.0.0.1. serve is Deno.serve; for tests. */
export function agent_mcp_http_listen(
  options: AgentMcpHttpOptions,
  serve: (
    options: { hostname: string; port: number; onListen: () => void },
    handler: (request: Request) => Promise<Response>,
  ) => unknown = Deno.serve,
): void {
  serve(
    { hostname: HTTP_HOSTNAME, port: options.port, onListen: () => {} },
    agent_mcp_http_handler(options),
  );
}
