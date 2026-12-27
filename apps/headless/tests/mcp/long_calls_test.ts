// apps/headless/mcp/long_calls.ts, through the stdio server
// (tests/support/agent_mcp_client.ts), with a session child per session (so
// --allow-run=deno): a call that runs out of its time budget answers where it
// stopped and how to go on, and going on ends where one unbroken call does; a
// call is a Task only when its request declares Tasks (2026-07-28); a task
// settles with the call's result, and tasks/cancel stops it; progress is
// events, polled and pushed over stdio; a benchmark session's events show what
// its observations show and no more.

import * as z from "zod";
import { assert, assertExists } from "../../../../tests/support/assert.ts";
import {
  mcp_client,
  mcp_connect,
  MODERN_META,
  type RpcMessage,
  type ToolArguments,
  type ToolResult,
} from "../../../../tests/support/agent_mcp_client.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";
import type { AgentMcpServeOptions, AgentMcpSession } from "../../agent_mcp.ts";
import type { ExecResult } from "../../mcp/exec.ts";
import { OBSERVATION_SCHEMA } from "../../mcp/results.ts";
import {
  paused_answer,
  type Progress,
  PROGRESS_EVENT,
  PROGRESS_SCHEMA,
} from "../../mcp/long_calls.ts";

// Real children and a MessageChannel the engine keeps: no sanitizers
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

const TASKS = "io.modelcontextprotocol/tasks";
const TASKS_META = {
  ...MODERN_META,
  "io.modelcontextprotocol/clientCapabilities": { extensions: { [TASKS]: {} } },
};

/** A pause, with the arguments its resume call has */
type Paused = {
  tics: number;
  limit: number;
  resume: { tool: string; arguments: { session: string; resume: string } };
};

/** An observation's fields, as a step, goto or observe answers them */
type Observed =
  & Partial<Omit<z.infer<typeof OBSERVATION_SCHEMA>, "paused">>
  & { paused?: Paused };

/** A call's own result: resultType is there to show that it isn't a task */
interface CallResult<S = Observed> extends ToolResult<S> {
  resultType?: string;
}

/** What a call that became a task answers at once */
interface TaskMade {
  resultType: string;
  taskId: string;
  status: string;
}

/** A tasks/get result; result is the call's, once it has completed */
interface TaskState<S = Observed> {
  status: string;
  statusMessage?: string;
  result?: CallResult<S>;
}

interface EventTypes {
  events: { name: string; delivery: string[] }[];
}

interface Polled {
  events: { data: Progress }[];
  cursor: string;
}

interface Discovered {
  capabilities: { extensions?: Record<string, unknown> };
}

// The parts read of an initialize result
const INIT_SCHEMA = z.object({
  capabilities: z.looseObject({
    extensions: z.record(z.string(), z.unknown()).optional(),
  }),
});

// The parts read of a notifications/events/event's params
const PUSHED_SCHEMA = z.object({
  name: z.string(),
  data: PROGRESS_SCHEMA,
  _meta: z.record(z.string(), z.unknown()),
});

// A response's result, which an error reply hasn't
function result_of<R>(msg: RpcMessage<R>): R {
  assertExists(msg.result, "no result: " + JSON.stringify(msg));
  return msg.result;
}

// A result's structured output
function output_of<S>(result: ToolResult<S> | undefined) {
  const output = result?.structuredContent;
  assertExists(output, "no structured output: " + JSON.stringify(result));
  return output;
}

