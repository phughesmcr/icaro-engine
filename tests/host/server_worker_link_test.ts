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
import { debugBoxesPack } from "../../src/host/debug_boxes.ts";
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
  withFlag("0", () => {
    assertEqual(serverWorkerWanted(null), false, "off");
    assertEqual(serverWorkerWanted(true), true, "?=1");
  });
  withFlag("1", () => {
    assertEqual(serverWorkerWanted(null), true, "on");
    assertEqual(serverWorkerWanted(false), false, "?=0");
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

      // a step waits for the tick the frames posted
      worker.answer = false;
      await runFrames(worker, 1);
      await nextTask();
      const answering = worker.port.onmessage;
      const sent: boolean[] = [];
      worker.port.onmessage = ({ data }) => {
        if (data.t === "tick") sent.push(data.step);
      };
      const stepped = headlessServerWorker().step(0.1);
      await nextTask();
      assertEqual(sent.length, 0, "a tick is still out");
      worker.port.postMessage({ t: "tock" });
      await nextTask();
      await nextTask();
      assertEqual(sent.join(), "true", "then the step's own");
      worker.port.postMessage({ t: "tock" });
      await stepped;
      worker.port.onmessage = answering;

      // a map load there may take far longer
      worker.answer = false;
      worker.port.postMessage({ t: "loading", name: "e1m1" });
      assertEqual(await runFrames(worker, 20), 20, "loading");
      // the map's name is the page's before its serverinfo is
      assertEqual(localServer().name, "e1m1", "the loading map's name");
      worker.port.postMessage({ t: "tock" });
      await nextTask();

      // r_showbboxes' buffers are copied out and sent back, and a map that is
      // loading takes its boxes with it
      const returned = [];
      const reply = worker.port.onmessage;
      worker.port.onmessage = ({ data }) => {
        if (data.t === "boxesback") returned.push(data.buffer);
      };
      const edict = {
        free: false,
        numLeafs: 0,
        leafnums: new Int32Array(0),
        v: {
          origin: new Float32Array(3),
          mins: new Float32Array(3),
          maxs: new Float32Array(3),
          view_ofs: new Float32Array(3),
          health: 0,
          modelindex: 0,
        },
      };
      const boxes = debugBoxesPack(
        {
          active: () => true,
          numEdicts: () => 2,
          edict: () => edict,
          player: () => null,
          model: () => null,
          fatPVS: () => new Uint8Array(0),
        },
        1,
        null,
      );
      worker.port.postMessage({ t: "boxes", buffer: boxes }, [boxes]);
      await nextTask();
      await nextTask();
      const view = headlessServerWorker().debugView;
      assertEqual(view.numEdicts(), 2, "the boxes");
      assertEqual(returned.length, 1, "the buffer back");
      worker.port.postMessage({ t: "loading", name: "e1m2" });
      await nextTask();
      assertEqual(view.numEdicts(), 0, "boxes of the map that is going");
      worker.port.postMessage({ t: "tock" });
      await nextTask();
      worker.port.onmessage = reply;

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
