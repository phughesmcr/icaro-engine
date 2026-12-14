// src/host/server_worker_link.ts: whether a page load runs its server in a
// Worker, and when that Worker counts as hung (against a fake one).
// apps/web/tests/server_worker_test.js runs a real one.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import {
  host_serverworker,
  serverWorkerWanted,
} from "../../src/host/server_worker_link.ts";
import {
  headlessFrame,
  headlessInit,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { localServer, localServerLink } from "../../src/host/local_server.ts";
import { TD_WithBasePak } from "../support/test_data.ts";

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
    assertEqual(serverWorkerWanted(none).use, false, "off");
    assertEqual(serverWorkerWanted({ ...none, url: true }).use, true, "?=1");
  });
  withFlag("1", () => {
    assertEqual(serverWorkerWanted(none).use, true, "on");
    assertEqual(serverWorkerWanted({ ...none, url: false }).use, false, "?=0");
    assertEqual(serverWorkerWanted(none).why, null, "nothing to say");
  });
});

Deno.test("the agent API keeps the server on the page, saying why", () => {
  withFlag("1", () => {
    const agent = serverWorkerWanted({ url: null, agent: true });
    assertEqual(agent.use, false, "agent");
    assertEqual(agent.why !== null, true, "agent says why");
  });
  withFlag("0", () => {
    const off = serverWorkerWanted({ url: null, agent: true });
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
    headlessFrame(0.1);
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
      headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
    );
    const worker = FakeWorker.last;
    try {
      assertEqual(await runFrames(worker, 8), 8, "answering");

      // a map load there may take far longer
      worker.answer = false;
      worker.port.postMessage({ t: "loading", name: "e1m1" });
      assertEqual(await runFrames(worker, 20), 20, "loading");
      // the map's name is the page's before its serverinfo is
      assertEqual(localServer().name, "e1m1", "the loading map's name");
      worker.port.postMessage({ t: "tock" });
      await nextTask();

      // a viewthing answer reaches the command that asked
      let thing = null;
      worker.port.onmessage = ({ data }) => {
        if (data.t !== "viewthing") return;
        worker.port.postMessage({
          t: "viewthing",
          id: data.id,
          thing: { modelindex: 3, frame: data.value },
        });
      };
      localServerLink().viewthing(false, 2, [], (answer) => thing = answer);
      await nextTask();
      await nextTask();
      assertEqual(thing?.frame, 2, "the viewthing's answer");

      const ran = await runFrames(worker, 30);
      assert(worker.terminated, "still waiting after " + ran + " s");
      assert(ran >= 5 && ran < 7, "ended after " + ran + " s");
    } finally {
      headlessServerWorker().stop();
    }
  } finally {
    globalThis.Worker = saved;
  }
});