function tic_of(text: string): number {
  const m = /\ntic=([0-9]+)/.exec(text);
  assertExists(m, "no tic: " + text);
  return Number(m[1]);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// A 2026-07-28 connection: each call carries its own _meta
function modern(options: AgentMcpServeOptions = {}) {
  const c = mcp_connect(options);
  const call = <R = CallResult>(
    name: string,
    args: ToolArguments,
    meta: typeof MODERN_META = MODERN_META,
    id?: number,
  ) => c.request<R>("tools/call", { name, arguments: args, _meta: meta }, id);
  // A seeded game in session s1
  const begin = async () => {
    const opened = await call("open", {});
    assert(opened.result?.content[0].text.startsWith("session s1"), "open");
    const started = await call("start", {
      session: "s1",
      map: GD_MAPS.level,
      skill: 1,
      seed: 7,
    });
    const result = result_of(started);
    assert(result.isError !== true, JSON.stringify(started));
    return tic_of(result.content[0].text);
  };
  const get = <S = Observed>(taskId: string) =>
    c.request<TaskState<S>>("tasks/get", { taskId, _meta: TASKS_META });
  // Waits for a task to leave "working"
  const settled = async <S = Observed>(taskId: string, ms = 90000) => {
    for (const end = performance.now() + ms; performance.now() < end;) {
      const result = result_of(await get<S>(taskId));
      if (result.status !== "working") return result;
      await sleep(50);
    }
    throw new Error("task " + taskId + " is still working");
  };
  return { c, call, begin, get, settled };
}

// A call, and the calls its pauses ask for, to the end: how many pauses, and
// the last result
async function to_the_end(
  call: ReturnType<typeof modern>["call"],
  args: ToolArguments,
) {
  let pauses = 0;
  let a = args;
  for (;;) {
    const result = result_of(await call("step", a));
    assert(result.isError !== true, JSON.stringify(result));
    const { paused } = output_of(result);
    if (paused === undefined) return { pauses, result };
    assert(++pauses < 100, "it never ends");
    assert(paused.resume.tool === "step", JSON.stringify(paused));
    a = paused.resume.arguments;
  }
}

Deno.test("long_calls: a paused call's first line and field say how to go on", () => {
  const paused = { done: 120, resume: "1a2b3c4d" };
  const { line, data } = paused_answer("step", "s2", paused, 55000);
  assert(
    line === "step paused after 120 tics: it ran 55 s, the limit of a call. " +
        'It waits where it stopped: to go on, call step with {"session":"s2","resume":"1a2b3c4d"} ' +
        "(any other call to the session drops it)",
    line,
  );
  assert(
    JSON.stringify(data) === JSON.stringify({
      paused: {
        tics: 120,
        limit: 55,
        resume: {
          tool: "step",
          arguments: { session: "s2", resume: "1a2b3c4d" },
        },
      },
    }),
    JSON.stringify(data),
  );
});

Deno.test({
  name:
    "long_calls: a plain call is bounded, and going on from its resume handle ends where an unbroken call does",
  ...ENGINE_TEST,
  fn: async () => {
    const args = {
      session: "s1",
      tics: 2000,
      buttons: "forward,attack",
      yaw: 30,
      ents: 0,
    };
    const whole = modern({ call_budget: 60000 });
    const cut = modern({ call_budget: 300 });
    try {
      await whole.begin();
      const start = await cut.begin();
      const one = await to_the_end(whole.call, args);
      assert(one.pauses === 0, "a call inside its budget paused");

      // The first pause: the text, the field, the game where it stopped
      const first = result_of(await cut.call("step", args));
      const text = first.content[0].text;
      const p = output_of(first).paused;
      assertExists(p, "no pause: " + text);
      assert(
        text.startsWith("step paused after " + p.tics + " tics: it ran 0.3 s"),
        text,
      );
      assert(p.tics > 0 && p.tics < 2000, JSON.stringify(p));
      assert(tic_of(text) === start + p.tics, "the game stopped at " + text);
      assert(
        p.resume.tool === "step" && p.resume.arguments.session === "s1" &&
          p.resume.arguments.resume.length === 36 &&
          Object.keys(p.resume.arguments).length === 2,
        "the handle alone: " + JSON.stringify(p.resume),
      );
      // and the observation follows it
      assert(/\nlq_e1m1 t=/.test(text) && /hash=[0-9a-f]{8}/.test(text), text);

      // Going on, as many times as it takes: the same game as one call
      let rest = p.resume.arguments;
      let pauses = 1;
      let last: CallResult;
      for (;;) {
        last = result_of(await cut.call("step", rest));
        const { paused } = output_of(last);
        if (paused === undefined) break;
        pauses++;
        rest = paused.resume.arguments;
      }
      assert(pauses > 1, "only " + pauses + " pause");
      const a = one.result.content[0].text.split("\n").slice(-2);
      const b = last.content[0].text.split("\n").slice(-2);
      assert(
        JSON.stringify(a) === JSON.stringify(b),
        "paused " + pauses + " times and went on:\n" + b.join("\n") +
          "\nagainst one call:\n" + a.join("\n"),
      );
    } finally {
      await Promise.all([whole.c.close(), cut.c.close()]);
    }
  },
});

Deno.test({
  name:
    "long_calls: a call after a pause drops the parked one and says so; a resume takes the handle alone",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern({ call_budget: 100 });
    try {
      await m.begin();
      const r = result_of(await m.call("step", { session: "s1", tics: 4000 }));
      const p = output_of(r).paused;
      assertExists(p, "no pause");
      // the handle with more is refused, and so is an attack with nothing
      const more = result_of(
        await m.call("step", {
          session: "s1",
          resume: p.resume.arguments.resume,
          tics: 5,
        }),
      );
      assert(
        more.isError === true &&
          /resume takes the handle and nothing else/.test(more.content[0].text),
        JSON.stringify(more),
      );
      const bare = result_of(await m.call("attack", { session: "s1" }));
      assert(
        bare.isError === true && /attack takes id/.test(bare.content[0].text),
        JSON.stringify(bare),
      );
      // an observation runs first: the parked step is dropped, and it says so
      const seen = result_of(
        await m.call("observe", { session: "s1", ents: 0 }),
      );
      assert(seen.isError !== true, JSON.stringify(seen));
      assert(
        output_of(seen).dropped === "step" &&
          seen.content[0].text.startsWith("the paused step was dropped"),
        seen.content[0].text,
      );
      // a handle is for one pause
      const stale = result_of(
        await m.call("step", {
          session: "s1",
          resume: p.resume.arguments.resume,
        }),
      );
      assert(
        stale.isError === true &&
          /nothing is paused under that handle/.test(stale.content[0].text),
        JSON.stringify(stale),
      );
    } finally {
      await m.c.close();
    }
  },
});

