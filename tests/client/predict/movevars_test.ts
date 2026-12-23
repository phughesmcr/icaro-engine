// movevars.ts: the server's _movevars, read by the client.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../support/assert.ts";
import { svc_stufftext } from "../../../src/games/shared/protocol.ts";
import { SizeBuf, szClear } from "../../../src/net/sizebuf.ts";
import { svWriteMovevars } from "../../../src/server/signon.ts";
import {
  NQFIX_MAXVELOCITY_LENGTH,
  sv_gameplayfix_maxvelocitylength,
} from "../../../src/sim/phys_cvars.ts";
import {
  pm_bunnyspeedcap,
  sv_altnoclip,
} from "../../../src/sim/server_cvars.ts";
import { cmdExecuteString } from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { clInitPrediction } from "../../../src/client/predict/prediction.ts";
import { clientMovevars } from "../../../src/client/predict/movevars.ts";

// clInitPrediction registers _movevars
let initialised = false;

function init() {
  if (initialised) {
    return;
  }
  initialised = true;
  try {
    clInitPrediction();
  } catch (e) {
    // cvar / command registration may already have happened in this isolate
    void e;
  }
}

Deno.test("_movevars bounds a value too long to be finite", () => {
  init();
  const saved = { ...clientMovevars };
  const huge = "9".repeat(400);
  try {
    cmdExecuteString(
      `_movevars ${huge} 100 320 500 10 0.7 10 4 4 1 2 -${huge} 0`,
      srcCommand,
    );
    assertEqual(clientMovevars.gravity, 1e9, "gravity is bounded");
    assertEqual(clientMovevars.stopspeed, 100, "stopspeed");
    assertEqual(clientMovevars.edgefriction, 2, "edgefriction");
    assertEqual(clientMovevars.maxvelocity, -1e9, "maxvelocity is bounded");
    for (const [key, value] of Object.entries(clientMovevars)) {
      assert(Number.isFinite(value), `${key} is finite`);
    }
  } finally {
    Object.assign(clientMovevars, saved);
  }
});

// The server's _movevars, read by the client (clMovevarsF)
function stufftextOf(msg) {
  assert(
    msg.cursize > 0 && msg.data[0] === svc_stufftext,
    "expected a stufftext",
  );
  return new TextDecoder().decode(msg.data.subarray(1, msg.cursize - 1));
}

Deno.test("the client takes sv_altnoclip from _movevars, and an older server's leaves it alone", () => {
  init();
  const oldCvar = sv_altnoclip.value;
  const oldMovevar = clientMovevars.altnoclip;
  try {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;

    // signon_test.ts checks the server writes it as argument 13
    sv_altnoclip.value = 1;
    clientMovevars.altnoclip = 0;
    svWriteMovevars(msg);
    const text = stufftextOf(msg);
    const args = text.trim().split(" ");
    cmdExecuteString(text, srcCommand);
    assert(
      clientMovevars.altnoclip === 1,
      `client altnoclip ${clientMovevars.altnoclip}`,
    );

    // a 13-argument _movevars from an older server leaves it alone
    cmdExecuteString(args.slice(0, 13).join(" "), srcCommand);
    assert(clientMovevars.altnoclip === 1, "short _movevars changed altnoclip");

    szClear(msg);
    sv_altnoclip.value = 0;
    svWriteMovevars(msg);
    cmdExecuteString(stufftextOf(msg), srcCommand);
    assert(
      clientMovevars.altnoclip === 0,
      `client altnoclip ${clientMovevars.altnoclip}`,
    );
  } finally {
    sv_altnoclip.value = oldCvar;
    clientMovevars.altnoclip = oldMovevar;
  }
});

