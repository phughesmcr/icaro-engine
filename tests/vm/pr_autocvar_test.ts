// The server's SV_ParseClientCommand hook (client_messages.ts, after Ironwail) and the
// autocvar_ globals of both VMs (progs_init.ts). The progs are built by
// synthetic_progs.ts.

import { assertEqual, assertExists } from "../support/assert.ts";
import * as print from "../../src/console/print.ts";
import * as msgIo from "../../src/net/msg_write.ts";
import * as sizebuf from "../../src/net/sizebuf.ts";
import {
  ev_entity,
  ev_field,
  ev_float,
  ev_function,
  ev_string,
  OP_ADD_F,
  OP_DONE,
  OP_STORE_ENT,
  OP_STORE_F,
  OP_STORE_S,
} from "../../src/vm/opcodes.ts";
import {
  prAllocEdicts,
  prEnableAutocvars,
  prLoadClientProgs,
  prLoadProgs,
} from "../../src/vm/progs_init.ts";
import {
  clQcvm,
  prClearProgs,
  prProfile,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "../../src/vm/progs.ts";
import { prEdictNum, prEdictToProg } from "../../src/vm/edict_mem.ts";
import { prGetString } from "../../src/vm/progs_strings.ts";
import { serverState } from "../support/server_state.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarRestoreServerChanges,
  cvarSet,
  cvarSetValue,
} from "../../src/console/cvar.ts";
import { Cvar } from "../../src/console/cvar_registry.ts";
import { srcCommand } from "../../src/console/cmd_state.ts";
import { cmdAddCommand, cmdExecuteString } from "../../src/console/cmd.ts";
import { SERVER_OK } from "../../src/platform/trust.ts";
import { pr_checkextension } from "../../src/vm/progs_init.ts";
import { msgState } from "../../src/net/msg_read.ts";
import { Client, ClientRate, Server } from "../../src/server/state.ts";
import * as net from "../../src/net/socket.ts";
import * as net_framing from "../../src/net/framing.ts";
import * as net_loop from "../../src/net/loopback.ts";
import { clc_stringcmd } from "../../src/net/protocol/protocol_defs.ts";
import { svReadClientMessage } from "../../src/server/client_messages.ts";
import { SV_TestState } from "../support/sv_test_state.ts";
import { ProgsWriter } from "../support/synthetic_progs.ts";

const CRC = 5927;
const ENTITYFIELDS = 128;
const SELF = 28; // progdefs.h globalvars_t
const TIME = 31;

print.conSetPrintFunctions(() => {}, () => {});

