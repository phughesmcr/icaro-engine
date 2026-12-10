// The server's SV_ParseClientCommand hook (sv_user.ts, after Ironwail) and the
// autocvar_ globals of both VMs (pr_edict.ts). The progs are built by
// synthetic_progs.js.

import { assertEqual } from "../../support/assert.js";
import * as common from "../../../src/core/common/common.ts";
import {
  ev_field,
  ev_float,
  ev_function,
  ev_string,
  OP_ADD_F,
  OP_DONE,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STORE_S,
} from "../../../src/core/progs/pr_comp.ts";
import {
  prAllocEdicts,
  prEnableAutocvars,
  prLoadClientProgs,
  prLoadProgs,
} from "../../../src/core/progs/pr_edict.ts";
import {
  EDICT_NUM,
  EDICT_TO_PROG,
  prGetString,
  prProfile,
} from "../../../src/core/progs/progs.ts";
import {
  clQcvm,
  prClearProgs,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "../../../src/core/progs/progs_state.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarRestoreServerChanges,
  cvarSet,
  cvarSetValue,
} from "../../../src/core/console/cvar.ts";
import { Cvar } from "../../../src/core/console/cvar_registry.ts";
import { cmdState } from "../../../src/core/console/cmd_state.ts";
import { pr_checkextension } from "../../../src/core/progs/pr_builtins.ts";
import { host_state } from "../../../src/core/host/host_state.ts";
import { msgState } from "../../../src/core/common/msg_state.ts";
import * as net from "../../../src/core/net/net.ts";
import * as net_framing from "../../../src/platform/net/net_framing.ts";
import * as net_loop from "../../../src/core/net/net_loop.ts";
import { clc_stringcmd } from "../../../src/core/common/protocol_defs.ts";
import { svReadClientMessage } from "../../../src/core/server/sv_user.ts";
import { SV_TestState } from "../../support/sv_test_state.js";
import { ProgsWriter } from "../../support/synthetic_progs.js";

const CRC = 5927;
const ENTITYFIELDS = 128;
const SELF = 28; // progdefs.h globalvars_t
const TIME = 31;

common.conSetPrintFunctions(() => {}, () => {});

/** Loads a server progs for body, with four edicts, and puts back the rest */
function withServerProgs(data, body) {
  const saved = {
    sv: server_context.sv,
    crc: prProfile.headerCrc,
  };
  try {
    prProfile.headerCrc = CRC;
    prLoadProgs(data);
    server_context.sv = {
      edicts: prAllocEdicts(4, ENTITYFIELDS),
      numEdicts: 4,
      maxEdicts: 4,
      state: 1,
    };
    body();
  } finally {
    prSwitchQCVM(null);
    prClearProgs(clQcvm);
    server_context.sv = saved.sv;
    prProfile.headerCrc = saved.crc;
  }
}

/** A progs whose SV_ParseClientCommand records its parm, self, time and runs */
function hookProgs() {
  const p = new ProgsWriter();
  const out = {
    command: p.global("command", ev_string),
    self: p.global("caller"),
    time: p.global("when", ev_float),
    runs: p.global("runs", ev_float),
  };
  const one = p.float(1);
  p.function("SV_ParseClientCommand", { parms: 1 }, ([s]) => [
    [OP_STORE_S, s, out.command],
    [OP_STORE_ENT, SELF, out.self],
    [OP_STORE_F, TIME, out.time],
    [OP_ADD_F, out.runs, one, out.runs],
    [OP_DONE],
  ]);
  return { data: p.build({ crc: CRC, entityfields: ENTITYFIELDS }), out };
}

