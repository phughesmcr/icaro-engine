// cmd_system.ts: what a command line runs as, and the loops it stops. Each test
// starts from a console reset to just-started, so this file keeps to its own.

import type { CmdExecutionContext } from "../../src/console/cmd_state.ts";
import { assert, assertEqual } from "../support/assert.ts";
import { resetConsole } from "../support/console.ts";
import { fakeGameClient } from "../support/host_fakes.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const print = await import("../../src/console/print.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const cvar = await import("../../src/console/cvar.ts");
const con = await import("../../src/console/console.ts");
const { Cvar } = await import("../../src/console/cvar_registry.ts");
const { CMD_MAX_ALIAS_EXPANSIONS } = await import(
  "../../src/console/cmd_system.ts"
);
const { CMD_MAX_EXECS } = await import("../../src/console/cmd_cmds.ts");
const { conState } = await import("../../src/console/console_state.ts");
const { clientHostState } = await import("../../src/host/client_port.ts");
const { gameClientState } = await import("../../src/host/game_client.ts");
const {
  comPreloadLooseConfigs,
  comSetLooseFileBasePaths,
  comSetUserFiles,
} = await import("../../src/fs/game_files.ts");
const { ClientStatic } = await import("../../src/client/session.ts");
const { Client } = await import("../../src/server/state.ts");
const { TC_ClientHost } = await import("../support/client_host_bind.ts");
const { SERVER_OK } = await import("../../src/platform/trust.ts");

// A test on a reset console that prints to `lines`, with `files` as the loose
// configs `exec` reads.
function consoleTest(
  name: string,
  fn: (lines: string[]) => void,
  files: Record<string, string> = {},
): void {
  Deno.test(name, async () => {
    resetConsole();
    const lines: string[] = [];
    print.conSetPrintFunctions(
      (fmt, ...args) => lines.push(sprintf_ns.sprintf(fmt, ...args)),
      () => {},
    );
    comSetUserFiles(
      new Map(
        Object.entries(files).map(([file, text]) => [
          "lqcmd/" + file,
          new Blob([text]),
        ]),
      ),
    );
    comSetLooseFileBasePaths(["lqcmd/"]);
    try {
      await comPreloadLooseConfigs();
      cmd.cmdInit();
      fn(lines);
    } finally {
      comSetUserFiles(new Map());
      comSetLooseFileBasePaths(["static/"]);
      print.conSetPrintFunctions(null, null);
      conState.conInitialized = false;
      gameClientState.client = null;
      clientHostState.host = null;
      resetConsole();
    }
  });
}

// `cbufAddServerText` and `cbufAddUntrustedQCText` for a mark
const addMarked = (text: string, mark: "server" | "csqc") =>
  mark === "server" ?
    cmd.cbufAddServerText(text) :
    cmd.cbufAddUntrustedQCText(text);

consoleTest(
  "re-entrant cbufExecute preserves scratch buffer and execution contexts",
  () => {
    const localVar = new Cvar("reent_local", "0");
    const srvVar = new Cvar("reent_srv", "0", false, false, SERVER_OK);
    cvar.cvarRegisterVariable(localVar);
    cvar.cvarRegisterVariable(srvVar);

    const observed: string[] = [];
    cmd.cmdAddCommand("reent_trigger", () => {
      observed.push(`before:${cmd.cmdFromServer()}:${cmd.cmdTextSource()}`);
      cmd.cbufAddServerText("reent_srv 9\n");
      cmd.cbufExecute();
      observed.push(`after:${cmd.cmdFromServer()}:${cmd.cmdTextSource()}`);
    });

    cmd.cbufAddText("reent_trigger; reent_local 4\n", "outer.cfg");
    cmd.cbufExecute();

    assertEqual(
      observed.join("|"),
      "before:false:outer.cfg|after:false:outer.cfg",
      "outer context restored after nested cbufExecute",
    );
    assertEqual(srvVar.string, "9", "nested server cvar set");
    assertEqual(srvVar.source, "stuffcmd", "nested server cvar source");
    assertEqual(localVar.string, "4", "trailing local cvar set");
    assertEqual(localVar.source, "outer.cfg", "trailing local cvar source");
  },
);

// A test whose `tick` command counts, and throws well past the limits so a
// loop the limits miss fails the test rather than hanging it
function loopTest(
  name: string,
  fn: (counter: { ticks: number; after: number; lines: string[] }) => void,
  files: Record<string, string> = {},
): void {
  consoleTest(name, (lines) => {
    const counter = { ticks: 0, after: 0, lines };
    cmd.cmdAddCommand("after", () => counter.after++);
    cmd.cmdAddCommand("tick", () => {
      if (++counter.ticks > 4 * CMD_MAX_ALIAS_EXPANSIONS) {
        throw new Error("runaway loop");
      }
    });
    return fn(counter);
  }, files);
}

