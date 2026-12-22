// apps/headless/mcp/long_calls.ts, through the stdio server
// (tests/support/agent_mcp_client.ts), with a session child per session (so
// --allow-run=deno): a call that runs out of its time budget answers where it
// stopped and how to go on, and going on ends where one unbroken call does; a
// call is a Task only when its request declares Tasks (2026-07-28); a task
// settles with the call's result, and tasks/cancel stops it; progress is
// events, polled and pushed over stdio; a benchmark session's events show what
// its observations show and no more.

import { assert } from "../../../../tests/support/assert.ts";
import {
  mcp_client,
  mcp_connect,
  MODERN_META,
} from "../../../../tests/support/agent_mcp_client.ts";
import { GD_MAPS } from "../../../../src/platform/deno/game_data.ts";
import { OBSERVATION_SCHEMA } from "../../mcp/results.ts";
import { paused_answer, PROGRESS_EVENT } from "../../mcp/long_calls.ts";
import { session_resume_args } from "../../mcp/session_child.ts";

// Real children and a MessageChannel the engine keeps: no sanitizers
const ENGINE_TEST = { sanitizeResources: false, sanitizeOps: false };

const TASKS = "io.modelcontextprotocol/tasks";
const TASKS_META = {
  ...MODERN_META,
  "io.modelcontextprotocol/clientCapabilities": { extensions: { [TASKS]: {} } },
};

const tic_of = (text) => Number(/\ntic=([0-9]+)/.exec(text)[1]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A 2026-07-28 connection: each call carries its own _meta
function modern(options = {}) {
  const c = mcp_connect(options);
  const call = (name, args, meta = MODERN_META, id) =>
    c.request("tools/call", { name, arguments: args, _meta: meta }, id);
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
    assert(started.result.isError !== true, JSON.stringify(started));
    return tic_of(started.result.content[0].text);
  };
  const get = (taskId) => c.request("tasks/get", { taskId, _meta: TASKS_META });
  // Waits for a task to leave "working"
  const settled = async (taskId, ms = 20000) => {
    for (const end = performance.now() + ms; performance.now() < end;) {
      const { result } = await get(taskId);
      if (result.status !== "working") return result;
      await sleep(50);
    }
    throw new Error("task " + taskId + " is still working");
  };
  return { c, call, begin, get, settled };
}

// A call, and the calls its pauses ask for, to the end: how many pauses, and
// the last result
async function to_the_end(call, args) {
  let pauses = 0;
  let a = args;
  for (;;) {
    const { result } = await call("step", a);
    assert(result.isError !== true, JSON.stringify(result));
    const { paused } = result.structuredContent;
    if (paused === undefined) return { pauses, result };
    assert(++pauses < 100, "it never ends");
    assert(paused.resume.tool === "step", JSON.stringify(paused));
    a = paused.resume.arguments;
  }
}

Deno.test("long_calls: a paused call's first line and field say how to go on", () => {
  const paused = {
    done: 120,
    resume: { buttons: "forward", tics: 4200 },
  };
  const { line, data } = paused_answer("step", "s2", paused, 55000);
  assert(
    line === "step paused after 120 tics: it ran 55 s, the limit of a call. " +
        'To go on, call step with {"session":"s2","buttons":"forward","tics":4200}',
    line,
  );
  assert(
    JSON.stringify(data) === JSON.stringify({
      paused: {
        tics: 120,
        limit: 55,
        resume: {
          tool: "step",
          arguments: { session: "s2", buttons: "forward", tics: 4200 },
        },
      },
    }),
    JSON.stringify(data),
  );
});