Deno.test({
  name: "long_calls: a goto that runs out of time says how to go on",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern({ call_budget: 100 });
    try {
      await m.begin();
      const r = result_of(
        await m.call("goto", { session: "s1", pos: [0, 0, 0] }),
      );
      assert(r.isError !== true, JSON.stringify(r));
      const p = output_of(r).paused;
      assertExists(p, "no pause: " + r.content[0].text);
      assert(
        r.content[0].text.startsWith("goto paused after " + p.tics + " tics"),
        r.content[0].text,
      );
      assert(
        p.resume.tool === "goto" && p.resume.arguments.session === "s1" &&
          typeof p.resume.arguments.resume === "string",
        JSON.stringify(p),
      );
      assert(output_of(r).outcome === undefined, "no outcome yet");
    } finally {
      await m.c.close();
    }
  },
});

Deno.test({
  name:
    "long_calls: a call is a Task only when its request declares Tasks, and a task settles with the call's result",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    const legacy = await mcp_client();
    try {
      // what each era is told
      const d = await m.c.request<Discovered>("server/discover", {
        _meta: MODERN_META,
      });
      const { capabilities } = result_of(d);
      const ext = capabilities.extensions;
      assert(
        ext !== undefined && TASKS in ext &&
          "io.modelcontextprotocol/events" in ext,
        "discover: " + JSON.stringify(capabilities),
      );
      const init = INIT_SCHEMA.parse(legacy.init);
      assert(
        init.capabilities.extensions?.[
          "io.modelcontextprotocol/events"
        ] === undefined,
        "initialize: " + JSON.stringify(init.capabilities),
      );

      const tic0 = await m.begin();
      // without the declaration: the call itself
      const plain = result_of(await m.call("step", { session: "s1", tics: 5 }));
      assert(plain.resultType !== "task", JSON.stringify(plain));
      assert(tic_of(plain.content[0].text) === tic0 + 5, "a plain step");

      // with it: a task, at once
      const made = result_of(
        await m.call<TaskMade>(
          "step",
          { session: "s1", tics: 30 },
          TASKS_META,
        ),
      );
      assert(made.resultType === "task", JSON.stringify(made));
      assert(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
          .test(made.taskId),
        "a random id: " + made.taskId,
      );
      assert(made.status === "working", made.status);
      const done = await m.settled(made.taskId);
      assert(done.status === "completed", JSON.stringify(done));
      const result = done.result;
      assertExists(result, JSON.stringify(done));
      assert(result.isError !== true, JSON.stringify(result));
      assert(tic_of(result.content[0].text) === tic0 + 35, "the task's step");
      const o = OBSERVATION_SCHEMA.parse(result.structuredContent);
      assert(o.tic === tic0 + 35, "structured output");

      // not a long call: the call itself, with or without
      for (const meta of [MODERN_META, TASKS_META]) {
        const seen = result_of(
          await m.call("observe", { session: "s1", ents: 0 }, meta),
        );
        assert(seen.resultType !== "task", "observe: " + JSON.stringify(seen));
        assert(tic_of(seen.content[0].text) === tic0 + 35, "observe");
      }

      // a request that doesn't declare Tasks can't ask about them, and an
      // id nobody made isn't found
      const bare = await m.c.request("tasks/get", {
        taskId: made.taskId,
        _meta: MODERN_META,
      });
      assert(bare.error !== undefined, "tasks/get: " + JSON.stringify(bare));
      const none = await m.get("not-a-task");
      assert(none.error?.message === "Task not found", JSON.stringify(none));

      // a legacy client's long call is a plain one
      const s = await legacy.open();
      await legacy.call("start", { session: s, map: GD_MAPS.level, skill: 1 });
      const old: CallResult = await legacy.raw<Observed>("step", {
        session: s,
        tics: 3,
      });
      assert(old.resultType !== "task" && old.content[0].text.includes("tic="));
    } finally {
      await Promise.all([m.c.close(), legacy.close()]);
    }
  },
});