loopTest(
  "an alias that runs itself stops at the per-frame alias limit, with one warning",
  (counter) => {
    cmd.cmdExecuteString('alias a "tick; a"');
    cmd.cbufAddText("a; after\n");
    cmd.cbufExecute();
    assertEqual(counter.ticks, CMD_MAX_ALIAS_EXPANSIONS, "ticks before stop");
    const warnings = counter.lines.filter((l) => l.includes("alias loop?"));
    assertEqual(warnings.length, 1, "one warning");
    assertEqual(cmd.cbufIsEmpty(), true, "the loop ended");
    assertEqual(counter.after, 1, "commands queued behind the loop still run");

    // the count is per frame: the next frame may run the alias again
    counter.ticks = 0;
    cmd.cbufAddText("a\n");
    cmd.cbufExecute();
    assertEqual(counter.ticks, CMD_MAX_ALIAS_EXPANSIONS, "next frame resets");
  },
);

loopTest(
  "a config that execs itself stops at the per-frame exec limit",
  (counter) => {
    cmd.cbufAddText("exec self.cfg\n");
    cmd.cbufExecute();
    assertEqual(counter.ticks, CMD_MAX_EXECS, "ticks before stop");
    const warnings = counter.lines.filter((l) => l.includes("exec loop?"));
    assertEqual(warnings.length, 1, "one warning");
    assertEqual(cmd.cbufIsEmpty(), true, "the loop ended");
  },
  { "self.cfg": "tick\nexec self.cfg" },
);

loopTest(
  "an unknown command lists what contains it, unless a config ran it (Ironwail)",
  (counter) => {
    cmd.cbufAddText("tic\n");
    cmd.cbufExecute();
    assertEqual(
      counter.lines.join(""),
      "   tick\n1 cvar/command containing 'tic'\n",
      "typed",
    );

    counter.lines.length = 0;
    cmd.cbufAddText("exec bad.cfg\n");
    cmd.cbufExecute();
    assertEqual(
      counter.lines.join(""),
      'execing bad.cfg\nUnknown command "tic"\n',
      "from a config",
    );
  },
  { "bad.cfg": "tic\n" },
);

loopTest(
  "the loop limits leave plain lines and wait loops alone",
  (counter) => {
    // a config of more plain lines than the alias limit runs in full
    cmd.cbufAddText("exec big.cfg\n");
    cmd.cbufExecute();
    assertEqual(counter.ticks, CMD_MAX_ALIAS_EXPANSIONS + 10, "plain lines");

    // a wait loop runs one pass a frame, for more frames than the limit
    counter.ticks = 0;
    cmd.cmdExecuteString('alias l "tick; wait; l"');
    cmd.cbufAddText("l\n");
    for (let frame = 0; frame < CMD_MAX_ALIAS_EXPANSIONS + 10; frame++) {
      cmd.cbufExecute();
    }
    assertEqual(counter.ticks, CMD_MAX_ALIAS_EXPANSIONS + 10, "wait loop");
    assertEqual(
      counter.lines.some((l) => l.includes("loop?")),
      false,
      "no warning",
    );
  },
  { "big.cfg": "tick\n".repeat(CMD_MAX_ALIAS_EXPANSIONS + 10) },
);

loopTest(
  "a command that runs the buffer itself doesn't reset the loop limit",
  (counter) => {
    cmd.cmdExecuteString('alias a "tick; a"');
    let nested = 0;
    cmd.cmdAddCommand("again", () => {
      if (++nested > 2) return;
      cmd.cbufAddText("a; again\n");
      cmd.cbufExecute();
    });
    cmd.cbufAddText("a; again\n");
    cmd.cbufExecute();
    assertEqual(counter.ticks, CMD_MAX_ALIAS_EXPANSIONS, "one count a frame");
  },
);

consoleTest(
  "a demo's and CSQC's blocked lines print once each, even across a demo loop's disconnects",
  (lines) => {
    const cls = Object.assign(new ClientStatic(), {
      state: 0,
      demoplayback: true,
    });
    clientHostState.host = TC_ClientHost({ cls });
    const play = (mark: "server" | "csqc") => {
      lines.length = 0;
      addMarked("bind x quit\n", mark);
      cmd.cbufExecute();
      return lines.join("");
    };
    const notice = (who: string) =>
      `${who} tried to run "bind", which Icaro doesn't allow from a server\n`;
    assertEqual(play("server"), notice("A demo"), "first loop");
    cvar.cvarRestoreServerChanges(); // the next demo starts with a disconnect
    assertEqual(play("server"), "", "a later loop");
    assertEqual(play("csqc"), "", "CSQC's localcmd in a demo");
    cls.demoplayback = false;
    assertEqual(play("csqc"), notice("The server"), "CSQC's localcmd");
    assertEqual(play("server"), "", "same name, same connection");
  },
);