/** svReadClientMessage over one clc_stringcmd from a loopback client */
function sendCommand(command) {
  const saved = {
    data: net_framing.net_message.data,
    maxsize: net_framing.net_message.maxsize,
    cursize: net_framing.net_message.cursize,
    common: msgState.net_message,
    driver: net.net_drivers[0],
  };
  const sock = {
    driver: 0,
    disconnected: false,
    driverdata: null,
    receiveMessage: new Uint8Array(net_loop.LOOP_QUEUE_BYTES),
    receiveMessageLength: 0,
  };
  const outgoing = {
    data: new Uint8Array(net_framing.NET_MAXMESSAGE),
    maxsize: net_framing.NET_MAXMESSAGE,
    cursize: 0,
    allowoverflow: false,
    overflowed: false,
  };
  common.msgWriteByte(outgoing, clc_stringcmd);
  common.msgWriteString(outgoing, command);
  net_loop.Loop_SendMessage({ driverdata: sock }, outgoing);
  const client = {
    active: true,
    netconnection: sock,
    privileged: false,
    edict: EDICT_NUM(1),
  };
  // host_client is null outside a client's command
  const restoreServer = SV_TestState({ client: null, sv: { time: 12.5 } });
  try {
    net.net_drivers[0] = { QGetMessage: net_loop.Loop_GetMessage };
    msgState.net_message = net_framing.net_message;
    net_framing.net_message.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
    net_framing.net_message.maxsize = net_framing.NET_MAXMESSAGE;
    common.szClear(net_framing.net_message);
    assertEqual(svReadClientMessage(client), true, `${command}: read`);
    assertEqual(host_state.host_client, null, `${command}: host_client after`);
  } finally {
    net.net_drivers[0] = saved.driver;
    net_framing.net_message.data = saved.data;
    net_framing.net_message.maxsize = saved.maxsize;
    net_framing.net_message.cursize = saved.cursize;
    msgState.net_message = saved.common;
    restoreServer();
  }
}

Deno.test("SV_ParseClientCommand gets a client's commands", () => {
  const progs = hookProgs();
  withServerProgs(progs.data, () => {
    const command = () => prGetString(qcvm.prGlobalsInt[progs.out.command]);
    const runs = () => qcvm.prGlobalsFloat[progs.out.runs];

    // a command the engine would refuse reaches the progs too
    sendCommand("csqc_ping 1");
    assertEqual(runs(), 1, "ran");
    assertEqual(command(), "csqc_ping 1", "the whole command");
    assertEqual(
      qcvm.prGlobalsInt[progs.out.self],
      EDICT_TO_PROG(EDICT_NUM(1)),
      "self is the client's edict",
    );
    assertEqual(qcvm.prGlobalsFloat[progs.out.time], 12.5, "time");

    // longer than a temp string, and then shorter again
    const long = "say " + "x".repeat(1500);
    sendCommand(long);
    assertEqual(command(), long, "a long command isn't cut");
    sendCommand("god");
    assertEqual(command(), "god", "the next command replaces it");
    assertEqual(runs(), 3, "ran for each");
  });
});

Deno.test("spawn, begin and prespawn stay the engine's", () => {
  const progs = hookProgs();
  withServerProgs(progs.data, () => {
    for (const s of ["spawn", "SPAWN 1", "begin", "Begin", "prespawn"]) {
      sendCommand(s);
    }
    assertEqual(qcvm.prGlobalsFloat[progs.out.runs], 0, "never ran");
  });
});

Deno.test("without pr_checkextension there is no hook", () => {
  const progs = hookProgs();
  const saved = pr_checkextension.value;
  pr_checkextension.value = 0;
  try {
    withServerProgs(progs.data, () => {
      sendCommand("csqc_ping");
      assertEqual(qcvm.prGlobalsFloat[progs.out.runs], 0, "never ran");
    });
  } finally {
    pr_checkextension.value = saved;
  }
});

/** A progs with autocvar_ globals named after the given cvars */
function autocvarProgs({ made, read, text }, value) {
  const p = new ProgsWriter();
  const out = {
    made: p.float(value),
    read: p.float(1),
    text: p.stringConstant("initial"),
  };
  p.globaldefs.push(
    { type: ev_float, ofs: out.made, name: p.string(`autocvar_${made}`) },
    { type: ev_float, ofs: out.read, name: p.string(`autocvar_${read}`) },
    { type: ev_string, ofs: out.text, name: p.string(`autocvar_${text}`) },
  );
  return { data: p.build({ crc: CRC, entityfields: ENTITYFIELDS }), out };
}

