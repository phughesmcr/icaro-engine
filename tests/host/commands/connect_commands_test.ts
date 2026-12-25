// host/commands/connect_commands.ts: reconnect.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { fakeLocalServerLink } from "../../support/host_fakes.ts";
import "../../support/host_commands_client.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const client = await import("../../../src/client/session.ts");
const { clientHostState } = await import("../../../src/host/client_port.ts");
const { localServer, setLocalServerLink } = await import(
  "../../../src/host/local_server.ts"
);
const { hostServerCmds } = await import(
  "../../../src/host/commands/deps.ts"
);

/**
 * Runs body with the calls a reconnect makes recorded in order: "signon" (it
 * waits for a level), "connect" (clReconnect) and "server" (svReconnect).
 */
function recordCalls(body: (calls: string[]) => void): void {
  const calls: string[] = [];
  const host = clientHostState.host;
  assertExists(host);
  const { reconnect } = hostServerCmds;
  clientHostState.host = {
    ...host,
    cls: client.cls,
    clClearSignons: () => calls.push("signon"),
    clReconnect: () => calls.push("connect"),
  };
  hostServerCmds.reconnect = () => calls.push("server");
  try {
    body(calls);
  } finally {
    clientHostState.host = host;
    hostServerCmds.reconnect = reconnect;
    setLocalServerLink(null, null);
  }
}

Deno.test("reconnect does nothing during demo playback (Baker, QuakeSpasm/Ironwail)", () => {
  const old = {
    demoplayback: client.cls.demoplayback,
    signon: client.cls.signon,
  };
  try {
    client.cls.demoplayback = true;
    client.cls.signon = 2;
    cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);
    assertEqual(client.cls.signon, 2, "signon kept");
  } finally {
    client.cls.demoplayback = old.demoplayback;
    client.cls.signon = old.signon;
  }
});

Deno.test("reconnect: the player's connects again, a remote server's only waits", () => {
  recordCalls((calls) => {
    setLocalServerLink({ ...localServer(), active: false }, null);

    cmd.cbufAddText("reconnect\n");
    cmd.cbufExecute();
    assertEqual(calls.join(), "connect", "typed");

    // svc_stufftext, however often, and a CSQC program's localcmd
    calls.length = 0;
    cmd.cbufAddServerText("reconnect\nreconnect;reconnect\n");
    cmd.cbufAddUntrustedQCText("reconnect\n");
    cmd.cbufExecute();
    assertEqual(calls.join(), "signon,signon,signon,signon", "the server's");

    // the player's, queued behind the server's
    calls.length = 0;
    cmd.cbufAddServerText("reconnect\n");
    cmd.cbufAddText("reconnect\n");
    cmd.cbufExecute();
    assertEqual(calls.join(), "signon,connect", "both");
  });
});

Deno.test("reconnect: a local game isn't left, nor one a Worker is loading", () => {
  recordCalls((calls) => {
    const view = { ...localServer(), active: true };
    setLocalServerLink(view, null);
    cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);
    assertEqual(calls.join(), "signon,server", "a running game");

    calls.length = 0;
    const link = {
      ...fakeLocalServerLink({ command: () => calls.push("forward") }),
      spawning: true,
    };
    view.active = false;
    setLocalServerLink(view, link);
    cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);
    assertEqual(calls.join(), "signon", "a loading one");

    calls.length = 0;
    link.spawning = false;
    cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);
    assertEqual(calls.join(), "connect", "none");
  });
});

Deno.test("reconnect does nothing to connect during demo playback", () => {
  recordCalls((calls) => {
    setLocalServerLink({ ...localServer(), active: false }, null);
    const { demoplayback } = client.cls;
    client.cls.demoplayback = true;
    try {
      cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);
    } finally {
      client.cls.demoplayback = demoplayback;
    }
    assertEqual(calls.join(), "", "calls");
  });
});