// Con_SafePrintf reaches the console without a redraw: the print forwarders go
// to the console, a game client counts the redraws, and the agent hook sees
// what the console took
function safeConsoleTest(
  name: string,
  fn: (seen: { taken: string[]; client: { redraws: number } }) => void,
): void {
  consoleTest(name, () => {
    const taken: string[] = [];
    const client = { redraws: 0 };
    gameClientState.client = fakeGameClient({
      updateScreen: () => client.redraws++,
    });
    con.conInit();
    print.conSetPrintFunctions(
      (fmt, ...args) => con.conPrintf(fmt, ...args),
      () => {},
    );
    con.conSetAgentHook((text) => taken.push(text));
    taken.length = 0;
    // a print that is not safe redraws the screen, so the count can tell
    con.conPrintf("probe\n");
    assertEqual(client.redraws, 1, "an ordinary print redraws");
    client.redraws = 0;
    taken.length = 0;
    return fn({ taken, client });
  });
}

safeConsoleTest(
  "cmdlist, alias, apropos and the unknown-command list print through safePrintf (Con_SafePrintf)",
  ({ taken, client }) => {
    cmd.cmdAddCommand("tick", () => {});
    cmd.cmdExecuteString('alias tack "tick"');
    taken.length = 0;

    for (
      const line of ["cmdlist tic", "alias", "apropos tic", "find tic", "tic"]
    ) {
      cmd.cmdExecuteString(line);
      assertEqual(taken.length > 0, true, `${line}: printed on the safe sink`);
      assertEqual(client.redraws, 0, `${line}: no redraw`);
      taken.length = 0;
    }
  },
);

safeConsoleTest(
  "cvarlist prints through safePrintf (Con_SafePrintf)",
  ({ taken, client }) => {
    cvar.cvarRegisterVariable({ name: "zz_safe_a", string: "1", value: 1 });
    taken.length = 0;
    cmd.cmdExecuteString("cvarlist zz_safe");
    assertEqual(client.redraws, 0, "no redraw");
    assertEqual(
      taken.join(""),
      '   zz_safe_a "1"\n1 cvars beginning with "zz_safe"\n',
    );
  },
);

consoleTest(
  "before the console starts, its safe output goes where the console's does",
  (lines) => {
    cmd.cmdExecuteString("cmdlist exe");
    assertEqual(lines.join(""), '   exec\n1 commands beginning with "exe"\n');
  },
);

consoleTest(
  "text a SERVER_OK handler queues keeps the running line's mark",
  () => {
    const ran: string[] = [];
    cmd.cmdAddCommand("zz_probe", (ctx) => ran.push(`probe ${ctx.fromServer}`));
    cmd.cmdAddCommand(
      "zz_probe_ok",
      (ctx) => ran.push(`ok ${ctx.fromServer} ${ctx.csqcUntrusted}`),
      SERVER_OK,
    );
    cmd.cmdAddCommand("zz_queue", () => {
      cmd.cbufInsertText("zz_probe; zz_probe_ok");
      cmd.cbufAddText("zz_probe\nzz_probe_ok\n");
    }, SERVER_OK);

    for (
      const [label, mark, okLine] of [
        ["server", "server", "ok true false"],
        ["csqc", "csqc", "ok true true"],
      ] as const
    ) {
      ran.length = 0;
      addMarked("zz_queue\n", mark);
      cmd.cbufExecute();
      assertEqual(
        ran.join(","),
        `${okLine},${okLine}`,
        `${label}: the queued player-only command is refused, the SERVER_OK one runs marked`,
      );
    }

    ran.length = 0;
    cmd.cbufAddText("zz_queue\n");
    cmd.cbufExecute();
    assertEqual(
      ran.join(","),
      "probe false,ok false false,probe false,ok false false",
      "the player's line queues the player's text",
    );
  },
);

