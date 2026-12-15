// A real room (apps/room-server/game_server.ts) in a child process and the headless
// client here, over WebSocket on 127.0.0.1. Network test: run by
// `deno task test-net`, not `deno task test` (docs/architecture-plan.md,
// decision 7). The room is granted only 127.0.0.1:<port>, so a listener on
// any other address stops it from starting.
// @ts-nocheck: converted from JavaScript, not typed yet

import { fileURLToPath } from "node:url";
import { assertEqual } from "../support/assert.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import {
  headlessConnect,
  headlessInit,
  headlessRun,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { joinMenuPorts } from "../../src/ui/menu/join.ts";
import { cbufAddText } from "../../src/console/cmd.ts";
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
async function startRoom(pak, port) {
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
      "-nowt",
      "-wsport",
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
  const collect = async (stream) => {
    for await (const text of stream.pipeThrough(new TextDecoderStream())) {
      log += text;
    }
  };
  const output = [collect(child.stdout), collect(child.stderr)];
  let exited = false;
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

const ackedOrigin = () =>
  clGetFrame(clGetIncomingSequence()).playerstate.origin;

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

Deno.test("a headless client joins a room over WebSocket, moves and predicts", async () => {
  await TD_WithBasePak(async (pak) => {
    const port = freePort();
    const room = await startRoom(pak, port);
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
    } finally {
      // Close the client's socket before the room goes, pass or fail
      if (cls.state === ca_connected) {
        cbufAddText("-forward\ndisconnect\n");
        await headlessRun(0.2);
      }
      await room.stop();
    }
  });
});
