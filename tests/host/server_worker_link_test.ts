// src/host/server_worker_link.ts: the cvar it keeps, and when its Worker counts
// as hung (against a fake one).
// apps/web/tests/server_worker_test.js runs a real one.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import {
  cvarRegisterVariable,
  cvarSet,
  cvarWriteVariables,
} from "../../src/console/cvar.ts";
import { cmdExecuteString } from "../../src/console/cmd.ts";
import { srcCommand } from "../../src/console/cmd_state.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { host_serverworker } from "../../src/host/server_worker_link.ts";
import {
  headlessFrame,
  headlessInit,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { debugBoxesPack } from "../../src/host/debug_boxes.ts";
import { localServer, localServerLink } from "../../src/host/local_server.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { gameClientState } from "../../src/host/game_client.ts";

Deno.test('a saved host_serverworker "0" is kept, and read by nothing', () => {
  cvarRegisterVariable(host_serverworker);
  const saved = host_serverworker.string;
  const printed: string[] = [];
  conSetPrintFunctions((...args) => printed.push(args.join(" ")), null);
  try {
    // the line config.cfg holds
    cmdExecuteString('host_serverworker "0"', srcCommand);
    assertEqual(printed.join(""), "", "loads without a message");
    assert(
      cvarWriteVariables().includes('host_serverworker "0"'),
      "archived",
    );
  } finally {
    cvarSet("host_serverworker", saved);
    conSetPrintFunctions(null, null);
  }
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

Deno.test("a Worker that stops answering is ended as one that crashed, and its askload is answered", async () => {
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

      // sv_autoload 1's askload (host/ask_load.ts): the player's answer, or
      // yes on a page with no screen to ask on
      const answers = [];
      worker.port.onmessage = ({ data }) => {
        if (data.t === "askloaded") answers.push(data.id + ":" + data.yes);
      };
      const client = gameClientState.client;
      try {
        let prompt = null;
        gameClientState.client = {
          ...client,
          modalMessage: (_text, done) => prompt = done,
        };
        worker.port.postMessage({ t: "askload", id: 1 });
        await nextTask();
        assert(prompt !== null, "no prompt");
        prompt(false);
        worker.port.postMessage({ t: "askload", id: 2 });
        await nextTask();
        prompt(true);
        gameClientState.client = null;
        worker.port.postMessage({ t: "askload", id: 3 });
        await nextTask();
      } finally {
        gameClientState.client = client;
      }
      await nextTask();
      assertEqual(answers.join(), "1:false,2:true,3:true", "askloaded");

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