Deno.test({
  name:
    "long_calls: a task that runs out of its own budget completes with a resume handle",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern({ task_budget: 300, call_budget: 60000 });
    try {
      await m.begin();
      const made = result_of(
        await m.call<TaskMade>(
          "step",
          { session: "s1", tics: 4000, buttons: "forward" },
          TASKS_META,
        ),
      );
      const done = await m.settled(made.taskId);
      assert(done.status === "completed", JSON.stringify(done));
      const { paused } = output_of(done.result);
      assert(
        paused !== undefined && paused.limit === 0.3 &&
          paused.resume.arguments.resume.length === 36,
        JSON.stringify(paused),
      );
    } finally {
      await m.c.close();
    }
  },
});

Deno.test({
  name:
    "long_calls: tasks/cancel stops a running task at its next tic, and the session runs on",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    try {
      const tic0 = await m.begin();
      const made = result_of(
        await m.call<TaskMade>(
          "step",
          { session: "s1", tics: 4320 },
          TASKS_META,
        ),
      );
      assert(made.resultType === "task", JSON.stringify(made));
      await sleep(300);
      const t0 = performance.now();
      const cancelled = await m.c.request("tasks/cancel", {
        taskId: made.taskId,
        _meta: TASKS_META,
      });
      assert(cancelled.error === undefined, JSON.stringify(cancelled));
      const task = result_of(await m.get(made.taskId));
      assert(task.status === "cancelled", JSON.stringify(task));
      // the call stops between tics, and a call after it runs
      const seen = result_of(
        await m.call("observe", { session: "s1", ents: 0 }),
      );
      const ms = performance.now() - t0;
      assert(ms < 1500, "the step ran on for " + Math.round(ms) + " ms");
      const tic1 = tic_of(seen.content[0].text);
      assert(tic1 > tic0 && tic1 < tic0 + 4320, tic0 + " -> " + tic1);
      const next = result_of(await m.call("step", { session: "s1", tics: 1 }));
      assert(tic_of(next.content[0].text) === tic1 + 1, "the session runs on");
      // the task stays cancelled, whatever the call ended as
      assert(result_of(await m.get(made.taskId)).status === "cancelled");
    } finally {
      await m.c.close();
    }
  },
});