/** Loads a server progs for body, with four edicts, and puts back the rest */
function withServerProgs(data: ArrayBuffer, body: () => void): void {
  const saved = {
    sv: serverState.sv,
    crc: prProfile.headerCrc,
  };
  try {
    prProfile.headerCrc = CRC;
    prLoadProgs(data);
    serverState.sv = Object.assign(
      new Server(),
      {
        edicts: prAllocEdicts(4, ENTITYFIELDS),
        numEdicts: 4,
        maxEdicts: 4,
        state: 1,
      } satisfies Partial<Server>,
    );
    body();
  } finally {
    prSwitchQCVM(null);
    prClearProgs(clQcvm);
    serverState.sv = saved.sv;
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
function sendCommand(command: string): void {
  const saved = {
    data: net_framing.netMessage.data,
    maxsize: net_framing.netMessage.maxsize,
    cursize: net_framing.netMessage.cursize,
    common: msgState.netMessage,
    driver: net.netDrivers[0],
  };
  const sock = new net.NetSocket();
  sock.receiveMessage = new Uint8Array(net_loop.LOOP_QUEUE_BYTES);
  const outgoing = {
    data: new Uint8Array(net_framing.NET_MAXMESSAGE),
    maxsize: net_framing.NET_MAXMESSAGE,
    cursize: 0,
    allowoverflow: false,
    overflowed: false,
  };
  msgIo.msgWriteByte(outgoing, clc_stringcmd);
  msgIo.msgWriteString(outgoing, command);
  const peer = new net.NetSocket();
  peer.driverdata = sock;
  net_loop.loopSendMessage(peer, outgoing);
  const client = Object.assign(
    new Client(),
    {
      active: true,
      netconnection: sock,
      privileged: false,
      message: new sizebuf.SizeBuf(),
      rate: new ClientRate(),
      edict: prEdictNum(1),
    } satisfies Partial<Client>,
  );
  const restoreServer = SV_TestState({ sv: { time: 12.5 } });
  try {
    net.netDrivers[0] = {
      name: "Loopback",
      initialized: true,
      init: net_loop.loopInit,
      listen: net_loop.loopListen,
      connect: net_loop.loopConnect,
      checkNewConnections: net_loop.loopCheckNewConnections,
      qGetMessage: net_loop.loopGetMessage,
      qSendMessage: net_loop.loopSendMessage,
      sendUnreliableMessage: net_loop.loopSendUnreliableMessage,
      canSendMessage: net_loop.loopCanSendMessage,
      canSendUnreliableMessage: net_loop.loopCanSendUnreliableMessage,
      close: net_loop.loopClose,
      shutdown: net_loop.loopShutdown,
    };
    msgState.netMessage = net_framing.netMessage;
    net_framing.netMessage.data = new Uint8Array(net_framing.NET_MAXMESSAGE);
    net_framing.netMessage.maxsize = net_framing.NET_MAXMESSAGE;
    sizebuf.szClear(net_framing.netMessage);
    assertEqual(svReadClientMessage(client), true, `${command}: read`);
  } finally {
    net.netDrivers[0] = saved.driver;
    net_framing.netMessage.data = saved.data;
    net_framing.netMessage.maxsize = saved.maxsize;
    net_framing.netMessage.cursize = saved.cursize;
    msgState.netMessage = saved.common;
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
      prEdictToProg(prEdictNum(1)),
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
function autocvarProgs(
  { made, read, text }: { made: string; read: string; text: string },
  value: number,
) {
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
    const float = (name: "made" | "read") =>
      qcvm.prGlobalsFloat[server.out[name]];
    const text = () => prGetString(qcvm.prGlobalsInt[server.out.text]);
    const inClient = (fn: () => void) => {
      prSwitchQCVM(clQcvm);
      try {
        return fn();
      } finally {
        prSwitchQCVM(null);
      }
    };

    const made = cvarFindVar(names.made);
    assertExists(made, "a missing cvar is made");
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
    cmdAddCommand(
      "zz_server_sets_read",
      () => cvarSet(names.read, "8"),
      SERVER_OK,
    );
    cmdExecuteString("zz_server_sets_read", srcCommand, { fromServer: true });
    assertEqual(float("read"), 8, "a server's value");
    cvarRestoreServerChanges();
    assertEqual(float("read"), 7, "restored");
  });
});

Deno.test("Cvar_SetValue writes numbers as Ironwail does", () => {
  const name = "test_setvalue";
  cvarRegisterVariable(new Cvar(name, "0"));
  const variable = cvarFindVar(name);
  assertExists(variable, "registered");
  for (
    const [value, string] of [
      [1, "1"],
      [-3, "-3"],
      [0.5, "0.5"],
      [1.25, "1.25"],
      [1 + 1e-12, "1"], // a float's 1
      [1.0000001, "1.0"],
    ] as const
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
    const made = (name: string) => cvarFindVar("test_autocvar_" + name)?.string;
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

// C reads EDICT_NUM's pointer arithmetic without an edict table: Ironwail
// loads the progs, and so sets its autocvars, before sv.edicts is allocated
Deno.test("an autocvar_ entity global loads before the map's edicts exist", () => {
  const p = new ProgsWriter();
  const ent = p.global("autocvar_test_autocvar_ent", ev_entity);
  p.globals.push({ ofs: ent, int: 3 });
  const data = p.build({ crc: CRC, entityfields: ENTITYFIELDS });

  const saved = serverState.sv;
  try {
    // svSpawnServer: prLoadProgs runs before sv.edicts is set
    serverState.sv = Object.assign(
      new Server(),
      {
        edicts: null,
        numEdicts: 0,
        maxEdicts: 0,
        state: 0,
      } satisfies Partial<Server>,
    );
    withServerProgs(data, () => {
      assertEqual(
        cvarFindVar("test_autocvar_ent")?.string,
        "3",
        "the cvar takes the global's value",
      );
      assertEqual(qcvm.prGlobalsInt[ent], 3, "the global keeps it");

      cvarSet("test_autocvar_ent", "2");
      assertEqual(qcvm.prGlobalsInt[ent], 2, "and follows the cvar");
      cvarSet("test_autocvar_ent", "junk"); // atoi
      assertEqual(qcvm.prGlobalsInt[ent], 0, "junk is the world");
    });
  } finally {
    serverState.sv = saved;
  }
});
