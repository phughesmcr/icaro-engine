// svc_stufftext from a remote host is untrusted: only the allowlisted commands
// in cmd.ts run, never a bind, alias, exec, connect or file write, and the
// cvars it changes are not saved. Text from the player's own local server (a
// loopback client of an active server) runs as in id's C. The engine runs
// headless (apps/headless/host.ts), so the commands are the real ones.

import { keyState } from "../../../src/console/keys/key_state.ts";
import { assert, assertExists } from "../../support/assert.ts";
import { makeSocket } from "../../support/make_socket.ts";
import { required } from "../../support/required.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { clParseServerMessage } from "../../../src/client/net/parse/message.ts";
import {
  clClearStuffText,
  clParseStuffText,
  clStuffTextIsLocal,
} from "../../../src/client/net/parse/stufftext.ts";
import { clDisconnect } from "../../../src/client/connection.ts";
import { cl, cls, CSHIFT_BONUS } from "../../../src/client/session.ts";
import {
  cbufAddText,
  cbufExecute,
  cmdAddCommand,
  cmdArgv,
  cmdExecuteString,
} from "../../../src/console/cmd.ts";
import { msgWriteByte, msgWriteString } from "../../../src/net/msg_write.ts";
import { szClear } from "../../../src/net/sizebuf.ts";
import { netMessage } from "../../../src/net/framing.ts";
import { svc_stufftext } from "../../../src/games/shared/protocol.ts";
import { cvarFindVar, cvarWriteVariables } from "../../../src/console/cvar.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { hostWriteConfiguration } from "../../../src/host/startup.ts";
import { K_F11, K_F12 } from "../../../src/platform/key_codes.ts";
import { inAttack } from "../../../src/client/input.ts";
import { fogGetState } from "../../../src/render/frontend/fog.ts";
import { localServer, setLocalServer } from "../../../src/host/local_server.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { cmdState, srcCommand } from "../../../src/console/cmd_state.ts";

// hostInit runs once per process; the tests share this host and run in order
await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

function aliasExists(name: string): boolean {
  for (const a of cmdState.cmdAlias.values()) {
    if (a.name.toLowerCase() === name) return true;
  }
  return false;
}

function storageSnapshot() {
  const out: Record<string, string | null> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = required(localStorage.key(i));
    out[key] = localStorage.getItem(key);
  }
  return JSON.stringify(out, Object.keys(out).sort());
}

// Runs fn with the client on a remote connection: any socket but the
// loopback one. Nothing here runs a frame, so the fake socket is never used.
function asRemote(fn: () => void) {
  const saved = cls.netcon;
  cls.netcon = makeSocket({ address: "wss://host.example/room" });
  try {
    fn();
  } finally {
    cls.netcon = saved;
  }
}

// Stuffs each message in turn and runs the command buffer, collecting the
// console lines (developer 1 shows the refusals)
function stuff(...messages: string[]): string {
  const lines: string[] = [];
  cmdExecuteString("developer 1", srcCommand);
  conSetAgentHook((txt) => lines.push(txt));
  try {
    for (const m of messages) clParseStuffText(m);
    cbufExecute();
  } finally {
    conSetAgentHook(null);
    cmdExecuteString("developer 0", srcCommand);
  }
  return lines.join("");
}

Deno.test("stufftext: the player's own server is local and fully trusted", () => {
  assert(clStuffTextIsLocal() === true, "a loopback game is local");
  clClearStuffText();
  try {
    stuff('bind F12 "impulse 9"\nalias stufftest_local "echo x"\n');
    assert(keyState.keybindings[K_F12] === "impulse 9", "local bind ran");
    assert(aliasExists("stufftest_local") === true, "local alias ran");
  } finally {
    cmdExecuteString("unbind F12", srcCommand);
    cmdExecuteString("unalias stufftest_local", srcCommand);
  }
});

// Records the arguments of each "stufftest" command cbufExecute runs
const stuffed: string[] = [];
cmdAddCommand("stufftest", () => stuffed.push(cmdArgv(1)));

Deno.test("stufftext runs a command split across messages only once whole", () => {
  stuffed.length = 0;
  clClearStuffText();

  clParseStuffText("stufftest ab");
  cbufExecute();
  assert(stuffed.length === 0, "half a command is held back");

  clParseStuffText("cd\nstufftest e");
  cbufExecute();
  assert(
    stuffed.join(",") === "abcd",
    "the completed line runs, the next fragment waits: " + stuffed,
  );

  clClearStuffText(); // clClearState: a new server starts clean
  clParseStuffText("stufftest f\n");
  cbufExecute();
  assert(stuffed.join(",") === "abcd,f", "cleared fragment is dropped");
});