Deno.test("autocvar_ globals follow their cvars in both VMs", () => {
  const names = {
    made: "test_autocvar_made",
    read: "test_autocvar_read",
    text: "test_autocvar_text",
  };
  cvarRegisterVariable(new Cvar(names.read, "7"));
  const server = autocvarProgs(names, 3);
  const client = autocvarProgs(names, 99);

  withServerProgs(server.data, () => {
    const float = (name) => qcvm.prGlobalsFloat[server.out[name]];
    const text = () => prGetString(qcvm.prGlobalsInt[server.out.text]);
    const inClient = (fn) => {
      prSwitchQCVM(clQcvm);
      try {
        return fn();
      } finally {
        prSwitchQCVM(null);
      }
    };

    const made = cvarFindVar(names.made);
    assertEqual(
      made.string,
      "3.000000",
      "a missing cvar takes the global's value",
    );
    assertEqual(made.archive, false, "and is never saved");
    assertEqual(float("read"), 7, "an existing cvar sets the global");
    assertEqual(text(), "initial", "string");

    inClient(() => {
      assertEqual(
        prLoadClientProgs(client.data, "csprogs.dat"),
        true,
        "client load",
      );
      prEnableAutocvars();
      assertEqual(
        qcvm.prGlobalsFloat[client.out.made],
        3,
        "the server's cvar sets the client's global",
      );
    });

    cvarSet(names.made, "5");
    assertEqual(float("made"), 5, "server follows");
    assertEqual(
      clQcvm.prGlobalsFloat[client.out.made],
      5,
      "client follows",
    );

    // a change while the client's VM runs, as from its cvar_set
    inClient(() => {
      cvarSet(names.made, "6");
      assertEqual(qcvm, clQcvm, "the client's VM is still active");
    });
    assertEqual(qcvm, svQcvm, "the server's VM is active again");
    assertEqual(float("made"), 6, "server follows");

    // strings are rezoned: the table doesn't grow
    cvarSet(names.text, "second value");
    cvarSet(names.text, "third value!");
    const size = svQcvm.prStringsSize;
    for (let i = 0; i < 50; i++) {
      cvarSet(names.text, i % 2 === 0 ? "second value" : "third value!");
    }
    assertEqual(svQcvm.prStringsSize, size, "string table size");
    assertEqual(text(), "third value!", "string follows");
    inClient(() => {
      assertEqual(
        prGetString(qcvm.prGlobalsInt[client.out.text]),
        "third value!",
        "client string follows",
      );
    });

    // a server's temporary value, and its removal at disconnect
    cmdState.cmdServerText = true;
    try {
      cvarSet(names.read, "8");
    } finally {
      cmdState.cmdServerText = false;
    }
    assertEqual(float("read"), 8, "a server's value");
    cvarRestoreServerChanges();
    assertEqual(float("read"), 7, "restored");
  });
});

Deno.test("Cvar_SetValue writes numbers as Ironwail does", () => {
  const name = "test_setvalue";
  cvarRegisterVariable(new Cvar(name, "0"));
  const variable = cvarFindVar(name);
  for (
    const [value, string] of [
      [1, "1"],
      [-3, "-3"],
      [0.5, "0.5"],
      [1.25, "1.25"],
      [1 + 1e-12, "1"], // a float's 1
      [1.0000001, "1.0"],
    ]
  ) {
    cvarSetValue(name, value);
    assertEqual(variable.string, string, `${value}`);
  }
});

// Ironwail's PR_UglyValueString reads past the function table, and through a
// null fielddef; FTEQW prints a placeholder
Deno.test("an autocvar_ function or field global with a bad value loads in both VMs", () => {
  const p = new ProgsWriter();
  const fn = p.global("autocvar_test_autocvar_badfn", ev_function);
  const fld = p.global("autocvar_test_autocvar_badfld", ev_field);
  p.globals.push({ ofs: fn, int: 99 }, { ofs: fld, int: 12345 });
  const data = p.build({ crc: CRC, entityfields: ENTITYFIELDS });

  withServerProgs(data, () => {
    const made = (name) => cvarFindVar("test_autocvar_" + name).string;
    assertEqual(made("badfn"), "bad function 99", "function");
    assertEqual(made("badfld"), "bad field 12345", "field");
    assertEqual(qcvm.prGlobalsInt[fn], 99, "function global kept");
    assertEqual(qcvm.prGlobalsInt[fld], 12345, "field global kept");

    prSwitchQCVM(clQcvm);
    try {
      assertEqual(prLoadClientProgs(data, "csprogs.dat"), true, "client");
      prEnableAutocvars();
      assertEqual(qcvm.prGlobalsInt[fn], 99, "client function global");
    } finally {
      prSwitchQCVM(null);
    }
  });
});
