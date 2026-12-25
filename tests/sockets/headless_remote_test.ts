// A real room (apps/room-server/game_server.ts) in a child process and the headless
// client here, over WebSocket on 127.0.0.1. Network test: run by
// `deno task test-net`, not `deno task test`. The room is
// granted only 127.0.0.1:<port>, so a listener on
// any other address stops it from starting.

import { fileURLToPath } from "node:url";
import { assert, assertEqual } from "../support/assert.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import {
  headlessConnect,
  headlessFrame,
  headlessInit,
  headlessRun,
} from "../../apps/headless/host.ts";
import * as agent from "../../apps/headless/agent/api.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { joinMenuPorts } from "../../src/ui/menu/join.ts";
import { cbufAddText } from "../../src/console/cmd.ts";
import { WS_CHANNEL_RELIABLE } from "../../src/net/framing.ts";
import { cl, cls } from "../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../src/host/client_port.ts";
import {
  clGetFrame,
  clGetIncomingSequence,
  clSimorg,
} from "../../src/client/predict/prediction.ts";
import { sv } from "../../src/server/state.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// A port that was free a moment ago: other sessions share this machine
function freePort() {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const { port } = listener.addr;
  listener.close();
  return port;
}

/**
 * Starts a room on the pak's start map and resolves once it has spawned it,
 * with { log(), conLog(), stop() }.
 */
async function startRoom(pak: string, port: number) {
  // -condebug's log goes to the id1/ beside the pak
  const logDir = pak.slice(0, pak.lastIndexOf("/")) + "/id1";
  await Deno.mkdir(logDir);
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--quiet",
      "--no-prompt",
      "--allow-net=127.0.0.1:" + port,
      "--allow-read",
      "--allow-write=" + logDir,
      "--allow-env=ICARO_DATA,HOME,USERPROFILE",
      "apps/room-server/game_server.ts",
      "-condebug",
      "-port",
      String(port),
      "-ip",
      "127.0.0.1",
      "-map",
      "start",
      "-pak",
      pak,
    ],
    cwd: ROOT,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();

  let log = "";
  const collect = async (stream: ReadableStream<Uint8Array<ArrayBuffer>>) => {
    for await (const text of stream.pipeThrough(new TextDecoderStream())) {
      log += text;
    }
  };
  const output = [collect(child.stdout), collect(child.stderr)];
  let exited = false as boolean; // set later, so not narrowed to false
  child.status.then(() => exited = true);

  const stop = async () => {
    if (exited === false) child.kill();
    await child.status;
    await Promise.all(output);
  };

  const deadline = performance.now() + 60000;
  while (log.includes("Server initialized!") === false) {
    if (exited === true || performance.now() > deadline) {
      await stop();
      throw new Error("the room did not start:\n" + log);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const conLog = () => Deno.readTextFile(logDir + "/qconsole.log");
  return { log: () => log, conLog, stop };
}

/** A way to the room on which every byte is ms late, each way, in order */
function lagProxy(port: number, ms: number) {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const conns: Deno.Conn[] = [];
  const forward = async (from: Deno.Conn, to: Deno.Conn) => {
    const writer = to.writable.getWriter();
    let written = Promise.resolve();
    try {
      for await (const chunk of from.readable) {
        const due = performance.now() + ms;
        written = written.then(async () => {
          const wait = Math.max(0, due - performance.now());
          await new Promise((resolve) => setTimeout(resolve, wait));
          await writer.write(chunk);
        }).catch(() => {}); // closed
      }
    } catch {
      // closed
    }
    await written;
  };
  const accept = async () => {
    for await (const near of listener) {
      const far = await Deno.connect({ hostname: "127.0.0.1", port });
      conns.push(near, far);
      forward(near, far);
      forward(far, near);
    }
  };
  accept();
  const close = () => {
    listener.close();
    for (const conn of conns) {
      try {
        conn.close();
      } catch {
        // already closed
      }
    }
  };
  return { port: listener.addr.port, close };
}

/**
 * Holds back the client's reliable messages while its unreliable ones pass, as
 * WebRTC's two channels can. Set send or receive to the ms each way, swallow to
 * text whose reliable messages never leave, and lagRate to the `rate` question,
 * counted from 1, that leaves 300 ms late.
 */
function slowReliable() {
  const Real = globalThis.WebSocket;
  const hold = {
    send: 0,
    receive: 0,
    swallow: "",
    lagRate: 0,
    // messages held back on receive arrive in the order they came, and by
    // then at the latest
    release: Infinity,
    restore: () => {
      globalThis.WebSocket = Real;
    },
  };
  let arrived = Promise.resolve();
  let waiting = 0;
  const reliable = (data: Uint8Array) => data[0] === WS_CHANNEL_RELIABLE;
  globalThis.WebSocket = class extends Real {
    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (!(data instanceof Uint8Array)) {
        throw new TypeError("the driver sends its messages as Uint8Arrays");
      }
      if (!reliable(data)) return super.send(data);
      const text = new TextDecoder().decode(data);
      if (hold.swallow !== "" && text.includes(hold.swallow)) return;
      const late = text.includes("rate\0") && --hold.lagRate === 0;
      const ms = late ? 300 : hold.send;
      if (ms === 0) return super.send(data);
      const copy = data.slice(); // the driver reuses its buffer
      setTimeout(() => {
        if (this.readyState === Real.OPEN) super.send(copy);
      }, ms);
    }
    override set onmessage(handler: WebSocket["onmessage"]) {
      super.onmessage = handler === null ? null : (event) => {
        if (!reliable(new Uint8Array(event.data))) {
          return handler.call(this, event);
        }
        if (hold.receive === 0 && waiting === 0) {
          return handler.call(this, event);
        }
        const due = performance.now() + hold.receive;
        waiting++;
        arrived = arrived.then(async () => {
          while (performance.now() < Math.min(due, hold.release)) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }

          waiting--;
          handler.call(this, event);
        });
      };
    }
  };
  return hold;
}