Deno.test("a short message flushes stufftext that never sends a newline", () => {
  stuffed.length = 0;
  clClearStuffText();

  const saved = {
    data: netMessage.data,
    maxsize: netMessage.maxsize,
    cursize: netMessage.cursize,
  };
  try {
    netMessage.data = new Uint8Array(1024);
    netMessage.maxsize = 1024;
    szClear(netMessage);
    msgWriteByte(netMessage, svc_stufftext);
    msgWriteString(netMessage, "stufftest g");
    clParseServerMessage();
  } finally {
    Object.assign(netMessage, saved);
  }

  cbufExecute();
  assert(stuffed.join(",") === "g", "flushed at the end of the message");
});

Deno.test("stufftext: demos and remote hosts are not local", () => {
  asRemote(() => assert(clStuffTextIsLocal() === false, "remote socket"));
  cls.demoplayback = true;
  try {
    assert(clStuffTextIsLocal() === false, "demo playback");
  } finally {
    cls.demoplayback = false;
  }
  const server = localServer();
  setLocalServer({ ...server, active: false });
  try {
    assert(clStuffTextIsLocal() === false, "loopback with no server");
  } finally {
    setLocalServer(server);
  }
});

Deno.test("stufftext: a remote host can't bind, alias, exec, connect or write a file", () => {
  const before = storageSnapshot();
  const netcon = cls.netcon;
  const binding = keyState.keybindings[K_F11];
  let out = "";
  asRemote(() => {
    clClearStuffText();
    out = stuff(
      'bind F11 "quit"\n',
      "alias stufftest_evil quit\n",
      "exec quake.rc\n",
      'connect "wss://evil.example/x"\n',
      "save stufftest\n",
      "record stufftest\n",
      "screenshot\n",
      "stuffcmds\n",
      "unbindall\n",
      "cmd say hi\n",
    );
  });

  assert(keyState.keybindings[K_F11] === binding, "F11 was rebound");
  assert(aliasExists("stufftest_evil") === false, "alias was made");
  assert(cls.netcon === netcon, "the client connected elsewhere");
  assert(storageSnapshot() === before, "something was written to storage");
  for (
    const cmd of [
      "bind",
      "alias",
      "exec",
      "connect",
      "save",
      "record",
      "screenshot",
      "stuffcmds",
      "unbindall",
      "cmd",
    ]
  ) {
    assert(
      out.includes("Server tried to " + cmd),
      "no refusal line for " + cmd + " in:\n" + out,
    );
  }
});

Deno.test("stufftext: a remote host can't slip a command past the allowlist", () => {
  const binding = keyState.keybindings[K_F11];
  asRemote(() => {
    clClearStuffText();
    stuff(
      "bf;bind F11 quit\n", // a second command on an allowed line
      "bf;bf;bind F11 quit\n",
      '"bind" F11 quit\n', // quoted name
      "BIND F11 quit\n", // case
      "/* x */bind F11 quit\n", // a comment comParse skips
      " \tbind F11 quit\n",
      "bf\nbind F11 quit\n",
      "bi", // split across messages
      "nd F11 quit\n",
    );
  });
  assert(keyState.keybindings[K_F11] === binding, "F11 was rebound");

  // an allowed cvar name never reaches the player's alias of that name
  cmdExecuteString('alias r_skyfog "bind F11 quit"', srcCommand);
  try {
    asRemote(() => {
      clClearStuffText();
      stuff("r_skyfog 0.25\n");
    });
    assert(keyState.keybindings[K_F11] === binding, "the alias ran");
    assert(
      cvarFindVar("r_skyfog")?.string === "0.25",
      "the cvar was set instead",
    );
  } finally {
    cmdExecuteString("unalias r_skyfog", srcCommand);
  }

  // text left in the buffer without its newline doesn't take the host's
  // line into an unmarked command
  cbufAddText(" ");
  asRemote(() => {
    clClearStuffText();
    stuff("bind F11 quit\n");
  });
  assert(
    keyState.keybindings[K_F11] === binding,
    "F11 was rebound after a blank",
  );

  // a quoted ';' doesn't split, and a line ending in ';' leaves its mark on
  // nothing but its own empty remainder: the player's next command runs
  let out = "";
  asRemote(() => {
    clClearStuffText();
    out = stuff(
      'sky "x;bind F11 quit"\n',
      "bf;\n",
      "gl_texturemode GL_NEAREST\n",
    );
  });
  assert(
    keyState.keybindings[K_F11] === binding,
    "a quoted ';' split the line",
  );
  assert(
    out.includes("Server tried to gl_texturemode"),
    "gl_texturemode, which a disconnect can't undo, ran",
  );
  try {
    cbufAddText('bind F12 "impulse 1"\n');
    cbufExecute();
    assert(
      keyState.keybindings[K_F12] === "impulse 1",
      "the player's bind was refused",
    );
  } finally {
    cmdExecuteString("unbind F12", srcCommand);
  }

  // a remote fragment is never completed by local text
  asRemote(() => {
    clClearStuffText();
    clParseStuffText("bind F11 qu");
  });
  stuff("it\n");
  assert(
    keyState.keybindings[K_F11] === binding,
    "a remote fragment ran as local",
  );
});

