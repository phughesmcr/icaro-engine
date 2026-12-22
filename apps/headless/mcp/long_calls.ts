// Origin: Icaro
//
// Long calls for agent-mcp (apps/headless/agent_mcp.ts): the tools that run
// many tics (step, goto, use, attack: session_child.ts LONG_OPS), kept short
// for every client, and run as Tasks for the clients that ask. Web-only: no C
// counterpart. docs/design/agent-mcp.md ("Long actions, Tasks and Events") has
// the plan this is part of.
//
// Bounded first. A call has a time budget of wall time (AGENT_MCP_CALL_BUDGET,
// under Codex's 60 s default timeout). The session's child parks the call at
// its next tic when the budget is spent, between two tics with its own state
// kept (agent/clock.ts agentPark), and answers the observation as it stands,
// with a handle (session_child.ts SessionResult paused): the answer's first
// line says it, and its `paused` field has the call that goes on, as {tool,
// arguments: {session, resume}}. That call lets the parked one run on with a new
// budget, so pause and resume are one run. Any other call to the session first
// drops it, as a cancel at its tic would, and its answer says so.
//
// Tasks. A call becomes a Task only when its request declares
// io.modelcontextprotocol/tasks (declaresTasksExtension), which only a
// 2026-07-28 request can. The handler answers at once with the task's handle;
// the call runs on in the session's queue, with a longer budget
// (AGENT_MCP_TASK_BUDGET), and settles the task with its result: tasks/get has
// it. tasks/cancel stops the call as notifications/cancelled stops a plain
// one. Over stdio a task has no principal, so its id (a random UUID) is its
// only guard, which is enough with one client to a process. The store is in
// memory: a task lives as long as the connection.
//
// Events. One type, icaro.progress (PROGRESS_SCHEMA), tells what a long call
// is doing: a "running" event about once a second, from the child, with the
// status an observation without truth shows (the child builds it, and
// LongCalls.watch lets nothing through that doesn't parse as an observation's
// status), and an "ended" one when the call is over. A benchmark session's
// events therefore show what its observations show. Clients poll (events/poll)
// or stream (events/stream) them, over stdio, on 2026-07-28. Webhooks need
// outbound https and a principal, so they are off: no sender is given.
// A call's progress also becomes its task's statusMessage. exec runs in the
// server, from its own max_ms (at most a call's budget), and is never parked:
// agent_mcp.ts exec_tool watches it, hands the child's progress lines of the
// long calls it makes on, adds a report after a call once a second, and lets it
// be a Task like the rest.

import type {
  CallToolResult,
  ServerContext,
} from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import {
  declaresTasksExtension,
  InMemoryTaskStore,
  TasksExtension,
  type TaskToolResult,
} from "@modelcontextprotocol/server/ext/tasks";
import * as z from "zod";
import { OBSERVATION_SCHEMA } from "./results.ts";
import { LONG_OPS, type SessionPaused } from "./session_child.ts";

/**
 * How long a plain call may run before it pauses, ms of wall time: under 60 s,
 * Codex's default tool timeout (Claude Desktop's is 240 s)
 */
export const AGENT_MCP_CALL_BUDGET = 55_000;

/**
 * How long a call that runs as a Task may run before it pauses: a task has no
 * client waiting on it, but a runaway walk on a slow machine still ends
 */
export const AGENT_MCP_TASK_BUDGET = 300_000;

// How long a settled task stays for tasks/get, and how often a client may ask
const TASK_TTL_MS = 3_600_000;
const TASK_POLL_MS = 1000;

/** The tools that run long in the child, and park there; exec isn't one */
export const LONG_TOOLS: ReadonlySet<string> = LONG_OPS;

/** The one event type */
export const PROGRESS_EVENT = "icaro.progress";

/**
 * What a child reports: the tic, and the status of an observation, which is
 * the only thing an event may carry from the game
 */
const CHILD_PROGRESS = z.strictObject({
  tic: z.number().int(),
  status: OBSERVATION_SCHEMA.shape.status,
});

/** An event's data */
export const PROGRESS_SCHEMA = z.strictObject({
  session: z.string(),
  call: z.string().describe("The tool that is running"),
  phase: z.enum(["running", "ended"]),
  tic: z.number().int().optional().describe("Tics since start"),
  status: OBSERVATION_SCHEMA.shape.status.optional().describe(
    "While running: the status of an observation, as the call's session shows it",
  ),
  ended: z.enum(["done", "paused", "cancelled", "failed"]).optional()
    .describe("At the end: how the call ended; paused has a resume handle"),
});

export type Progress = z.infer<typeof PROGRESS_SCHEMA>;

/** What a session offers for progress lines (mcp/sessions.ts DevSession) */
export type Watchable = { onprogress?: ((p: unknown) => void) | null };

/** LongCalls' options */
export type LongCallsOptions = {
  call_budget?: number; // ms (default AGENT_MCP_CALL_BUDGET)
  task_budget?: number; // ms (default AGENT_MCP_TASK_BUDGET)
  scrub?: (text: string) => string; // an error's text without local paths
  onerror?: (err: Error) => void; // default: console.error
};

/** The call that goes on from where a paused one stopped */
export type Resume = { tool: string; arguments: Record<string, unknown> };

/**
 * A paused call's answer: its first line, and the structured `paused` field,
 * which says how many tics it ran, its limit and how to go on
 */
