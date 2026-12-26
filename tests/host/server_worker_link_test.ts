// src/host/server_worker_link.ts: when its Worker counts as hung (against a
// fake one).
// apps/web/tests/server_worker_test.ts runs a real one.

import type {
  SWInit,
  SWPageMessage,
  SWViewthing,
} from "../../src/host/server_worker_protocol.ts";
import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { stubGlobal } from "../support/stub_global.ts";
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
import {
  type ServerWorker,
  serverWorkerStart,
} from "../../src/host/server_worker_link.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { gameClientState } from "../../src/host/game_client.ts";
import { cmdAddCommand, cmdArgv } from "../../src/console/cmd.ts";
import type { CmdExecutionContext } from "../../src/console/cmd_state.ts";
import { SERVER_OK } from "../../src/platform/trust.ts";
import { cvarFindVar, cvarSet } from "../../src/console/cvar.ts";
import { clientHostState } from "../../src/host/client_port.ts";

/** What the page sends its Worker, over the port */
type PageMessageEvent = MessageEvent<SWPageMessage>;

/** A Worker that never answers. */
class SilentWorker extends EventTarget implements Worker {
  onmessage: Worker["onmessage"] = null;
  onmessageerror: Worker["onmessageerror"] = null;
  // a script that failed to load is a plain Event, not lib.dom's ErrorEvent
  onerror: ((event: Event) => void) | null = null;
  terminated = false;
  postMessage(_message: unknown): void {}
  terminate(): void {
    this.terminated = true;
  }
}

/** A Worker that is ready at once and answers only what the test says. */
class FakeWorker extends SilentWorker {
  static last: FakeWorker | null = null;
  answer = true;
  port: MessagePort | null = null;
  override postMessage({ port }: SWInit): void {
    FakeWorker.last = this;
    this.port = port;
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (this.answer && data.t === "tick") port.postMessage({ t: "tock" });
    };
    port.postMessage({ t: "ready" });
  }
  override terminate(): void {
    super.terminate();
    this.port?.close();
  }
}

/** The page's side of `worker`; serverWorkerStart returns text if it fails */
function startServerWorker(worker: Worker): ServerWorker {
  const server = serverWorkerStart(() => worker);
  if (typeof server === "string") throw new Error(server);
  return server;
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Waits for a message to land: a port may take more than one task. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && done() === false; i++) await nextTask();
}

/** Runs frames of 1/10 s each, up to seconds, or until the Worker is ended. */
async function runFrames(
  worker: SilentWorker,
  seconds: number,
): Promise<number> {
  let frames = 0;
  while (frames < seconds * 10 && worker.terminated === false) {
    headlessFrame(0.1);
    await nextTask();
    frames++;
  }
  return frames / 10;
}

