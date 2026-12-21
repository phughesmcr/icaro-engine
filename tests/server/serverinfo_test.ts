// serverinfo.ts: the server's serverinfo string, what its clients are sent
// of it, and its `serverinfo` command, in a server-only realm
// (support/server_realm.ts).

import { assert, assertEquals } from "@std/assert";
import { changeLevel, serverRealm, step } from "../support/server_realm.ts";
import { serverPeer } from "../support/net_driver.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { cmdExecuteString } from "../../src/console/cmd.ts";
import { srcClient } from "../../src/console/cmd_state.ts";
import {
  cvarFindVar,
  cvarSet,
  cvarVariableString,
} from "../../src/console/cvar.ts";
import { infoGetKey } from "../../src/console/info_string.ts";
import { szClear } from "../../src/net/sizebuf.ts";
import { svs } from "../../src/server/state.ts";
import { SERVERINFO_CVARS } from "../../src/sim/serverinfo.ts";

await serverRealm({ argv: ["-listen", "4"], map: GD_BASE_MAPS.hub });
const peer = await serverPeer("serverinfo");
peer.connect();

/** The client's reliable message so far, as text, and then it is cleared */
function takeMessage(): string {
  const msg = peer.client.message;
  const text = String.fromCharCode(...msg.data.subarray(0, msg.cursize));
  szClear(msg);
  return text;
}

Deno.test("every serverinfo cvar is registered, and in the serverinfo", () => {
  for (const name of SERVERINFO_CVARS) {
    const variable = cvarFindVar(name);
    assert(variable !== null, name + " is registered by svHostInit");
    assertEquals(infoGetKey(svs.serverinfo, name), variable.string, name);
  }
});

Deno.test("a change is sent to the clients as //svi, not a private key", () => {
  takeMessage();
  cmdExecuteString("serverinfo dq 1");
  assertEquals(takeMessage(), '\x09//svi "dq" "1"\n\0');
  cmdExecuteString("serverinfo dq 1");
  assertEquals(takeMessage(), "", "no change, nothing sent");
  cmdExecuteString("serverinfo _secret 1");
  assertEquals(takeMessage(), "", "a _ key is private");
  assertEquals(infoGetKey(svs.serverinfo, "_secret"), "1", "and kept");
  cmdExecuteString("serverinfo *csprogs 1");
  assertEquals(infoGetKey(svs.serverinfo, "*csprogs"), "", "a * key");

  const old = cvarVariableString("timelimit");
  try {
    cmdExecuteString("serverinfo timelimit 15");
    assertEquals(cvarVariableString("timelimit"), "15", "sets the cvar");
    assert(takeMessage().includes('//svi "timelimit" "15"\n'));
    cvarSet("timelimit", "20");
    assert(takeMessage().includes('//svi "timelimit" "20"\n'), "any change");
  } finally {
    cvarSet("timelimit", old);
  }
});

Deno.test("a client's serverinfo prints the keys to it", () => {
  takeMessage();
  cmdExecuteString("serverinfo", srcClient, { client: peer.client });
  const text = takeMessage();
  assert(text.includes("\x08                  dq: 1\n\0"), text);
  assert(text.includes("             _secret: 1\n"), "private keys too");
});

Deno.test("the serverinfo message brings the whole serverinfo", () => {
  peer.reliable.length = 0;
  changeLevel(GD_BASE_MAPS.next);
  step(2);
  const sent = (peer.reliable as Uint8Array[])
    .map((bytes) => String.fromCharCode(...bytes)).join("");
  const line = '\x09//fullserverinfo "' + svs.serverinfo + '"\n\0';
  assert(sent.includes(line), "fullserverinfo in " + JSON.stringify(sent));
  assert(svs.serverinfo.includes("\\dq\\1"), "kept across the level change");
});