Deno.test("long_calls: the call that goes on has the tics left, and none of what was done", () => {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // a step's turn and impulse are done; its buttons go on
  const step = session_resume_args("step", {
    tics: 300,
    buttons: "forward",
    yaw: 30,
    pitch: 5,
    face: 90,
    impulse: 2,
    hold: true,
    ents: 0,
  }, 100);
  assert(
    same(step, { buttons: "forward", hold: true, ents: 0, tics: 200 }),
    JSON.stringify(step),
  );
  // what the step was stopped before it did goes on
  const left = session_resume_args(
    "step",
    { tics: 10, yaw: 30, face: 90, impulse: 2 },
    0,
    { look: true, impulse: 2 },
  );
  assert(
    same(left, { tics: 10, yaw: 30, face: 90, impulse: 2 }),
    JSON.stringify(left),
  );
  assert(
    session_resume_args("goto", { id: 4, yaw: 3 }, 1, {
      look: true,
      impulse: 1,
    })
      .yaw === undefined,
    "only a step's look and impulse go on",
  );
  assert(
    session_resume_args("step", {}, 0).tics === 1,
    "a step's default is 1",
  );
  const goto = session_resume_args("goto", {
    id: 12,
    max_tics: 2160,
    stop_on_damage: false,
    truth: true,
  }, 100);
  assert(
    same(goto, {
      id: 12,
      stop_on_damage: false,
      truth: true,
      max_tics: 2060,
    }),
    JSON.stringify(goto),
  );
  assert(
    session_resume_args("goto", { pos: [1, 2, 3] }, 0).max_tics === 72 * 30,
    "goto's default",
  );
  assert(
    session_resume_args("attack", { id: 7 }, 100).max_tics === 72 * 10 - 100,
    "attack's default",
  );
  assert(
    session_resume_args("use", { id: 3, max_tics: 50 }, 50).max_tics === 1,
    "at least one tic is left",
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
      const first = (await cut.call("step", args)).result;
      const text = first.content[0].text;
      const p = first.structuredContent.paused;
      assert(
        text.startsWith("step paused after " + p.tics + " tics: it ran 0.3 s"),
        text,
      );
      assert(p.tics > 0 && p.tics < 2000, JSON.stringify(p));
      assert(tic_of(text) === start + p.tics, "the game stopped at " + text);
      assert(
        JSON.stringify(p.resume.arguments) === JSON.stringify({
          session: "s1",
          buttons: "forward,attack",
          ents: 0,
          tics: 2000 - p.tics,
        }),
        "the turn is done, so it isn't asked again: " +
          JSON.stringify(p.resume),
      );
      // and the observation follows it
      assert(/\nlq_e1m1 t=/.test(text) && /hash=[0-9a-f]{8}/.test(text), text);

      // Going on, as many times as it takes: the same game as one call
      let rest = p.resume.arguments;
      let pauses = 1;
      let last;
      for (;;) {
        last = (await cut.call("step", rest)).result;
        if (last.structuredContent.paused === undefined) break;
        pauses++;
        rest = last.structuredContent.paused.resume.arguments;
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
  name: "long_calls: a goto that runs out of time says how to go on",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern({ call_budget: 100 });
    try {
      await m.begin();
      const r = (await m.call("goto", { session: "s1", pos: [0, 0, 0] }))
        .result;
      assert(r.isError !== true, JSON.stringify(r));
      const p = r.structuredContent.paused;
      assert(p !== undefined, "no pause: " + r.content[0].text);
      assert(
        r.content[0].text.startsWith("goto paused after " + p.tics + " tics"),
        r.content[0].text,
      );
      assert(
        JSON.stringify(p.resume.arguments.pos) === "[0,0,0]" &&
          p.resume.arguments.max_tics === 72 * 30 - p.tics &&
          p.resume.arguments.session === "s1",
        JSON.stringify(p),
      );
      assert(r.structuredContent.outcome === undefined, "no outcome yet");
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
      const d = await m.c.request("server/discover", { _meta: MODERN_META });
      const ext = d.result.capabilities.extensions;
      assert(
        ext !== undefined && TASKS in ext &&
          "io.modelcontextprotocol/events" in ext,
        "discover: " + JSON.stringify(d.result.capabilities),
      );
      assert(
        legacy.init.capabilities.extensions?.[
          "io.modelcontextprotocol/events"
        ] === undefined,
        "initialize: " + JSON.stringify(legacy.init.capabilities),
      );

      const tic0 = await m.begin();
      // without the declaration: the call itself
      const plain = (await m.call("step", { session: "s1", tics: 5 })).result;
      assert(plain.resultType !== "task", JSON.stringify(plain));
      assert(tic_of(plain.content[0].text) === tic0 + 5, "a plain step");

      // with it: a task, at once
      const made = (await m.call(
        "step",
        { session: "s1", tics: 30 },
        TASKS_META,
      )).result;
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
      assert(result.isError !== true, JSON.stringify(result));
      assert(tic_of(result.content[0].text) === tic0 + 35, "the task's step");
      const o = OBSERVATION_SCHEMA.parse(result.structuredContent);
      assert(o.tic === tic0 + 35, "structured output");

      // not a long call: the call itself, with or without
      for (const meta of [MODERN_META, TASKS_META]) {
        const seen = (await m.call("observe", { session: "s1", ents: 0 }, meta))
          .result;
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
      const old = await legacy.raw("step", { session: s, tics: 3 });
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
      const made = (await m.call(
        "step",
        { session: "s1", tics: 4000, buttons: "forward" },
        TASKS_META,
      )).result;
      const done = await m.settled(made.taskId);
      assert(done.status === "completed", JSON.stringify(done));
      const { paused } = done.result.structuredContent;
      assert(
        paused !== undefined && paused.limit === 0.3 &&
          paused.resume.arguments.tics === 4000 - paused.tics,
        JSON.stringify(done.result.structuredContent.paused),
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
      const made = (await m.call(
        "step",
        { session: "s1", tics: 4320 },
        TASKS_META,
      )).result;
      assert(made.resultType === "task", JSON.stringify(made));
      await sleep(300);
      const t0 = performance.now();
      const cancelled = await m.c.request("tasks/cancel", {
        taskId: made.taskId,
        _meta: TASKS_META,
      });
      assert(cancelled.error === undefined, JSON.stringify(cancelled));
      const task = (await m.get(made.taskId)).result;
      assert(task.status === "cancelled", JSON.stringify(task));
      // the call stops between tics, and a call after it runs
      const seen = (await m.call("observe", { session: "s1", ents: 0 })).result;
      const ms = performance.now() - t0;
      assert(ms < 1500, "the step ran on for " + Math.round(ms) + " ms");
      const tic1 = tic_of(seen.content[0].text);
      assert(tic1 > tic0 && tic1 < tic0 + 4320, tic0 + " -> " + tic1);
      const next = (await m.call("step", { session: "s1", tics: 1 })).result;
      assert(tic_of(next.content[0].text) === tic1 + 1, "the session runs on");
      // the task stays cancelled, whatever the call ended as
      assert((await m.get(made.taskId)).result.status === "cancelled");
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
      const seen = (await m.call("observe", { session: "s1", ents: 0 })).result;
      const tic1 = tic_of(seen.content[0].text);
      assert(tic1 > tic0 && tic1 < tic0 + 4320, tic0 + " -> " + tic1);
      assert(m.c.unmatched.every((n) => n.method !== undefined), "a reply");
    } finally {
      await m.c.close();
    }
  },
});

// Event data of a poll result, in order
const polled = (r) => r.result.events.map((e) => e.data);

Deno.test({
  name:
    "long_calls: progress is events, which a client polls from a cursor, for a session or for all",
  ...ENGINE_TEST,
  fn: async () => {
    const m = modern();
    const legacy = await mcp_client();
    try {
      // Events are 2026-07-28's, with poll and push and no webhook
      const list = await m.c.request("events/list", { _meta: MODERN_META });
      assert(list.result.events.length === 1, JSON.stringify(list));
      const [type] = list.result.events;
      assert(type.name === PROGRESS_EVENT, type.name);
      assert(
        JSON.stringify(type.delivery) === '["poll","push"]',
        "delivery: " + type.delivery,
      );
      const none = await legacy.request("events/list", {});
      assert(none.error !== undefined, "a legacy client has no events");

      const poll = (arguments_, cursor) =>
        m.c.request("events/poll", {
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
      assert(all0.result.events.length === 0, JSON.stringify(all0));

      // a call of a few seconds: a "running" event about each second
      await m.call("step", { session: "s1", tics: 3000, ents: 0 });
      const all = await poll({}, all0.result.cursor);
      const s1 = await poll({ session: "s1" }, s1_0.result.cursor);
      const s9 = await poll({ session: "s9" }, s9_0.result.cursor);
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
        assert(e.tic > tic && e.tic < 3000 + 100, "tic " + e.tic);
        tic = e.tic;
        // the status of an observation, nothing else
        OBSERVATION_SCHEMA.shape.status.unwrap().parse(e.status);
      }
      const end = events.at(-1);
      assert(
        end.phase === "ended" && end.ended === "done" &&
          end.status === undefined,
        JSON.stringify(end),
      );
      assert(end.tic >= tic, "the end's tic " + end.tic);

      // a pause is an end of its own, with the tic it stopped at
      const q = modern({ call_budget: 200 });
      try {
        await q.begin();
        const p0 = await q.c.request("events/poll", {
          name: PROGRESS_EVENT,
          arguments: {},
          _meta: MODERN_META,
        });
        await q.call("step", { session: "s1", tics: 3000, ents: 0 });
        const p1 = await q.c.request("events/poll", {
          name: PROGRESS_EVENT,
          arguments: {},
          cursor: p0.result.cursor,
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
      const made = (await m.call(
        "step",
        { session: "s1", tics: 3000, ents: 0 },
        TASKS_META,
      )).result;
      assert(made.resultType === "task", JSON.stringify(made));
      const done = await m.settled(made.taskId);
      assert(done.status === "completed", JSON.stringify(done));
      await sleep(100);

      const note = (method) =>
        m.c.unmatched.filter((n) =>
          n.method === "notifications/events/" + method
        );
      assert(note("active").length === 1, "active: " + note("active").length);
      const pushed = note("event").map((n) => n.params);
      assert(pushed.length >= 2, "pushed " + pushed.length);
      for (const e of pushed) {
        assert(e.name === PROGRESS_EVENT && e.data.session === "s1", e.name);
        assert(e._meta["io.modelcontextprotocol/subscriptionId"] === 77, "id");
      }
      assert(pushed.at(-1).data.phase === "ended", "the last is the end");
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
function stand_in(lines, delay = 0) {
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

Deno.test("long_calls: a task whose call ends after tasks/cancel stays cancelled, and the server goes on", async () => {
  const errors = [];
  const c = mcp_connect({
    open: () => Promise.resolve(stand_in([], 400)), // ignores the cancel
  });
  const origin = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    const call = (name, args, meta = MODERN_META) =>
      c.request("tools/call", { name, arguments: args, _meta: meta });
    const get = (taskId) =>
      c.request("tasks/get", { taskId, _meta: TASKS_META });
    await call("open", {});
    const made = (await call("step", { session: "s1", tics: 2 }, TASKS_META))
      .result;
    assert(made.resultType === "task", JSON.stringify(made));
    const cancelled = await c.request("tasks/cancel", {
      taskId: made.taskId,
      _meta: TASKS_META,
    });
    assert(cancelled.error === undefined, JSON.stringify(cancelled));
    await sleep(900); // the call ends, as a completed one
    const task = (await get(made.taskId)).result;
    assert(task.status === "cancelled", JSON.stringify(task));
    assert(task.result === undefined, "a cancelled task has no result");
    // the server answers, and nothing was reported as an error
    const after = await call("step", { session: "s1", tics: 1 });
    assert(after.result.isError !== true, JSON.stringify(after));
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
  const errors = [];
  const c = mcp_connect({
    profile: "benchmark",
    open: () => Promise.resolve(stand_in(lines)),
  });
  const origin = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    const call = (name, args) =>
      c.request("tools/call", { name, arguments: args, _meta: MODERN_META });
    await call("open", {});
    const p0 = await c.request("events/poll", {
      name: PROGRESS_EVENT,
      _meta: MODERN_META,
    });
    const r = await call("step", { session: "s1", tics: 2 });
    assert(r.result.isError !== true, JSON.stringify(r));
    const p1 = await c.request("events/poll", {
      name: PROGRESS_EVENT,
      cursor: p0.result.cursor,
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
      const p0 = await m.c.request("events/poll", {
        name: PROGRESS_EVENT,
        _meta: MODERN_META,
      });
      await m.call("step", { session: "s1", tics: 2500, buttons: "forward" });
      const p1 = await m.c.request("events/poll", {
        name: PROGRESS_EVENT,
        cursor: p0.result.cursor,
        _meta: MODERN_META,
      });
      const events = polled(p1);
      const running = events.filter((e) => e.phase === "running");
      assert(running.length >= 1, JSON.stringify(events));
      const seen = (await m.call("observe", { session: "s1" })).result
        .structuredContent;
      for (const e of events) {
        const keys = Object.keys(e).sort().join();
        assert(
          keys === "call,phase,session,status,tic" ||
            keys === "call,ended,phase,session,tic",
          "an event's fields: " + keys,
        );
      }
      for (const e of running) {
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
