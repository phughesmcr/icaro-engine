// host/commands/connect_commands.ts: reconnect.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import "../../support/host_commands_client.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const client = await import("../../../src/client/session.ts");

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
