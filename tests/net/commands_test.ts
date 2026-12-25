// The listen, port and slist commands (src/net/commands.ts; WinQuake/net_main.c
// NET_Listen_f, netPortF, netSlistF) against
// netState (src/net/globals.ts), with stub drivers and a fake clock: no
// network. Its own file because netInit registers the commands once per
// process, and the transport tests rely on it not having run.

import { assertEqual } from "../support/assert.ts";
import { fakeWsTransport } from "../support/fake_net_driver.ts";
import type { LobbyRooms } from "../../src/net/transports.ts";
import { printed, run, withStubDrivers } from "../support/net_stub_drivers.ts";

const { netSlistF } = await import("../../src/net/commands.ts");
const cmd = await import("../../src/console/cmd.ts");
const { netState } = await import("../../src/net/globals.ts");

Deno.test("listen sets net_state.listening and tells each initialised driver", () => {
  withStubDrivers((s0, s1) => {
    run("listen 1");
    assertEqual(netState.listening, true, "listen 1");
    assertEqual(s0.calls.length, 1, "driver 0 told once");
    assertEqual(s0.calls[0].join(), "listen,true", "driver 0 call");
    assertEqual(s1.calls[0].join(), "listen,true", "driver 1 call");

    printed.length = 0;
    run("listen");
    assertEqual(printed.join(""), '"listen" is "1"\n', "query prints it");
    assertEqual(netState.listening, true, "query keeps it");

    s1.driver.initialized = false;
    run("listen 0");
    assertEqual(netState.listening, false, "listen 0");
    assertEqual(s0.calls[1].join(), "listen,false", "driver 0 told off");
    assertEqual(s1.calls.length, 1, "an uninitialised driver is skipped");
  });
});

Deno.test("port sets net_hostport and DEFAULTnet_hostport, and relistens", () => {
  withStubDrivers(() => {
    netState.listening = true;
    run("port 26010");
    assertEqual(netState.netHostPort, 26010, "net_hostport");
    assertEqual(netState.defaultNetHostPort, 26010, "DEFAULTnet_hostport");
    assertEqual(
      cmd.cbufIsEmpty(),
      false,
      "a listening host queues listen 0 / listen 1 for the new port",
    );

    printed.length = 0;
    run("port 0");
    assertEqual(netState.netHostPort, 26010, "a bad port is refused");
    run("port");
    assertEqual(
      printed.join("").includes('"port" is "26010"'),
      true,
      "query prints net_hostport",
    );
  });
});

// A lobby that answers with what the test sets
const { netSetBrowserTransports } = await import(
  "../../src/net/transports.ts"
);
interface LobbyReply {
  reply: LobbyRooms;
  fail: Error | null;
  asked: number;
}
const lobbyReply: LobbyReply = {
  reply: { publicRooms: false, rooms: [] },
  fail: null,
  asked: 0,
};
function withLobby(fn: () => Promise<void>): Promise<void> {
  netSetBrowserTransports({
    ws: fakeWsTransport({
      queryRooms: () => {
        lobbyReply.asked++;
        return lobbyReply.fail !== null ?
          Promise.reject(lobbyReply.fail) :
          Promise.resolve(lobbyReply.reply);
      },
      defaultServer: () => "wss://lobby.test/mp",
      lobbyURL: (url) => url,
    }),
  });
  lobbyReply.asked = 0;
  lobbyReply.fail = null;
  return fn().finally(() => netSetBrowserTransports(null));
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("slist with no lobby says so and asks nothing", () => {
  netSetBrowserTransports(null);
  withStubDrivers(() => {
    netSlistF();
    assertEqual(
      printed.join(""),
      "No lobby configured: no rooms to list.\n",
      "headless, or a page with no lobby",
    );
  });
});

Deno.test("slist prints the lobby's rooms", async () => {
  await withLobby(async () => {
    lobbyReply.reply = {
      publicRooms: true,
      rooms: [
        {
          id: "ABCD1234",
          transport: "rtc",
          hostName: "Ann",
          map: "e1m1",
          players: 2,
          maxPlayers: 8,
        },
        { id: "WXYZ", hostName: "no counts", map: "start" }, // dropped
        "junk",
        null,
      ],
    };
    printed.length = 0;
    netSlistF();
    netSlistF(); // one query at a time
    assertEqual(lobbyReply.asked, 1, "asked once");
    await settle();
    const out = printed.join("");
    assertEqual(
      out.includes("Ann             e1m1             2/ 8 ABCD1234\n"),
      true,
      out,
    );
    assertEqual(out.includes("== end list =="), true, "trailer");
    assertEqual(out.includes("no counts"), false, "invalid room left out");

    // and it can run again
    printed.length = 0;
    lobbyReply.reply = { publicRooms: true, rooms: [] };
    netSlistF();
    await settle();
    assertEqual(printed.join("").includes("No rooms found."), true, "none");
  });
});

Deno.test("slist prints a room's text safely", async () => {
  await withLobby(async () => {
    lobbyReply.reply = {
      publicRooms: true,
      rooms: [{
        id: "AB\nCD",
        transport: "rtc",
        hostName: "evil\x1b[31m\xe9\r\nstuffcmd quit",
        map: "m\x07ap\n",
        players: 1,
        maxPlayers: 4,
      }],
    };
    printed.length = 0;
    netSlistF();
    await settle();
    const out = printed.join("");
    // the only newlines are the ones the command prints
    assertEqual(/[^\x20-\x7e\n]/.test(out), false, "printable only");
    const rows = out.split("\n").filter((l) => l.includes("evil"));
    assertEqual(rows.length, 1, "the name can't start a line: " + out);
    assertEqual(rows[0].includes("evil?[31m?"), true, rows[0]);
  });
});

Deno.test("slist says when the lobby lists no rooms or fails", async () => {
  await withLobby(async () => {
    lobbyReply.reply = { publicRooms: false, rooms: [] };
    printed.length = 0;
    netSlistF();
    await settle();
    assertEqual(
      printed.join("").includes("This lobby doesn't list rooms."),
      true,
      "private lobby",
    );

    lobbyReply.fail = new Error("down\nfor now");
    printed.length = 0;
    netSlistF();
    await settle();
    assertEqual(
      printed.join("").includes("Room fetch error: down?for now\n"),
      true,
      printed.join(""),
    );
    lobbyReply.fail = null;
    printed.length = 0;
    lobbyReply.reply = { publicRooms: true, rooms: [] };
    netSlistF();
    await settle();
    assertEqual(printed.join("").includes("No rooms found."), true, "recovers");
  });
});