const ackedOrigin = () =>
  clGetFrame(clGetIncomingSequence()).playerstate.origin;

const distance = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

Deno.test("a headless client joins a room over WebSocket, moves and predicts", async () => {
  await TD_WithBasePak(async (pak: string) => {
    const port = freePort();
    const room = await startRoom(pak, port);
    let lag: ReturnType<typeof lagProxy> | null = null;
    const slow = slowReliable();
    try {
      assertEqual(
        room.log().includes(
          "WebSocket server listening on ws://127.0.0.1:" + port,
        ),
        true,
        "listens on -ip's address",
      );
      assertEqual(
        room.log().includes("Game module: icaro\n"),
        true,
        "the server takes the game its pak names",
      );
      assertEqual(
        (await room.conLog()).includes("NET_Init complete"),
        true,
        "-condebug logs the console",
      );

      await headlessInit(contentGame, {
        pak,
        websocket: true,
        menuPorts: joinMenuPorts,
      });
      await headlessConnect("ws://127.0.0.1:" + port);
      assertEqual(sv.active, false, "no local server");
      assertEqual(cls.state, ca_connected, "connected");
      assertEqual(cl.levelname.length > 0, true, "has the level's info");

      // Land and settle, so only the player's input moves them after this
      await headlessRun(1);
      const start = [...ackedOrigin()];

      // The prediction runs ahead of the last move the server acknowledged
      let lead = 0;
      cbufAddText("+forward\n");
      await headlessRun(0.5, () => {
        lead = Math.max(lead, distance(clSimorg, ackedOrigin()));
        return false;
      });

      const moved = distance(ackedOrigin(), start);
      assertEqual(moved > 32, true, "the server moved us: " + moved);
      assertEqual(lead > 1, true, "predicted ahead of the server: " + lead);

      // the typed reconnect leaves and joins the room again
      const socket = cls.netcon;
      cbufAddText("-forward\nreconnect\n");
      await headlessRun(0.05);
      assertEqual(cls.netcon !== socket, true, "left the room");
      await headlessRun(10, () => cls.signon === SIGNONS);
      assertEqual(cls.signon, SIGNONS, "signed on again");
      assertEqual(cls.state, ca_connected, "connected again");

      // the agent's cmd waits for a distant server's reply
      lag = lagProxy(port, 150);
      cbufAddText("disconnect\n");
      await headlessRun(0.2);
      await headlessConnect("ws://127.0.0.1:" + lag.port);
      await headlessRun(10, () => cls.signon === SIGNONS);
      agent.agentAttach("realtime");
      const frames = setInterval(headlessFrame, 16);
      try {
        const assertPing = async () => {
          const ping = await agent.agentCommand("ping");
          assert(ping.includes("Client ping times:"), "ping: " + ping);
          assert(!ping.includes("Current rate"), "ping: " + ping);
          assertEqual(await agent.agentCommand("echo next"), "msg: next");
        };
        await assertPing();

        // setting the rate and naming the command ask the server nothing
        assertEqual(await agent.agentCommand("cmd rate 100000"), "");
        assertEqual(
          await agent.agentCommand("echo cmd rate"),
          "msg: cmd rate",
        );
        await assertPing();

        // a command that asks the rate itself keeps its answer
        const rate = await agent.agentCommand("cmd rate");
        assert(/^msg: Current rate is \d+$/.test(rate), "rate: " + rate);

        // moves overtake the command, then their acks overtake its reply
        cbufAddText("disconnect\n");
        await headlessRun(0.2);
        await headlessConnect("ws://127.0.0.1:" + port);
        await headlessRun(10, () => cls.signon === SIGNONS);
        slow.send = 300;
        await assertPing();
        slow.send = 0;
        // the command's own reply doesn't end the wait for cmd's, which is
        // the second question here
        slow.lagRate = 2;
        const slowRate = await agent.agentCommand("cmd rate");
        assert(
          /^msg: Current rate is \d+$/.test(slowRate),
          "rate: " + slowRate,
        );
        assertEqual(await agent.agentCommand("echo next"), "msg: next");
        slow.receive = 300;
        await assertPing();
        slow.receive = 0;

        // answers later than cmd waits don't end the next call's wait early
        slow.receive = 16000;
        for (let i = 0; i < 2; i++) {
          const late = await agent.agentCommand("ping");
          assert(late.includes("agent: no answer from the server"), late);
        }
        slow.receive = 0;
        // what is still held comes in during the next call
        slow.release = performance.now() + 1000;
        const next = await agent.agentCommand("ping");
        assertEqual(
          next.split("Client ping times:").length,
          3,
          "both replies: " + next,
        );
        assert(!next.includes("Current rate"), "next: " + next);
        assertEqual(await agent.agentCommand("echo next"), "msg: next");

        // a mod that swallows the question, as SV_ParseClientCommand can
        slow.swallow = "rate\0";
        const swallowed = await agent.agentCommand("ping");
        assert(
          swallowed.includes("agent: no answer from the server yet"),
          "swallowed: " + swallowed,
        );
      } finally {
        clearInterval(frames);
        agent.agentDetach();
      }
    } finally {
      // Close the client's socket before the room goes, pass or fail
      if (cls.state === ca_connected) {
        cbufAddText("-forward\ndisconnect\n");
        await headlessRun(0.2);
      }
      slow.restore();
      lag?.close();
      await room.stop();
    }
  });
});
