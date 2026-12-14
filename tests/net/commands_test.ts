// The listen, port and slist commands (src/net/commands.ts; WinQuake/net_main.c
// NET_Listen_f, netPortF, netSlistF, slistSend, slistPoll, printSlist) against
// netState (src/net/globals.ts), with stub drivers and a fake clock: no
// network. Its own file because netInit registers the commands once per
// process, and the transport tests rely on it not having run.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertNear } from "../support/assert.ts";
import {
  clock,
  pollUntilDone,
  printed,
  run,
  withStubDrivers,
} from "../support/net_stub_drivers.ts";

const net = await import("../../src/net/socket.ts");
const { netSlistF } = await import("../../src/net/commands.ts");
const { netPoll } = await import("../../src/net/driver.ts");
const cmd = await import("../../src/console/cmd.ts");
const { netState } = await import("../../src/net/globals.ts");

Deno.test("listen sets net_state.listening and tells each initialised driver", () => {
  withStubDrivers(null, null, (s0, s1) => {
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
  withStubDrivers(null, null, () => {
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

Deno.test("slist drives slistInProgress and hostCacheCount, then resets the flags", () => {
  const local = { name: "local", map: "start", users: 1, maxusers: 4 };
  const remote = { name: "remote", map: "e1m1", users: 2, maxusers: 8 };
  withStubDrivers(local, remote, (s0, s1) => {
    netState.hostCacheCount = 5; // left over from an earlier search
    netState.slistLocal = false;
    netSlistF();
    assertEqual(netState.slistInProgress, true, "in progress");
    assertEqual(netState.hostCacheCount, 0, "cache cleared");
    assertEqual(
      printed[0],
      "Looking for Quake servers...\n",
      "announces the search",
    );

    // A second slist while one runs does nothing.
    netState.hostCacheCount = 3;
    printed.length = 0;
    netSlistF();
    assertEqual(netState.hostCacheCount, 3, "running slist not restarted");
    assertEqual(printed.length, 0, "running slist prints nothing");
    netState.hostCacheCount = 0;

    pollUntilDone();
    assertEqual(s0.calls.length, 0, "slistLocal false skips driver 0");
    assertEqual(
      s1.calls.some((c) => c.join() === "searchForHosts,true"),
      true,
      "driver 1 sent a query",
    );
    assertEqual(netState.hostCacheCount > 0, true, "driver 1 found a host");
    const out = printed.join("");
    assertEqual(
      out.includes("remote          e1m1             2/ 8\n"),
      true,
      "PrintSlist row",
    );
    assertEqual(out.includes("== end list =="), true, "trailer");
    assertEqual(netState.slistSilent, false, "slistSilent reset");
    assertEqual(netState.slistLocal, true, "slistLocal reset");
  });
});

Deno.test("a silent slist prints nothing and searches the local driver", () => {
  withStubDrivers(
    { name: "local", map: "start", users: 1, maxusers: 0 },
    null,
    (s0, s1) => {
      netState.slistSilent = true;
      netSlistF();
      assertEqual(netState.slistInProgress, true, "in progress");
      pollUntilDone();
      assertEqual(printed.length, 0, "silent");
      assertEqual(
        s0.calls.some((c) => c.join() === "searchForHosts,false"),
        true,
        "slistLocal true searches driver 0",
      );
      assertEqual(s1.calls.length > 0, true, "driver 1 searched too");
      assertEqual(net.hostcache[0].name, "local", "local host cached");
      assertEqual(netState.slistSilent, false, "slistSilent reset");
    },
  );
});

Deno.test("slist asks twice, 0.75 s apart, and reads replies every 0.1 s for 1.5 s", () => {
  withStubDrivers(null, null, (_s0, s1) => {
    const start = clock.now;
    const asked = [];
    const read = [];
    s1.driver.searchForHosts = (xmit) => {
      (xmit ? asked : read).push(clock.now - start);
    };
    netSlistF();
    const FRAME = 0.01;
    for (let i = 0; i < 300; i++) {
      netPoll();
      clock.now += FRAME;
    }

    assertEqual(asked.length, 2, "queries");
    assertEqual(asked[0], 0, "first query");
    assertNear(asked[1], 0.75, FRAME * 1.5, "second query");
    for (let i = 0; i < read.length; i++) {
      const since = read[i] - (i > 0 ? read[i - 1] : 0);
      assertNear(since, 0.1, FRAME * 1.5, "time before read " + i);
    }
    assertNear(read[read.length - 1], 1.5, 0.12, "last read");
    assertEqual(netState.slistInProgress, false, "finished");
  });
});

Deno.test("a slist that a long frame delays still finishes, and can run again", () => {
  withStubDrivers(null, null, (_s0, s1) => {
    for (let i = 0; i < 2; i++) {
      s1.calls.length = 0;
      netSlistF();
      clock.now += 5;
      netPoll();
      assertEqual(netState.slistInProgress, false, "finished");
      assertEqual(
        s1.calls.map((c) => c.join()).join(" "),
        "searchForHosts,true searchForHosts,false",
        "one query, then one read",
      );
    }
  });
});