Deno.test("stufftext: allowed commands from a remote host still run", () => {
  cl.cshifts[CSHIFT_BONUS].percent = 0;
  inAttack.state = 1;
  asRemote(() => {
    clClearStuffText();
    stuff("bf\n", "-attack\n", "fog 0.5 0.1 0.2 0.3\n");
  });
  assert(cl.cshifts[CSHIFT_BONUS].percent === 50, "bf ran");
  assert((inAttack.state & 1) === 0, "-attack ran");
  assert(fogGetState().density === 0.5, "fog ran");
});

Deno.test("stufftext: a remote host's settings aren't saved and go on disconnect", () => {
  const top = required(cvarFindVar("topcolor"), "topcolor");
  const bottom = required(cvarFindVar("bottomcolor"), "bottomcolor");
  const viewsize = required(cvarFindVar("viewsize"), "viewsize");
  const skyfog = required(cvarFindVar("r_skyfog"), "r_skyfog");
  cmdExecuteString("color 1 2", srcCommand); // the player's own
  cmdExecuteString("viewsize 100", srcCommand);
  cmdExecuteString("r_skyfog 0.5", srcCommand);
  assert(
    localStorage.getItem("quake_cvar_topcolor") === "1" &&
      localStorage.getItem("quake_cvar_bottomcolor") === "2",
    "the player's colour is saved",
  );

  asRemote(() => {
    clClearStuffText();
    stuff("color 4 5\n", "sizedown\n", "r_skyfog 0.1\n");
  });
  assert(
    top.string === "4" && bottom.string === "5",
    "the host's colour is used",
  );
  assert(viewsize.value === 90, "sizedown ran");
  asRemote(() => {
    clClearStuffText();
    stuff("topcolor 9\n", "_cl_color 146\n");
  });
  assert(
    top.string === "4" && bottom.string === "5",
    "a remote host set the colour cvars or _cl_color",
  );
  assert(skyfog.string === "0.1", "r_skyfog ran");
  assert(
    localStorage.getItem("quake_cvar_topcolor") === "1" &&
      localStorage.getItem("quake_cvar_bottomcolor") === "2",
    "the host's colour reached localStorage",
  );
  const vars = cvarWriteVariables();
  assert(
    vars.includes('topcolor "1"') && vars.includes('bottomcolor "2"'),
    "Cvar_WriteVariables wrote the host's colour",
  );
  assert(
    vars.includes('viewsize "100"'),
    "Cvar_WriteVariables wrote the host's viewsize",
  );
  hostWriteConfiguration();
  const config = required(localStorage.getItem("quake_config"), "the config");
  assert(
    config.includes('topcolor "1"') && config.includes('bottomcolor "2"') &&
      config.includes('viewsize "100"'),
    "the saved config has the host's values",
  );

  // the player's own change afterwards is saved as usual
  cmdExecuteString("viewsize 110", srcCommand);
  assert(
    cvarWriteVariables().includes('viewsize "110"'),
    "the player's viewsize isn't saved",
  );

  clDisconnect();
  assert(
    top.string === "1" && bottom.string === "2",
    "colour not restored on disconnect",
  );
  assert(viewsize.value === 110, "the player's own viewsize was undone");
  assert(skyfog.string === "0.5", "r_skyfog not restored on disconnect");
});