Deno.test({
  name:
    "long_calls: a plain call is still cancelled by notifications/cancelled, with its budget running",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern({ call_budget: 60000 });
    try {
      const tic0 = await m.begin();
      m.call("step", { session: "s1", tics: 4320 }, MODERN_META, 9001); // no reply
      await sleep(300);
      m.c.notify("notifications/cancelled", { requestId: 9001, reason: "t" });
      const seen = result_of(
        await m.call("observe", { session: "s1", ents: 0 }),
      );
      const tic1 = tic_of(seen.content[0].text);
      assert(tic1 > tic0 && tic1 < tic0 + 4320, tic0 + " -> " + tic1);
      assert(m.c.unmatched.every((n) => n.method !== undefined), "a reply");
    } finally {
      await m.c.close();
    }
  },
});

// Event data of a poll result, in order
const polled = (r: RpcMessage<Polled>) =>
  result_of(r).events.map((e) => e.data);

Deno.test({
  name:
    "long_calls: progress is events, which a client polls from a cursor, for a session or for all",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    const legacy = await mcp_client();
    try {
      // Events are 2026-07-28's, with poll and push and no webhook
      const list = await m.c.request<EventTypes>("events/list", {
        _meta: MODERN_META,
      });
      const types = result_of(list).events;
      assert(types.length === 1, JSON.stringify(list));
      const [type] = types;
      assert(type.name === PROGRESS_EVENT, type.name);
      assert(
        JSON.stringify(type.delivery) === '["poll","push"]',
        "delivery: " + type.delivery,
      );
      const none = await legacy.request("events/list", {});
      assert(none.error !== undefined, "a legacy client has no events");

      const poll = (arguments_: { session?: string }, cursor?: string) =>
        m.c.request<Polled>("events/poll", {
          name: PROGRESS_EVENT,
          arguments: arguments_,
          ...(cursor !== undefined ? { cursor } : {}),
          _meta: MODERN_META,
        });
      await m.begin();
      // the first poll starts a subscription at now
      const all0 = await poll({});
      const s1_0 = await poll({ session: "s1" });
      const s9_0 = await poll({ session: "s9" });
      assert(result_of(all0).events.length === 0, JSON.stringify(all0));

      // a call of a few seconds: a "running" event about each second
      await m.call("step", { session: "s1", tics: 3000, ents: 0 });
      const all = await poll({}, result_of(all0).cursor);
      const s1 = await poll({ session: "s1" }, result_of(s1_0).cursor);
      const s9 = await poll({ session: "s9" }, result_of(s9_0).cursor);
      assert(
        polled(s9).length === 0,
        "another session's: " + polled(s9).length,
      );
      assert(
        JSON.stringify(polled(all)) === JSON.stringify(polled(s1)),
        "one session in all",
      );
      const events = polled(s1);
      const running = events.filter((e) => e.phase === "running");
      assert(running.length >= 1, "no progress in " + JSON.stringify(events));
      let tic = 0;
      for (const e of running) {
        assert(e.session === "s1" && e.call === "step", JSON.stringify(e));
        assertExists(e.tic, "tic " + e.tic);
        assert(e.tic > tic && e.tic < 3000 + 100, "tic " + e.tic);
        tic = e.tic;
        // the status of an observation, nothing else
        OBSERVATION_SCHEMA.shape.status.unwrap().parse(e.status);
      }
      const end = events.at(-1);
      assertExists(end, "no events");
      assert(
        end.phase === "ended" && end.ended === "done" &&
          end.status === undefined,
        JSON.stringify(end),
      );
      assertExists(end.tic, "the end's tic " + end.tic);
      assert(end.tic >= tic, "the end's tic " + end.tic);

      // a pause is an end of its own, with the tic it stopped at
      const q = modern({ call_budget: 200 });
      try {
        await q.begin();
        const p0 = await q.c.request<Polled>("events/poll", {
          name: PROGRESS_EVENT,
          arguments: {},
          _meta: MODERN_META,
        });
        await q.call("step", { session: "s1", tics: 3000, ents: 0 });
        const p1 = await q.c.request<Polled>("events/poll", {
          name: PROGRESS_EVENT,
          arguments: {},
          cursor: result_of(p0).cursor,
          _meta: MODERN_META,
        });
        const last = polled(p1).at(-1);
        assert(last?.ended === "paused", JSON.stringify(polled(p1)));
      } finally {
        await q.c.close();
      }
    } finally {
      await Promise.all([m.c.close(), legacy.close()]);
    }
  },
});