consoleTest(
  "a server line never runs a player's alias named like a SERVER_OK cvar",
  () => {
    const ran: string[] = [];
    cmd.cmdAddCommand("zz_probe", () => ran.push("probe"));
    cvar.cvarRegisterVariable(
      new Cvar("zz_srv_cvar", "0", false, false, SERVER_OK),
    );
    cmd.cmdExecuteString('alias zz_srv_cvar "zz_probe"');
    assertEqual(cmd.cmdServerMayRun("zz_srv_cvar"), true, "passes the gate");

    cmd.cbufAddServerText("zz_srv_cvar 1\n");
    cmd.cbufExecute();
    assertEqual(ran.length, 0, "the alias did not run");
    assertEqual(
      cvar.cvarFindVar("zz_srv_cvar")?.string,
      "1",
      "the cvar was set",
    );

    cmd.cbufAddText("zz_srv_cvar\n");
    cmd.cbufExecute();
    assertEqual(ran.join(","), "probe", "the player's own line runs the alias");
  },
);

consoleTest(
  "a nested executeString inherits fromServer and textSource, resets client, and one record is restored",
  () => {
    const snapshot = (ctx: CmdExecutionContext) => ({
      client: ctx.client,
      textSource: ctx.textSource,
      fromServer: ctx.fromServer,
      csqc: ctx.csqcUntrusted,
      api: `${cmd.cmdFromServer()} ${cmd.cmdTextSource()}`,
    });
    const by: Record<string, ReturnType<typeof snapshot>> = {};
    const snap = (where: string, ctx: CmdExecutionContext) => {
      by[where] = snapshot(ctx);
    };
    cmd.cmdAddCommand("zz_inner", (ctx) => snap("inner", ctx), SERVER_OK);
    cmd.cmdAddCommand("zz_buffered", (ctx) => snap("buffered", ctx), SERVER_OK);
    cmd.cmdAddCommand("zz_outer", (ctx) => {
      snap("before", ctx);
      cmd.cmdExecuteString("zz_inner");
      cmd.cbufExecute(); // a nested run of the buffer, which holds the player's line
      snap("after", ctx);
    }, SERVER_OK);

    const client = Object.assign(new Client(), { name: "c" });
    cmd.cbufAddText("zz_buffered\n"); // queued by the player, before the line runs
    cmd.cmdExecuteString("zz_outer", cmd_state.srcCommand, {
      client,
      textSource: "x.cfg",
      fromServer: true,
      csqcUntrusted: true,
    });

    assertEqual(by.before.client, client, "outer client");
    assertEqual(by.inner.client, null, "client resets");
    assertEqual(by.inner.fromServer, true, "fromServer inherited");
    assertEqual(by.inner.textSource, "x.cfg", "textSource inherited");
    assertEqual(by.inner.csqc, false, "csqcUntrusted does not inherit");
    assertEqual(by.inner.api, "true stuffcmd", "fromServer()/textSource()");
    // the buffered line ran as the player's: its own record, then gone
    assertEqual(by.buffered.fromServer, false, "buffered line is the player's");
    assertEqual(by.buffered.api, "false console", "buffered api");
    assertEqual(by.after.client, client, "outer client restored");
    assertEqual(by.after.fromServer, true, "outer fromServer restored");
    assertEqual(by.after.textSource, "x.cfg", "outer textSource restored");
    assertEqual(by.after.csqc, true, "outer csqcUntrusted restored");
    assertEqual(cmd.cmdFromServer(), false, "top level is the player's");
    assertEqual(cmd.cmdTextSource(), "console", "top level textSource");
  },
);

consoleTest(
  "the localcmd hook takes only localcmd's lines that nothing here answers to",
  (printed: string[]) => {
    const taken: string[] = [];
    const ran: string[] = [];
    cmd.cmdAddCommand("zz_known", () => ran.push("zz_known"));
    cmd.cmdExecuteString('alias zz_alias "zz_known; zz_page 1"');
    cmd.cmdSetLocalcmdHook((line: string) => taken.push(line.trim()));
    try {
      const { LOCALCMD_SOURCE, srcClient } = cmd_state;
      cmd.cbufAddText('zz_page "a;b"; zz_known\nzz_alias\n', LOCALCMD_SOURCE);
      cmd.cbufExecute();
      assertEqual(taken.join("|"), 'zz_page "a;b"|zz_page 1', "taken");
      assertEqual(ran.join(), "zz_known,zz_known", "what is known here runs");
      assertEqual(printed.join(""), "", "nothing reported");

      // the page's text and a config's: sent back, it could loop
      cmd.cbufAddText("zz_page 2\n");
      cmd.cbufAddText("zz_page 3\n", "x.cfg");
      cmd.cbufExecute();
      assert(
        printed.join("").includes('Unknown command "zz_page"'),
        "reported",
      );
      // a client's, though it came while a localcmd line ran
      cmd.cmdExecuteString("zz_page 4", srcClient, {
        textSource: LOCALCMD_SOURCE,
      });
      assertEqual(taken.length, 2, "none of them taken");
    } finally {
      cmd.cmdSetLocalcmdHook(null);
    }
  },
);