Deno.test("a Worker that stops answering is ended as one that crashed, and its askload is answered", async () => {
  using _worker = stubGlobal("Worker", FakeWorker);
  await TD_WithBasePak((pak: string) =>
    headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
  );
  const worker = FakeWorker.last;
  assertExists(worker);
  const { port } = worker;
  assertExists(port);
  const server = headlessServerWorker();
  assertExists(server);
  const link = localServerLink();
  assertExists(link);
  try {
    assertEqual(await runFrames(worker, 8), 8, "answering");

    // a cvar a program made as saved is the page's too, with its default;
    // a bare change of one the page lacks is not made
    const got: string[] = [];
    const first = port.onmessage;
    assertExists(first);
    port.onmessage = (e: PageMessageEvent) => {
      if (e.data.t === "cvar") got.push(e.data.value);
      first.call(port, e);
    };
    port.postMessage({ t: "cvar", name: "zz_plain", value: "3" });
    port.postMessage({
      t: "cvar",
      name: "zz_prog",
      value: "5",
      def: "1",
    });
    await until(() => cvarFindVar("zz_prog") !== null);
    assert(cvarFindVar("zz_plain") === null, "no cvar from a bare change");
    const made = cvarFindVar("zz_prog");
    assertExists(made, "the page has it");
    assertEqual(made.string, "5", "the Worker's value");
    assertEqual(made.defaultString, "1", "and its registered default");
    assertEqual(got.length, 0, "nothing sent back");
    cvarSet("zz_prog", "9");
    await until(() => got.length > 0);
    assertEqual(
      got[0],
      "9",
      "a change in the page's console reaches it",
    );
    port.onmessage = first;

    // a save the page refuses is the Worker's to forget (sv_autoload)
    const invalid: string[] = [];
    const replies = port.onmessage;
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t === "invalidsave") invalid.push(data.name);
    };
    link.invalidateSave("slot7");
    await until(() => invalid.length > 0);
    assertEqual(invalid.join(), "slot7", "the refused save");
    port.onmessage = replies;

    // a step waits for the tick the frames posted
    worker.answer = false;
    await runFrames(worker, 1);
    await nextTask();
    const answering = port.onmessage;
    const sent: boolean[] = [];
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t === "tick") sent.push(data.step);
    };
    const stepped = server.step(0.1);
    await nextTask();
    assertEqual(sent.length, 0, "a tick is still out");
    port.postMessage({ t: "tock" });
    await until(() => sent.length > 0);
    assertEqual(sent.join(), "true", "then the step's own");
    port.postMessage({ t: "tock" });
    await stepped;
    port.onmessage = answering;

    // a map load there may take far longer
    worker.answer = false;
    port.postMessage({ t: "loading", name: "e1m1" });
    assertEqual(await runFrames(worker, 20), 20, "loading");
    // the map's name is the page's before its serverinfo is
    assertEqual(localServer().name, "e1m1", "the loading map's name");
    port.postMessage({ t: "tock" });
    await nextTask();

    // r_showbboxes' buffers are copied out and sent back, and a map that is
    // loading takes its boxes with it
    const returned: ArrayBuffer[] = [];
    const reply = port.onmessage;
    port.onmessage = ({ data }: PageMessageEvent) => {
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
    port.postMessage({ t: "boxes", buffer: boxes }, [boxes]);
    const view = server.debugView;
    await until(() => returned.length > 0);
    assertEqual(view.numEdicts(), 2, "the boxes");
    assertEqual(returned.length, 1, "the buffer back");
    port.postMessage({ t: "loading", name: "e1m2" });
    await until(() => view.numEdicts() === 0);
    assertEqual(view.numEdicts(), 0, "boxes of the map that is going");
    port.postMessage({ t: "tock" });
    await nextTask();
    port.onmessage = reply;

    // sv_autoload 1's askload (host/ask_load.ts): the player's answer, or
    // yes on a page with no screen to ask on
    const answers: string[] = [];
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t === "askloaded") answers.push(data.id + ":" + data.yes);
    };
    const client = gameClientState.client;
    assertExists(client);
    try {
      const prompts: ((yes: boolean) => void)[] = [];
      const reply = async (yes: boolean) => {
        await until(() => prompts.length > 0);
        const done = prompts.pop();
        assertExists(done, "no prompt");
        done(yes);
      };
      gameClientState.client = {
        ...client,
        modalMessage: (_text, done) => prompts.push(done),
      };
      port.postMessage({ t: "askload", id: 1 });
      await reply(false);
      port.postMessage({ t: "askload", id: 2 });
      await reply(true);
      gameClientState.client = null;
      port.postMessage({ t: "askload", id: 3 });
      await until(() => answers.length === 3);
    } finally {
      gameClientState.client = client;
    }
    assertEqual(answers.join(), "1:false,2:true,3:true", "askloaded");

    // a viewthing answer reaches the command that asked
    const things: (SWViewthing | null)[] = [];
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t !== "viewthing") return;
      port.postMessage({
        t: "viewthing",
        id: data.id,
        thing: { modelindex: 3, frame: data.value },
      });
    };
    link.viewthing(false, 2, [], (answer) => things.push(answer));
    await until(() => things.length > 0);
    assertEqual(things[0]?.frame, 2, "the viewthing's answer");

    // a spawn that a shutdown drops says so once, whatever the Worker sends
    let spawnId = 0;
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t === "spawn") spawnId = data.id;
      if (data.t !== "shutdown") return;
      port.postMessage({ t: "spawned", id: spawnId, ok: true });
      port.postMessage({ t: "viewthing", id: 2, thing: null });
    };
    const spawns: boolean[] = [];
    const roomEnds: (boolean | undefined)[] = [];
    const clhost = clientHostState.host;
    assertExists(clhost);
    clientHostState.host = {
      ...clhost,
      onServerShutdown: (dropped) => roomEnds.push(dropped),
    };
    link.spawn("map x", "maps/x.bsp", null, (ok) => spawns.push(ok));
    assertEqual(link.spawning, true, "spawning");
    link.viewthing(false, 0, [], (answer) => things.push(answer));
    link.shutdown(false);
    link.shutdown(false);
    clientHostState.host = clhost;
    assertEqual(roomEnds.join(), "true,false", "the room it was for");
    assertEqual(link.spawning, false, "still spawning");
    await until(() => things.length > 1);
    assertEqual(things[1], null, "the answer after it");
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
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t === "shutdown") request = data.id;
      if (data.t === "cmd") echoed.push(data.text);
      if (data.t === "tick") port.postMessage({ t: "tock" });
    };
    link.shutdown(false);
    await until(() => request > 0);
    const command = (id: number, text: string) =>
      port.postMessage({ t: "command", id, text });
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
    port.onmessage = ({ data }: PageMessageEvent) => {
      if (data.t !== "probe" || data.name !== "double") return;
      port.postMessage({
        t: "probed",
        id: data.id,
        result: Number(data.args) * 2,
      });
    };
    assertEqual(await server.probe("double", 2), 4, "probed");

    // an autosave or a probe still out when the Worker stops ends with it
    let autosaved: string | null = "pending";
    link.autosave((map) => autosaved = map);
    let probeFailed = "pending";
    server.probe("unanswered").catch((e) => probeFailed = e.message);

    const ran = await runFrames(worker, 30);
    assert(worker.terminated, "still waiting after " + ran + " s");
    assert(ran >= 5 && ran < 7, "ended after " + ran + " s");
    assertEqual(autosaved, null, "the autosave it never answered");
    assertEqual(probeFailed, "the server Worker stopped", "its probe");
  } finally {
    server.stop();
  }
});

Deno.test("a Worker that doesn't start is ended, and the page has no local server", async () => {
  const mounted = {
    baseURL: "",
    basedir: "",
    argv: [],
    game: "",
    mounts: [],
    paks: new Map(),
    userPaks: new Map(),
    userFiles: new Map(),
    looseDirs: [],
  };
  const saved = [localServer(), localServerLink()] as const;
  for (const installed of [false, true]) {
    const worker = new SilentWorker();
    const server = startServerWorker(worker);
    try {
      let spawned: boolean | null = null;
      if (installed === true) {
        server.install(mounted);
        const link = localServerLink();
        assertExists(link);
        link.spawn("map x", "maps/x.bsp", null, (ok) => {
          spawned = ok;
        });
      }
      assertExists(worker.onerror);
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
  const server = startServerWorker(new SilentWorker());
  server.install(mounted);
  const link = localServerLink();
  assertExists(link);
  let autosaved: string | null = "pending";
  link.autosave((map) => autosaved = map);
  let thing: unknown = "pending";
  link.viewthing(false, 0, [], (answer) => thing = answer);
  server.stop();
  assertEqual(autosaved, null, "the autosave still out");
  assertEqual(thing, null, "the viewthing still out");
  setLocalServerLink(...saved);
});