Deno.test("the client takes the sv_gameplayfix_* mask and pm_bunnyspeedcap from _movevars arguments 14 and 15, and a _movevars without it clears it", () => {
  init();
  const cvars = [
    [sv_gameplayfix_maxvelocitylength, NQFIX_MAXVELOCITY_LENGTH],
  ];
  const oldCvars = cvars.map(([cvar]) => cvar.value);
  const oldMask = clientMovevars.gameplayfix;
  const oldCap = [pm_bunnyspeedcap.value, clientMovevars.bunnyspeedcap];
  const send = () => {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    const text = stufftextOf(msg);
    cmdExecuteString(text, srcCommand);
    return text.trim().split(" ");
  };
  try {
    cvars.forEach(([cvar]) => cvar.value = 0);
    clientMovevars.gameplayfix = 7;
    clientMovevars.bunnyspeedcap = 3;
    const none = send();
    assert(none.length === 14, "all at default: the original 13 arguments");
    assert(clientMovevars.gameplayfix === 0, "all at default");
    assert(clientMovevars.bunnyspeedcap === 0, "all at default: no cap");

    // a server that sends no mask leaves none
    clientMovevars.gameplayfix = 7;
    clientMovevars.bunnyspeedcap = 3;
    cmdExecuteString(none.join(" ") + "\n", srcCommand);
    assert(
      clientMovevars.gameplayfix === 0,
      "a _movevars without it clears it",
    );
    assert(clientMovevars.bunnyspeedcap === 0, "and the cap");

    for (const [cvar, bit] of cvars) {
      cvar.value = 1;
      const args = send();
      assert(args[14] === String(bit), cvar.name + " sent");
      assert(clientMovevars.gameplayfix === bit, cvar.name + " read");
      cvar.value = 0;
    }

    cvars.forEach(([cvar]) => cvar.value = 0);
    pm_bunnyspeedcap.value = 1.5;
    const args = send();
    assert(args.length === 16, "pm_bunnyspeedcap alone sends both");
    assert(
      args[14] === "0" && args[15] === "1.5",
      args.slice(14).join(),
    );
    assert(clientMovevars.bunnyspeedcap === 1.5, "client read");
    pm_bunnyspeedcap.value = 0;
    send();
    assert(clientMovevars.bunnyspeedcap === 0, "cleared");
  } finally {
    cvars.forEach(([cvar], i) => cvar.value = oldCvars[i]);
    clientMovevars.gameplayfix = oldMask;
    [pm_bunnyspeedcap.value, clientMovevars.bunnyspeedcap] = oldCap;
  }
});

Deno.test("the client takes the water drag to predict from _movevars argument 16, and a _movevars without it clears it", async () => {
  init();
  const { sv_predict_waterdrag } = await import(
    "../../../src/sim/server_cvars.ts"
  );
  const old = [sv_predict_waterdrag.value, clientMovevars.waterdrag];
  const send = () => {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    cmdExecuteString(stufftextOf(msg), srcCommand);
  };
  try {
    sv_predict_waterdrag.value = 1;
    send();
    assert(
      clientMovevars.waterdrag === 0.8,
      "read: " + clientMovevars.waterdrag,
    );
    sv_predict_waterdrag.value = 0;
    send();
    assert(clientMovevars.waterdrag === 0, "cleared");
  } finally {
    [sv_predict_waterdrag.value, clientMovevars.waterdrag] = old;
  }
});

Deno.test("the client takes programmove from _movevars argument 17, and a _movevars without it clears it", async () => {
  init();
  const { prExtfuncs } = await import("../../../src/vm/progs_init.ts");
  const old = [prExtfuncs.SV_RunClientCommand, clientMovevars.programmove];
  const send = () => {
    const msg = new SizeBuf();
    msg.data = new Uint8Array(256);
    msg.maxsize = 256;
    svWriteMovevars(msg);
    cmdExecuteString(stufftextOf(msg), srcCommand);
  };
  try {
    prExtfuncs.SV_RunClientCommand = 1;
    send();
    assert(clientMovevars.programmove === 1, "read");
    prExtfuncs.SV_RunClientCommand = 0;
    send();
    assert(clientMovevars.programmove === 0, "cleared");
  } finally {
    [prExtfuncs.SV_RunClientCommand, clientMovevars.programmove] = old;
  }
});