Deno.test({
  name:
    "long_calls: events/stream pushes a task's progress over stdio until the stream is cancelled",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    try {
      await m.begin();
      const stream = m.c.request("events/stream", {
        name: PROGRESS_EVENT,
        arguments: { session: "s1" },
        _meta: MODERN_META,
      }, 77);
      stream.catch(() => {});
      const made = result_of(
        await m.call<TaskMade>(
          "step",
          { session: "s1", tics: 3000, ents: 0 },
          TASKS_META,
        ),
      );
      assert(made.resultType === "task", JSON.stringify(made));
      const done = await m.settled(made.taskId);
      assert(done.status === "completed", JSON.stringify(done));
      await sleep(100);

      const note = (method: string) =>
        m.c.unmatched.filter((n) =>
          n.method === "notifications/events/" + method
        );
      assert(note("active").length === 1, "active: " + note("active").length);
      const pushed = note("event").map((n) => PUSHED_SCHEMA.parse(n.params));
      assert(pushed.length >= 2, "pushed " + pushed.length);
      for (const e of pushed) {
        assert(e.name === PROGRESS_EVENT && e.data.session === "s1", e.name);
        assert(e._meta["io.modelcontextprotocol/subscriptionId"] === 77, "id");
      }
      assert(pushed.at(-1)?.data.phase === "ended", "the last is the end");
      assert(
        pushed.some((e) => e.data.phase === "running"),
        "progress while it ran",
      );
      m.c.notify("notifications/cancelled", { requestId: 77, reason: "t" });
    } finally {
      await m.c.close();
    }
  },
});

// A session that isn't a process: its request answers, and sends the progress
// lines it is given first
function stand_in(lines: unknown[], delay = 0): AgentMcpSession {
  return {
    ended: null,
    onprogress: null,
    async request(op, _args, _call) {
      if (op === "step") { for (const line of lines) this.onprogress?.(line); }
      if (delay > 0) await sleep(delay);
      return await Promise.resolve({
        text: op,
        data: { next: 0 },
        tic: 9,
        hash: "",
      });
    },
    close: () => Promise.resolve(),
    kill: () => {},
    cancel: () => {},
  };
}

const STATUS = {
  map: "e1m1",
  time: 1,
  intermission: false,
  dead: false,
  hp: 100,
  kills: 0,
  total_kills: 3,
  secrets: 0,
  total_secrets: 1,
  pos: [1, 2, 3],
  yaw: 0,
  pitch: 0,
  ground: true,
  water: false,
  noclip: false,
};

// exec runs in the server, not in the child: its time is its own max_ms, and
// it is never parked. Its calls make progress events, and it can be a task.
// few tics, whatever the machine: the first call reports at once, so no run
// has to last a second to show progress
const EXEC_LOOP = `
  let o;
  for (let i = 0; i < 3; i++) o = await step({ buttons: "forward", tics: 30 });
  return o.status.hp;`;
// runs until cancelled, however fast the machine is
const EXEC_FOREVER = `
  for (;;) await step({ buttons: "forward", tics: 20 });`;

