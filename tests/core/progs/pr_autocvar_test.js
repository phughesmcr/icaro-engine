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
  PR_AllocEdicts,
  PR_EnableAutocvars,
  PR_LoadClientProgs,
  PR_LoadProgs,
} from "../../../src/core/progs/pr_edict.ts";
import {
  EDICT_NUM,
  EDICT_TO_PROG,
  PR_GetString,
  pr_profile,
} from "../../../src/core/progs/progs.ts";
import {
  cl_qcvm,
  PR_ClearProgs,
  PR_SwitchQCVM,
  qcvm,
  sv_qcvm,
} from "../../../src/core/progs/progs_state.ts";
import { server_context } from "../../../src/core/host/server_context.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_RestoreServerChanges,
  Cvar_Set,
  Cvar_SetValue,
  cvar_t,
} from "../../../src/core/console/cvar.ts";
import { cmd_state } from "../../../src/core/console/cmd_state.ts";
import { pr_checkextension } from "../../../src/core/progs/pr_builtins.ts";
import { host_state } from "../../../src/core/host/host_state.ts";
import { msg_state } from "../../../src/core/common/msg_state.ts";
import * as net from "../../../src/core/net/net.ts";
import * as net_loop from "../../../src/core/net/net_loop.ts";
import { clc_stringcmd } from "../../../src/core/common/protocol_defs.ts";
import { SV_ReadClientMessage } from "../../../src/core/server/sv_user.ts";
import { SV_TestState } from "../../support/sv_test_state.js";
import { ProgsWriter } from "../../support/synthetic_progs.js";

const CRC = 5927;
const ENTITYFIELDS = 128;
const SELF = 28; // progdefs.h globalvars_t
const TIME = 31;

common.Con_SetPrintFunctions(() => {}, () => {});

