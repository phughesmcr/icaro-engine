// src/host/server_worker_link.ts: when its Worker counts as hung (against a
// fake one).
// apps/web/tests/server_worker_test.js runs a real one.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessServerWorker,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { debugBoxesPack } from "../../src/host/debug_boxes.ts";
import {
  localServer,
  localServerLink,
  setLocalServerLink,
} from "../../src/host/local_server.ts";
import { serverWorkerStart } from "../../src/host/server_worker_link.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { gameClientState } from "../../src/host/game_client.ts";
import { cmdAddCommand, cmdArgv } from "../../src/console/cmd.ts";
import type { CmdExecutionContext } from "../../src/console/cmd_state.ts";
import { SERVER_OK } from "../../src/platform/trust.ts";
import { cvarFindVar, cvarSet } from "../../src/console/cvar.ts";
import { clientHostState } from "../../src/host/client_port.ts";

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

/** Waits for a message to land: a port may take more than one task. */
async function until(done) {
  for (let i = 0; i < 1000 && done() === false; i++) await nextTask();
}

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

      // a cvar a program made as saved is the page's too, with its default;
      // a bare change of one the page lacks is not made
      const got = [];
      const first = worker.port.onmessage;
      worker.port.onmessage = (e) => {
        if (e.data.t === "cvar") got.push(e.data);
        first(e);
      };
      worker.port.postMessage({ t: "cvar", name: "zz_plain", value: "3" });
      worker.port.postMessage({
        t: "cvar",
        name: "zz_prog",
        value: "5",
        def: "1",
      });
      await until(() => cvarFindVar("zz_prog") !== null);
      assert(cvarFindVar("zz_plain") === null, "no cvar from a bare change");
      const made = cvarFindVar("zz_prog");
      assert(made !== null, "the page has it");
      assertEqual(made.string, "5", "the Worker's value");
      assertEqual(made.defaultString, "1", "and its registered default");
      assertEqual(got.length, 0, "nothing sent back");
      cvarSet("zz_prog", "9");
      await until(() => got.length > 0);
      assertEqual(
        got[0].value,
        "9",
        "a change in the page's console reaches it",
      );
      worker.port.onmessage = first;

      // a save the page refuses is the Worker's to forget (sv_autoload)
      const invalid = [];
      const replies = worker.port.onmessage;
      worker.port.onmessage = ({ data }) => {
        if (data.t === "invalidsave") invalid.push(data.name);
      };
      localServerLink().invalidateSave("slot7");
      await until(() => invalid.length > 0);
      assertEqual(invalid.join(), "slot7", "the refused save");
      worker.port.onmessage = replies;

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
      await until(() => sent.length > 0);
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
      const view = headlessServerWorker().debugView;
      await until(() => returned.length > 0);
      assertEqual(view.numEdicts(), 2, "the boxes");
      assertEqual(returned.length, 1, "the buffer back");
      worker.port.postMessage({ t: "loading", name: "e1m2" });
      await until(() => view.numEdicts() === 0);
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
        await until(() => prompt !== null);
        assert(prompt !== null, "no prompt");
        prompt(false);
        prompt = null;
        worker.port.postMessage({ t: "askload", id: 2 });
        await until(() => prompt !== null);
        prompt(true);
        gameClientState.client = null;
        worker.port.postMessage({ t: "askload", id: 3 });
        await until(() => answers.length === 3);
      } finally {
        gameClientState.client = client;
      }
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
      await until(() => thing !== null);
      assertEqual(thing?.frame, 2, "the viewthing's answer");

      // a spawn that a shutdown drops says so once, whatever the Worker sends
      let spawnId = 0;
      worker.port.onmessage = ({ data }) => {
        if (data.t === "spawn") spawnId = data.id;
        if (data.t !== "shutdown") return;
        worker.port.postMessage({ t: "spawned", id: spawnId, ok: true });
        worker.port.postMessage({ t: "viewthing", id: 2, thing: null });
      };
      const spawns = [];
      const roomEnds = [];
      const clhost = clientHostState.host;
      clientHostState.host = {
        ...clhost,
        onServerShutdown: (dropped) => roomEnds.push(dropped),
      };
      const link = localServerLink();
      link.spawn("map x", "maps/x.bsp", null, (ok) => spawns.push(ok));
      assertEqual(link.spawning, true, "spawning");
      link.viewthing(false, 0, [], (answer) => thing = answer);
      link.shutdown(false);
      link.shutdown(false);
      clientHostState.host = clhost;
      assertEqual(roomEnds.join(), "true,false", "the room it was for");
      assertEqual(link.spawning, false, "still spawning");
      await until(() => thing === null);
      assertEqual(thing, null, "the answer after it");
      assertEqual(spawns.join(), "false", "the dropped spawn");

      // QuakeC's localcmd of a client command runs on the page, held to
      // SERVER_OK; one from a game the page has left doesn't
      const commands: string[] = [];
      cmdAddCommand("zz_open", (ctx: CmdExecutionContext) => {
        commands.push(cmdArgv(1) + ":" + ctx.fromServer);
      }, SERVER_OK);
      cmdAddCommand("zz_player", () => commands.push("the player's"));
      let request = 0;
      const echoed: string[] = [];
      worker.port.onmessage = ({ data }) => {
        if (data.t === "shutdown") request = data.id;
        if (data.t === "cmd") echoed.push(data.text);
        if (data.t === "tick") worker.port.postMessage({ t: "tock" });
      };
      link.shutdown(false);
      await until(() => request > 0);
      const command = (id: number, text: string) =>
        worker.port.postMessage({ t: "command", id, text });
      command(request - 1, "zz_open old");
      command(request, "zz_player; zz_open new");
      command(request, "zz_nobody");
      command(request, "zz_open last");
      for (let i = 0; i < 100 && commands.length < 2; i++) {
        headlessFrame(0.1);
        await nextTask();
      }
      assertEqual(commands.join(), "new:true,last:true", "the page's commands");
      assertEqual(echoed.length, 0, "none sent back");

      // a probe settles with its reply
      worker.port.onmessage = ({ data }) => {
        if (data.t !== "probe" || data.name !== "double") return;
        worker.port.postMessage({
          t: "probed",
          id: data.id,
          result: data.args * 2,
        });
      };
      assertEqual(await headlessServerWorker().probe("double", 2), 4, "probed");

      // an autosave or a probe still out when the Worker stops ends with it
      let autosaved: string | null = "pending";
      link.autosave((map) => autosaved = map);
      let probeFailed = "pending";
      headlessServerWorker().probe("unanswered").catch((e) =>
        probeFailed = e.message
      );

      const ran = await runFrames(worker, 30);
      assert(worker.terminated, "still waiting after " + ran + " s");
      assert(ran >= 5 && ran < 7, "ended after " + ran + " s");
      assertEqual(autosaved, null, "the autosave it never answered");
      assertEqual(probeFailed, "the server Worker stopped", "its probe");
    } finally {
      headlessServerWorker().stop();
    }
  } finally {
    globalThis.Worker = saved;
  }
});