Deno.test({
  name:
    "long_calls: exec is a task only when its request declares Tasks, and reports progress as events and as the task's status",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    try {
      await m.begin();
      const p0 = await m.c.request<Polled>("events/poll", {
        name: PROGRESS_EVENT,
        _meta: MODERN_META,
      });
      const args = { session: "s1", code: EXEC_LOOP, max_tics: 7200 };

      // without the declaration it is a call, whose events still come
      const plain = result_of(
        await m.call<CallResult<ExecResult>>("exec", args),
      );
      assert(plain.isError !== true, JSON.stringify(plain));
      assert(plain.resultType !== "task", "a task without the declaration");
      assert(
        output_of(plain).ended === "returned",
        plain.content[0].text,
      );
      const p1 = await m.c.request<Polled>("events/poll", {
        name: PROGRESS_EVENT,
        cursor: result_of(p0).cursor,
        _meta: MODERN_META,
      });
      const plain_events = polled(p1).filter((e) => e.call === "exec");
      assert(
        plain_events.some((e) => e.phase === "running" && e.status !== null) &&
          plain_events.at(-1)?.phase === "ended" &&
          plain_events.at(-1)?.ended === "done",
        JSON.stringify(plain_events),
      );
      for (const e of plain_events.filter((e) => e.phase === "running")) {
        assert(
          e.session === "s1" && typeof e.tic === "number",
          JSON.stringify(e),
        );
      }

      // with it: a task, settled with the call's result, its status following
      const made = result_of(await m.call<TaskMade>("exec", args, TASKS_META));
      assert(made.resultType === "task", JSON.stringify(made));
      let message = "";
      for (let i = 0; i < 200 && !/^exec: tic \d+ hp=/.test(message); i++) {
        const t = result_of(await m.get(made.taskId));
        message = t.statusMessage ?? "";
        if (t.status !== "working") break;
        await sleep(50);
      }
      assert(/^exec: tic \d+ hp=/.test(message), "status message: " + message);
      const done = await m.settled<ExecResult>(made.taskId);
      assert(done.status === "completed", JSON.stringify(done));
      assert(
        output_of(done.result).ended === "returned",
        JSON.stringify(done.result?.content),
      );
      const p2 = await m.c.request<Polled>("events/poll", {
        name: PROGRESS_EVENT,
        cursor: result_of(p1).cursor,
        _meta: MODERN_META,
      });
      const task_events = polled(p2).filter((e) => e.call === "exec");
      assert(
        task_events.some((e) => e.phase === "running") &&
          task_events.at(-1)?.ended === "done",
        JSON.stringify(task_events),
      );
    } finally {
      await m.c.close();
    }
  },
});

Deno.test({
  name:
    "long_calls: tasks/cancel stops an exec task between its calls, and the session runs on",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    try {
      const tic0 = await m.begin();
      const made = result_of(
        await m.call<TaskMade>("exec", {
          session: "s1",
          code: EXEC_FOREVER,
          max_tics: 43200,
          max_ms: 55000,
        }, TASKS_META),
      );
      assert(made.resultType === "task", JSON.stringify(made));
      await sleep(400);
      const cancelled = await m.c.request("tasks/cancel", {
        taskId: made.taskId,
        _meta: TASKS_META,
      });
      assert(cancelled.error === undefined, JSON.stringify(cancelled));
      assert(result_of(await m.get(made.taskId)).status === "cancelled");
      // the next call waits for the run to let go, then runs
      const seen = result_of(
        await m.call("observe", { session: "s1", ents: 0 }),
      );
      const tic1 = tic_of(seen.content[0].text);
      assert(tic1 > tic0 && tic1 < tic0 + 43200, tic0 + " -> " + tic1);
      const next = result_of(await m.call("step", { session: "s1", tics: 1 }));
      assert(tic_of(next.content[0].text) === tic1 + 1, "the session runs on");
    } finally {
      await m.c.close();
    }
  },
});

Deno.test("long_calls: a task whose call ends after tasks/cancel stays cancelled, and the server goes on", async () => {
  const errors: string[] = [];
  const c = mcp_connect({
    open: () => Promise.resolve(stand_in([], 400)), // ignores the cancel
  });
  const origin = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    const call = <R = CallResult>(
      name: string,
      args: ToolArguments,
      meta: typeof MODERN_META = MODERN_META,
    ) => c.request<R>("tools/call", { name, arguments: args, _meta: meta });
    const get = (taskId: string) =>
      c.request<TaskState>("tasks/get", { taskId, _meta: TASKS_META });
    await call("open", {});
    const made = result_of(
      await call<TaskMade>("step", { session: "s1", tics: 2 }, TASKS_META),
    );
    assert(made.resultType === "task", JSON.stringify(made));
    const cancelled = await c.request("tasks/cancel", {
      taskId: made.taskId,
      _meta: TASKS_META,
    });
    assert(cancelled.error === undefined, JSON.stringify(cancelled));
    await sleep(900); // the call ends, as a completed one
    const task = result_of(await get(made.taskId));
    assert(task.status === "cancelled", JSON.stringify(task));
    assert(task.result === undefined, "a cancelled task has no result");
    // the server answers, and nothing was reported as an error
    const after = await call("step", { session: "s1", tics: 1 });
    assert(result_of(after).isError !== true, JSON.stringify(after));
    assert(errors.length === 0, "reported: " + errors.join("|"));
  } finally {
    console.error = origin;
    await c.close();
  }
});