export function paused_answer(
  tool: string,
  session: string,
  paused: SessionPaused,
  budget_ms: number,
): { line: string; data: Record<string, unknown> } {
  const resume: Resume = {
    tool,
    arguments: { session, resume: paused.resume },
  };
  const limit = Math.round(budget_ms / 100) / 10;
  return {
    line: tool + " paused after " + paused.done + " tics: it ran " + limit +
      " s, the limit of a call. It waits where it stopped: to go on, call " +
      tool + " with " + JSON.stringify(resume.arguments) +
      " (any other call to the session drops it)",
    data: { paused: { tics: paused.done, limit, resume } },
  };
}

/** The Tasks and Events extensions of one connection, and what feeds them */
export class LongCalls {
  readonly call_budget: number;
  readonly task_budget: number;
  readonly store = new InMemoryTaskStore();
  readonly tasks = new TasksExtension(this.store);
  readonly events: EventsExtension;
  #emit: (data: Progress) => Promise<void>;
  #scrub: (text: string) => string;
  #onerror: (err: Error) => void;

  constructor(options: LongCallsOptions = {}) {
    this.call_budget = options.call_budget ?? AGENT_MCP_CALL_BUDGET;
    this.task_budget = options.task_budget ?? AGENT_MCP_TASK_BUDGET;
    this.#scrub = options.scrub ?? ((text) => text);
    this.#onerror = options.onerror ??
      ((err) => console.error("agent_mcp: " + err.message));
    // no webhookSender: webhook delivery stays off
    this.events = new EventsExtension({ onerror: this.#onerror });
    const progress = this.events.registerEvent(PROGRESS_EVENT, {
      emitOnly: true,
      description:
        "What a long call (step, goto, use, attack) of a session is doing: about once a second the tic and the status an observation shows, then how it ended. Subscribe with {session} for one session's, or none for all.",
      inputSchema: z.strictObject({
        session: z.string().max(32).optional().describe(
          "Only this session's events (default: every session's)",
        ),
      }),
      payloadSchema: PROGRESS_SCHEMA,
      match: (_ctx, event, args) =>
        args.session === undefined || args.session === event.data.session,
    });
    this.#emit = (data) => progress.emit({ data });
  }

  /** The extensions the McpServer lists */
  get extensions(): [TasksExtension, EventsExtension] {
    return [this.tasks, this.events];
  }

  /** Whether the request declares io.modelcontextprotocol/tasks */
  wants_task(ctx: ServerContext): boolean {
    return declaresTasksExtension(ctx);
  }

  /** Publishes an event; a failure goes to onerror, never to the call */
  emit(data: Progress): void {
    this.#emit(data).catch((err) =>
      this.#onerror(err instanceof Error ? err : new Error(String(err)))
    );
  }

  /**
   * Hands the progress lines of the session's running call on as events, and
   * to status, until the returned function is called. A line that isn't an
   * observation's tic and status is dropped.
   */
  watch(
    s: Watchable,
    session: string,
    call: string,
    status?: (message: string) => void,
  ): () => void {
    s.onprogress = (raw) => this.report(session, call, raw, status);
    return () => {
      s.onprogress = null;
    };
  }

  /**
   * Publishes one progress report, {tic, status}, as an event and to status.
   * One that isn't an observation's tic and status is dropped.
   */
  report(
    session: string,
    call: string,
    raw: unknown,
    status?: (message: string) => void,
  ): void {
    const p = CHILD_PROGRESS.safeParse(raw);
    if (p.success === false) {
      this.#onerror(new Error("dropped a progress line that isn't a status"));
      return;
    }
    const { tic, status: st } = p.data;
    this.emit({ session, call, phase: "running", tic, status: st });
    if (status !== undefined) {
      status(
        call + ": tic " + tic +
          (st !== null ?
            " hp=" + st.hp + " pos=" + (st.pos?.join(",") ?? "?") :
            ""),
      );
    }
  }

  /** Publishes that a call is over: how, and the tic it left the game at */
  ended(
    session: string,
    call: string,
    ended: NonNullable<Progress["ended"]>,
    tic?: number,
  ): void {
    this.emit({
      session,
      call,
      phase: "ended",
      ended,
      ...(tic !== undefined ? { tic } : {}),
    });
  }

  /**
   * Runs a call as a Task: answers with the task's handle at once, and
   * settles the task with the call's result when it ends. run is given the
   * task's signal (tasks/cancel aborts it), the budget and a function for the
   * task's status message.
   */
  async task(
    ctx: ServerContext,
    run: (
      signal: AbortSignal,
      budget: number,
      status: (message: string) => void,
    ) => Promise<CallToolResult>,
  ): Promise<TaskToolResult> {
    const created = await this.tasks.create(ctx, {
      ttlMs: TASK_TTL_MS,
      pollIntervalMs: TASK_POLL_MS,
    });
    const handle = this.store.handle(created.taskId);
    const status = (message: string) => {
      handle.status(message).catch(() => {});
    };
    run(handle.signal, this.task_budget, status).then(
      (result) => handle.complete(result),
      (err) =>
        handle.fail({
          code: -32603,
          message: this.#scrub(
            err instanceof Error ? err.message : String(err),
          ),
        }),
    ).catch(this.#onerror);
    return created;
  }

  /** Ends the tasks and their timers, as the connection closes */
  close(): void {
    this.store.close();
  }
}
