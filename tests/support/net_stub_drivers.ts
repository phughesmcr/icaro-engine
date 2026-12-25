// Stub net drivers, a fake clock and the captured console for the net command
// and driver tests. Importing it runs netInit with no remote transport, which
// registers the net commands once per process.

import type { NetDriver } from "../../src/net/framing.ts";
import { fakeNetDriver } from "./fake_net_driver.ts";
import { stubGlobal } from "./stub_global.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const net = await import("../../src/net/socket.ts");
const { netInit } = await import("../../src/net/driver.ts");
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

export const printed: string[] = [];

common.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

export const clock = { now: 1000 };

sys.sysSetClockOverride(() => clock.now);

{
  // netInit sees no remote transport; restored afterwards
  using _ws = stubGlobal("WebSocket", undefined);
  using _rtc = stubGlobal("RTCPeerConnection", undefined);
  netInit();
}

interface StubDriver {
  /** Each listen call, as ["listen", state] */
  calls: [name: string, state: boolean][];
  driver: NetDriver;
}

/** A driver that records the calls the listen loop makes. */
function stubDriver(name: string): StubDriver {
  const calls: StubDriver["calls"] = [];
  return {
    calls,
    driver: fakeNetDriver({
      name,
      listen(state) {
        calls.push(["listen", state]);
      },
    }),
  };
}

/** Runs fn with stub drivers in slots 0 and 1, then restores the slots. */
export function withStubDrivers(
  fn: (s0: StubDriver, s1: StubDriver) => void,
): void {
  const saved = {
    d0: net.netDrivers[0],
    d1: net.netDrivers[1],
    numdrivers: netState.netNumDrivers,
    listening: netState.listening,
    hostport: netState.netHostPort,
    defaultport: netState.defaultNetHostPort,
  };
  const s0 = stubDriver("stub0");
  const s1 = stubDriver("stub1");
  net.netDrivers[0] = s0.driver;
  net.netDrivers[1] = s1.driver;
  netState.netNumDrivers = 2;
  cmd.cbufInit();
  printed.length = 0;
  try {
    fn(s0, s1);
  } finally {
    net.netDrivers[0] = saved.d0;
    net.netDrivers[1] = saved.d1;
    netState.netNumDrivers = saved.numdrivers;
    netState.listening = saved.listening;
    netState.netHostPort = saved.hostport;
    netState.defaultNetHostPort = saved.defaultport;
    cmd.cbufInit();
  }
}

export function run(line: string): void {
  cmd.cmdExecuteString(line, cmd_state.srcCommand);
}