Deno.test("long_calls: an event carries an observation's status and nothing the game didn't show", async () => {
  const lines = [
    { tic: 1, status: STATUS },
    // what an observation has no field for: a monster's hp, a door's state
    { tic: 2, status: { ...STATUS, enemy_hp: 30 } },
    { tic: 3, status: STATUS, entities: [{ id: 5, hp: 30 }] },
    { tic: 4, status: { ...STATUS, hp: "100" } },
    { tic: 5, status: null },
    "not a line",
  ];
  const errors: string[] = [];
  const c = mcp_connect({
    profile: "benchmark",
    open: () => Promise.resolve(stand_in(lines)),
  });
  const origin = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    const call = (name: string, args: ToolArguments) =>
      c.request<CallResult>("tools/call", {
        name,
        arguments: args,
        _meta: MODERN_META,
      });
    await call("open", {});
    const p0 = await c.request<Polled>("events/poll", {
      name: PROGRESS_EVENT,
      _meta: MODERN_META,
    });
    const r = await call("step", { session: "s1", tics: 2 });
    assert(result_of(r).isError !== true, JSON.stringify(r));
    const p1 = await c.request<Polled>("events/poll", {
      name: PROGRESS_EVENT,
      cursor: result_of(p0).cursor,
      _meta: MODERN_META,
    });
    const events = polled(p1);
    assert(
      JSON.stringify(events.map((e) => e.tic)) === "[1,5,9]" &&
        events.map((e) => e.phase).join() === "running,running,ended",
      "which got through: " + JSON.stringify(events),
    );
    assert(
      JSON.stringify(events[0].status) === JSON.stringify(STATUS) &&
        events[1].status === null,
      "the status as it came",
    );
    assert(
      errors.filter((m) => m.includes("dropped a progress line")).length === 4,
      "the others were dropped, and said so: " + errors.join("|"),
    );
  } finally {
    console.error = origin;
    await c.close();
  }
});

Deno.test({
  name:
    "long_calls: a benchmark session's events have the status its observations have, and no more",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern({ profile: "benchmark" });
    try {
      await m.begin();
      const p0 = await m.c.request<Polled>("events/poll", {
        name: PROGRESS_EVENT,
        _meta: MODERN_META,
      });
      await m.call("step", { session: "s1", tics: 2500, buttons: "forward" });
      const p1 = await m.c.request<Polled>("events/poll", {
        name: PROGRESS_EVENT,
        cursor: result_of(p0).cursor,
        _meta: MODERN_META,
      });
      const events = polled(p1);
      const running = events.filter((e) => e.phase === "running");
      assert(running.length >= 1, JSON.stringify(events));
      const seen = output_of(
        result_of(await m.call("observe", { session: "s1" })),
      );
      assertExists(seen.status, "no status");
      assertExists(seen.entities, "no entities");
      for (const e of events) {
        const keys = Object.keys(e).sort().join();
        assert(
          keys === "call,phase,session,status,tic" ||
            keys === "call,ended,phase,session,tic",
          "an event's fields: " + keys,
        );
      }
      for (const e of running) {
        assertExists(e.status, "no status: " + JSON.stringify(e));
        assert(
          Object.keys(e.status).sort().join() ===
            Object.keys(seen.status).sort().join(),
          "status fields: " + Object.keys(e.status),
        );
        // and nothing but what a benchmark observation reports of the world
        assert(e.status.total_kills === seen.status.total_kills, "kills");
      }
      assert(seen.entities.every((x) => x.hp === undefined), "no truth");
    } finally {
      await m.c.close();
    }
  },
});