Deno.test("a Worker that doesn't start is ended, and the page has no local server", async () => {
  const mounted = {
    baseURL: "",
    argv: [],
    game: "",
    mounts: [],
    paks: new Map(),
    userPaks: new Map(),
  };
  const saved = [localServer(), localServerLink()];
  for (const installed of [false, true]) {
    const worker = {
      terminated: false,
      postMessage() {},
      terminate() {
        this.terminated = true;
      },
    };
    const server = serverWorkerStart(() => worker);
    try {
      let spawned = null;
      if (installed === true) {
        server.install(mounted);
        localServerLink().spawn("map x", "maps/x.bsp", null, (ok) => {
          spawned = ok;
        });
      }
      worker.onerror(new Event("error", { cancelable: true }));
      if (installed === false) server.install(mounted);
      assertEqual(await server.started(), "it failed to load", "why");
      assert(worker.terminated, "left running");
      assertEqual(localServerLink(), null, "no local server");
      assertEqual(spawned, installed ? false : null, "the game asked for");
    } finally {
      server.stop();
    }
  }

  // stop() ends what is still out, as a Worker that stops does
  const server = serverWorkerStart(() => ({
    postMessage() {},
    terminate() {},
  }));
  server.install(mounted);
  const link = localServerLink();
  let autosaved: string | null = "pending";
  link.autosave((map) => autosaved = map);
  let thing: unknown = "pending";
  link.viewthing(false, 0, [], (answer) => thing = answer);
  server.stop();
  assertEqual(autosaved, null, "the autosave still out");
  assertEqual(thing, null, "the viewthing still out");
  setLocalServerLink(...saved);
});
