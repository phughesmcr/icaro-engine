// src/app/server_worker_link.ts: whether a page load runs its server in a
// Worker, and when that Worker counts as hung (against a fake one).
// tests/app/server_worker_test.js runs a real one.

import { assert, assertEqual } from "../support/assert.js";
import {
  host_serverworker,
  ServerWorker_Wanted,
} from "../../src/app/server_worker_link.ts";
import {
  headless_frame,
  headless_init,
  headless_server_worker,
} from "../../src/app/headless_host.ts";
import { contentGame } from "../../src/app/client_games.ts";
import { TD_WithBasePak } from "../support/test_data.js";

function withFlag(value, fn) {
  const saved = [host_serverworker.string, host_serverworker.value];
  host_serverworker.string = value;
  host_serverworker.value = Number(value);
  try {
    fn();
  } finally {
    host_serverworker.string = saved[0];
    host_serverworker.value = saved[1];
  }
}

Deno.test("host_serverworker decides, and ?serverworker= overrides it", () => {
  const none = { url: null, agent: false };
  withFlag("0", () => {
    assertEqual(ServerWorker_Wanted(none).use, false, "off");
    assertEqual(ServerWorker_Wanted({ ...none, url: true }).use, true, "?=1");
  });
  withFlag("1", () => {
    assertEqual(ServerWorker_Wanted(none).use, true, "on");
    assertEqual(ServerWorker_Wanted({ ...none, url: false }).use, false, "?=0");
    assertEqual(ServerWorker_Wanted(none).why, null, "nothing to say");
  });
});

Deno.test("the agent API keeps the server on the page, saying why", () => {
  withFlag("1", () => {
    const agent = ServerWorker_Wanted({ url: null, agent: true });
    assertEqual(agent.use, false, "agent");
    assertEqual(agent.why !== null, true, "agent says why");
  });
  withFlag("0", () => {
    const off = ServerWorker_Wanted({ url: null, agent: true });
    assertEqual(off.why, null, "not asked for, nothing to say");
  });
});

/** A Worker that is ready at once and answers only what the test says. */
class FakeWorker {
  static last = null;
  terminated = false;
  answer = true;
  postMessage(init) {
    FakeWorker.last = this;
    this.port = init.port;
    this.port.onmessage = ({ data }) => {
      if (this.answer && data.t === "tick") {
        this.port.postMessage({ t: "tock" });
      }
    };
    this.port.postMessage({ t: "ready" });
  }
  terminate() {
    this.terminated = true;
    this.port.close();
  }
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs frames of 1/10 s each, up to seconds, or until the Worker is ended. */
async function runFrames(worker, seconds) {
  let frames = 0;
  while (frames < seconds * 10 && worker.terminated === false) {
    headless_frame(0.1);
    await nextTask();
    frames++;
  }
  return frames / 10;
}

Deno.test("a Worker that stops answering is ended as one that crashed", async () => {
  const saved = globalThis.Worker;
  globalThis.Worker = FakeWorker;
  try {
    await TD_WithBasePak((pak) =>
      headless_init(contentGame, { pak, server_worker: true })
    );
    const worker = FakeWorker.last;
    try {
      assertEqual(await runFrames(worker, 8), 8, "answering");

      // a map load there may take far longer
      worker.answer = false;
      worker.port.postMessage({ t: "loading" });
      assertEqual(await runFrames(worker, 20), 20, "loading");
      worker.port.postMessage({ t: "tock" });
      await nextTask();

      const ran = await runFrames(worker, 30);
      assert(worker.terminated, "still waiting after " + ran + " s");
      assert(ran >= 5 && ran < 7, "ended after " + ran + " s");
    } finally {
      headless_server_worker().stop();
    }
  } finally {
    globalThis.Worker = saved;
  }
});
