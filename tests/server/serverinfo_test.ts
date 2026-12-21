// serverinfo.ts: the server's serverinfo string, what its clients are sent
// of it, and its `serverinfo` command, in a server-only realm
// (support/server_realm.ts).

import { assert, assertEquals } from "@std/assert";
import { changeLevel, serverRealm, step } from "../support/server_realm.ts";
import { captureOutput, serverPeer } from "../support/net_driver.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { cmdExecuteString } from "../../src/console/cmd.ts";
import { srcClient } from "../../src/console/cmd_state.ts";
import {
  cvarFindVar,
  cvarSet,
  cvarVariableString,
} from "../../src/console/cvar.ts";
import { infoGetKey } from "../../src/console/info_string.ts";
import { msgWriteByte, msgWriteString } from "../../src/net/msg_write.ts";
import { SizeBuf, szClear } from "../../src/net/sizebuf.ts";
import { clc_stringcmd } from "../../src/net/protocol/protocol_defs.ts";
import {
  svUpdateServerinfo,
  svWriteFullServerinfo,
} from "../../src/server/serverinfo.ts";
import { svs } from "../../src/server/state.ts";
import {
  SERVERINFO_CVARS,
  SV_SERVERINFO_SIZE,
} from "../../src/sim/serverinfo.ts";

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

Deno.test("a client's serverinfo with a key and value changes nothing", () => {
  takeMessage();
  peer.reliable.length = 0;
  const before = svs.serverinfo;
  const cmd = new SizeBuf({ size: 64 });
  msgWriteByte(cmd, clc_stringcmd);
  msgWriteString(cmd, "serverinfo dq 9");
  peer.queue.push(cmd.data.slice(0, cmd.cursize));
  step(1);
  const sent = (peer.reliable as Uint8Array[])
    .map((bytes) => String.fromCharCode(...bytes)).join("") + takeMessage();
  assert(sent.includes("                  dq: 1\n"), "it prints: " + sent);
  assert(sent.includes("//svi") === false, "nothing sent: " + sent);
  assertEquals(svs.serverinfo, before);
});

Deno.test("serverinfo is kept to what one stuffed line carries", async () => {
  takeMessage();
  const before = svs.serverinfo;
  // the longest value of a new key "pad": 979 characters of serverinfo
  const most = SV_SERVERINFO_SIZE - 2 - before.length - 2 - "pad".length;
  try {
    const { output } = await captureOutput(() =>
      svUpdateServerinfo("pad", "p".repeat(most + 1))
    );
    assert(output.includes("Info_SetKey(pad): length exceeds max"), output);
    assertEquals(svs.serverinfo, before, "one past the cap is refused");

    svUpdateServerinfo("pad", "p".repeat(most));
    assertEquals(svs.serverinfo.length, 979, "at the cap");
    const msg = new SizeBuf({ size: 2048 });
    svWriteFullServerinfo(msg);
    // svc_stufftext, the line, and its 0
    assertEquals(msg.cursize, 1 + 999 + 1, "a 999-byte line");
  } finally {
    svUpdateServerinfo("pad", "");
  }
  assertEquals(svs.serverinfo, before);
});

Deno.test("a quote or line break in serverinfo is refused", async () => {
  const oldHostname = cvarVariableString("hostname");
  try {
    takeMessage();
    for (const value of ['a"b', "a\nb", "a\rb"]) {
      const { output } = await captureOutput(() =>
        svUpdateServerinfo("dq", value)
      );
      assert(output.includes("Info_SetKey(dq): invalid key/value"), output);
      assertEquals(infoGetKey(svs.serverinfo, "dq"), "", "removed");
      svUpdateServerinfo("dq", "1");
    }
    assertEquals(
      takeMessage(),
      '\x09//svi "dq" ""\n\0\x09//svi "dq" "1"\n\0'.repeat(3),
      "the clients lose the key",
    );

    const before = svs.serverinfo;
    svUpdateServerinfo('d"q', "1");
    svUpdateServerinfo("d\nq", "1");
    assertEquals(svs.serverinfo, before, "a bad key is refused");
    assertEquals(takeMessage(), "", "and not sent");

    cvarSet("hostname", 'x"y');
    assertEquals(infoGetKey(svs.serverinfo, "hostname"), "", "a cvar's too");
    assertEquals(takeMessage(), '\x09//svi "hostname" ""\n\0');
  } finally {
    cvarSet("hostname", oldHostname);
    svUpdateServerinfo("dq", "1");
  }
  assertEquals(infoGetKey(svs.serverinfo, "hostname"), oldHostname);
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
