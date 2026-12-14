// Stub net drivers, a fake clock and the captured console for the net command
// and driver tests. Importing it runs netInit with no remote transport, which
// registers the net commands once per process.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "./assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net = await import("../../src/net/socket.ts");
const { netInit, netPoll } = await import("../../src/net/driver.ts");
const common = await import("../../src/console/print.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const sys = await import("../../src/platform/sys.ts");
const { netState } = await import("../../src/net/globals.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

export const printed = [];

common.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

export const clock = { now: 1000 };

sys.sysSetClockOverride(() => clock.now);

// netInit sees no remote transport; restored afterwards
const TRANSPORTS = ["WebTransport", "WebSocket", "RTCPeerConnection"];

const savedTransports = {};

for (const name of TRANSPORTS) {
  savedTransports[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  delete globalThis[name];
}

try {
  netInit();
} finally {
  for (const name of TRANSPORTS) {
    if (savedTransports[name] !== undefined) {
      Object.defineProperty(globalThis, name, savedTransports[name]);
    }
  }
}

/**
 * A driver that records the calls the listen and slist loops make.
 * found: the host searchForHosts(false) reports.
 */
function stubDriver(name, found) {
  const calls = [];
  return {
    calls,
    driver: {
      name,
      initialized: true,
      listen(state) {
        calls.push(["listen", state]);
      },
      searchForHosts(xmit) {
        calls.push(["searchForHosts", xmit]);
        if (xmit === false && found !== null) {
          // as the real drivers do, report each host once per search
          const n = netState.hostCacheCount;
          for (let i = 0; i < n; i++) {
            if (net.hostcache[i].name === found.name) return;
          }
          net.hostcache[n].name = found.name;
          net.hostcache[n].map = found.map;
          net.hostcache[n].users = found.users;
          net.hostcache[n].maxusers = found.maxusers;
          netState.hostCacheCount = n + 1;
        }
      },
    },
  };
}

/** Runs fn with stub drivers in slots 0 and 1, then restores the slots. */
export function withStubDrivers(found0, found1, fn) {
  const saved = {
    d0: net.netDrivers[0],
    d1: net.netDrivers[1],
    numdrivers: netState.netNumDrivers,
    listening: netState.listening,
    hostport: netState.netHostPort,
    defaultport: netState.defaultNetHostPort,
  };
  const s0 = stubDriver("stub0", found0);
  const s1 = stubDriver("stub1", found1);
  net.netDrivers[0] = s0.driver;
  net.netDrivers[1] = s1.driver;
  netState.netNumDrivers = 2;
  cmd.cbufInit();
  printed.length = 0;
  try {
    fn(s0, s1);
  } finally {
    // Let a search a failed test left behind run out, so its poll procedures
    // leave the list before the next test schedules them again.
    for (let i = 0; i < 3; i++) {
      clock.now += 5;
      netPoll();
    }
    net.netDrivers[0] = saved.d0;
    net.netDrivers[1] = saved.d1;
    netState.netNumDrivers = saved.numdrivers;
    netState.listening = saved.listening;
    netState.netHostPort = saved.hostport;
    netState.defaultNetHostPort = saved.defaultport;
    netState.hostCacheCount = 0;
    netState.slistInProgress = false;
    netState.slistSilent = false;
    netState.slistLocal = true;
    cmd.cbufInit();
  }
}

export function run(line) {
  cmd.cmdExecuteString(line, cmd_state.srcCommand);
}

/** Steps the fake clock through netPoll until the slist has finished. */
export function pollUntilDone() {
  for (let i = 0; i < 40 && netState.slistInProgress === true; i++) {
    clock.now += 0.1;
    netPoll();
  }
  assertEqual(netState.slistInProgress, false, "slist finished");
}