/** Loads a server progs for body, with four edicts, and puts back the rest */
function withServerProgs(data, body) {
  const saved = {
    sv: server_context.sv,
    crc: pr_profile.headerCrc,
  };
  try {
    pr_profile.headerCrc = CRC;
    PR_LoadProgs(data);
    server_context.sv = {
      edicts: PR_AllocEdicts(4, ENTITYFIELDS),
      num_edicts: 4,
      max_edicts: 4,
      state: 1,
    };
    body();
  } finally {
    PR_SwitchQCVM(null);
    PR_ClearProgs(cl_qcvm);
    server_context.sv = saved.sv;
    pr_profile.headerCrc = saved.crc;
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

/** SV_ReadClientMessage over one clc_stringcmd from a loopback client */
function sendCommand(command) {
  const saved = {
    data: net.net_message.data,
    maxsize: net.net_message.maxsize,
    cursize: net.net_message.cursize,
    common: msg_state.net_message,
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
    data: new Uint8Array(net.NET_MAXMESSAGE),
    maxsize: net.NET_MAXMESSAGE,
    cursize: 0,
    allowoverflow: false,
    overflowed: false,
  };
  common.MSG_WriteByte(outgoing, clc_stringcmd);
  common.MSG_WriteString(outgoing, command);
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
    msg_state.net_message = net.net_message;
    net.net_message.data = new Uint8Array(net.NET_MAXMESSAGE);
    net.net_message.maxsize = net.NET_MAXMESSAGE;
    common.SZ_Clear(net.net_message);
    assertEqual(SV_ReadClientMessage(client), true, `${command}: read`);
    assertEqual(host_state.host_client, null, `${command}: host_client after`);
  } finally {
    net.net_drivers[0] = saved.driver;
    net.net_message.data = saved.data;
    net.net_message.maxsize = saved.maxsize;
    net.net_message.cursize = saved.cursize;
    msg_state.net_message = saved.common;
    restoreServer();
  }
}

Deno.test("SV_ParseClientCommand gets a client's commands", () => {
  const progs = hookProgs();
  withServerProgs(progs.data, () => {
    const command = () => PR_GetString(qcvm.pr_globals_int[progs.out.command]);
    const runs = () => qcvm.pr_globals_float[progs.out.runs];

    // a command the engine would refuse reaches the progs too
    sendCommand("csqc_ping 1");
    assertEqual(runs(), 1, "ran");
    assertEqual(command(), "csqc_ping 1", "the whole command");
    assertEqual(
      qcvm.pr_globals_int[progs.out.self],
      EDICT_TO_PROG(EDICT_NUM(1)),
      "self is the client's edict",
    );
    assertEqual(qcvm.pr_globals_float[progs.out.time], 12.5, "time");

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
    assertEqual(qcvm.pr_globals_float[progs.out.runs], 0, "never ran");
  });
});

Deno.test("without pr_checkextension there is no hook", () => {
  const progs = hookProgs();
  const saved = pr_checkextension.value;
  pr_checkextension.value = 0;
  try {
    withServerProgs(progs.data, () => {
      sendCommand("csqc_ping");
      assertEqual(qcvm.pr_globals_float[progs.out.runs], 0, "never ran");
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
  Cvar_RegisterVariable(new cvar_t(names.read, "7"));
  const server = autocvarProgs(names, 3);
  const client = autocvarProgs(names, 99);

  withServerProgs(server.data, () => {
    const float = (name) => qcvm.pr_globals_float[server.out[name]];
    const text = () => PR_GetString(qcvm.pr_globals_int[server.out.text]);
    const inClient = (fn) => {
      PR_SwitchQCVM(cl_qcvm);
      try {
        return fn();
      } finally {
        PR_SwitchQCVM(null);
      }
    };

    const made = Cvar_FindVar(names.made);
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
        PR_LoadClientProgs(client.data, "csprogs.dat"),
        true,
        "client load",
      );
      PR_EnableAutocvars();
      assertEqual(
        qcvm.pr_globals_float[client.out.made],
        3,
        "the server's cvar sets the client's global",
      );
    });

    Cvar_Set(names.made, "5");
    assertEqual(float("made"), 5, "server follows");
    assertEqual(
      cl_qcvm.pr_globals_float[client.out.made],
      5,
      "client follows",
    );

    // a change while the client's VM runs, as from its cvar_set
    inClient(() => {
      Cvar_Set(names.made, "6");
      assertEqual(qcvm, cl_qcvm, "the client's VM is still active");
    });
    assertEqual(qcvm, sv_qcvm, "the server's VM is active again");
    assertEqual(float("made"), 6, "server follows");

    // strings are rezoned: the table doesn't grow
    Cvar_Set(names.text, "second value");
    Cvar_Set(names.text, "third value!");
    const size = sv_qcvm.pr_strings_size;
    for (let i = 0; i < 50; i++) {
      Cvar_Set(names.text, i % 2 === 0 ? "second value" : "third value!");
    }
    assertEqual(sv_qcvm.pr_strings_size, size, "string table size");
    assertEqual(text(), "third value!", "string follows");
    inClient(() => {
      assertEqual(
        PR_GetString(qcvm.pr_globals_int[client.out.text]),
        "third value!",
        "client string follows",
      );
    });

    // a server's temporary value, and its removal at disconnect
    cmd_state.cmd_server_text = true;
    try {
      Cvar_Set(names.read, "8");
    } finally {
      cmd_state.cmd_server_text = false;
    }
    assertEqual(float("read"), 8, "a server's value");
    Cvar_RestoreServerChanges();
    assertEqual(float("read"), 7, "restored");
  });
});

Deno.test("Cvar_SetValue writes numbers as Ironwail does", () => {
  const name = "test_setvalue";
  Cvar_RegisterVariable(new cvar_t(name, "0"));
  const variable = Cvar_FindVar(name);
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
    Cvar_SetValue(name, value);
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
    const made = (name) => Cvar_FindVar("test_autocvar_" + name).string;
    assertEqual(made("badfn"), "bad function 99", "function");
    assertEqual(made("badfld"), "bad field 12345", "field");
    assertEqual(qcvm.pr_globals_int[fn], 99, "function global kept");
    assertEqual(qcvm.pr_globals_int[fld], 12345, "field global kept");

    PR_SwitchQCVM(cl_qcvm);
    try {
      assertEqual(PR_LoadClientProgs(data, "csprogs.dat"), true, "client");
      PR_EnableAutocvars();
      assertEqual(qcvm.pr_globals_int[fn], 99, "client function global");
    } finally {
      PR_SwitchQCVM(null);
    }
  });
});
