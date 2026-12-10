import { assert, assertEqual } from "../../support/assert.js";
import { cmd_state } from "../../../src/core/console/cmd_state.ts"; // Ironwail's (johnfitz's) cvar and alias commands: toggle, cycle, cycleback,
// inc, reset, resetall, resetcfg, cvarlist, cmdlist, apropos/find, unalias,
// unaliasall, "alias name", and the default in a cvar query.

import { SERVER_OK } from "../../../src/platform/trust.ts";

const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
const { Cvar_StorageKey } = await import(
  "../../../src/core/console/cvar_registry.ts"
);
const consolejs = await import("../../../src/core/console/console.ts");

// Collects Con_Printf output, formatted the way console.ts does
const printed = [];
common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
    ),
  () => {},
);

function run(text) {
  printed.length = 0;
  cmd.Cmd_ExecuteString(text, cmd.src_command);
  return printed.join("");
}

cmd.Cbuf_Init();
cmd.Cmd_Init();

const t_num = new cvar.cvar_t("test_cac_num", "1");
const t_str = new cvar.cvar_t("test_cac_str", "abc");
const t_arch = new cvar.cvar_t("test_cac_arch", "5", true);
cvar.Cvar_RegisterVariable(t_num);
cvar.Cvar_RegisterVariable(t_str);
cvar.Cvar_RegisterVariable(t_arch);

function restore() {
  cvar.Cvar_Set("test_cac_num", "1");
  cvar.Cvar_Set("test_cac_str", "abc");
  cvar.Cvar_Set("test_cac_arch", "5");
}

Deno.test("Cvar_FindVar returns the cvar, or null when missing", () => {
  assertEqual(cvar.Cvar_FindVar("test_cac_num"), t_num, "found");
  assertEqual(cvar.Cvar_FindVar("test_cac_missing"), null, "missing");
});

Deno.test("a cvar query prints its default", () => {
  try {
    assertEqual(
      run("test_cac_num"),
      '"test_cac_num" is "1" (default)\n',
      "at default",
    );
    cvar.Cvar_Set("test_cac_num", "7");
    assertEqual(
      run("test_cac_num"),
      '"test_cac_num" is "7" (default: "1")\n',
      "changed",
    );
  } finally {
    restore();
  }
});

Deno.test("the default is the registered value, not a saved one", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => (k === "quake_cvar_test_cac_saved" ? "9" : null),
      setItem: () => {},
    },
  });
  try {
    const v = new cvar.cvar_t("test_cac_saved", "3", true);
    cvar.Cvar_RegisterVariable(v);
    assertEqual(v.string, "9", "saved value loaded");
    assertEqual(v.default_string, "3", "default kept");
    run("reset test_cac_saved");
    assertEqual(v.string, "3", "reset");
  } finally {
    if (saved !== undefined) {
      Object.defineProperty(globalThis, "localStorage", saved);
    } else delete globalThis.localStorage;
  }
});

Deno.test("toggle flips between 0 and 1", () => {
  try {
    run("toggle test_cac_num");
    assertEqual(t_num.string, "0", "off");
    run("toggle test_cac_num");
    assertEqual(t_num.string, "1", "on");
    cvar.Cvar_Set("test_cac_num", "0.5");
    run("toggle test_cac_num");
    assertEqual(t_num.string, "0", "nonzero toggles off");
    assertEqual(run("toggle"), "toggle <cvar> : toggle cvar\n", "usage");
    assertEqual(
      run("toggle test_cac_missing"),
      "Cvar_Set: variable test_cac_missing not found\n",
      "missing",
    );
  } finally {
    restore();
  }
});

Deno.test("inc adds 1 or the given amount", () => {
  try {
    run("inc test_cac_num");
    assertEqual(t_num.value, 2, "by one");
    run("inc test_cac_num -0.5");
    assertEqual(t_num.value, 1.5, "by amount");
    assertEqual(run("inc"), "inc <cvar> [amount] : increment cvar\n", "usage");
  } finally {
    restore();
  }
});

Deno.test("cycle and cycleback step through the list and wrap", () => {
  try {
    run("cycle test_cac_num 1 2 3");
    assertEqual(t_num.string, "2", "forward");
    run("cycle test_cac_num 1 2 3");
    run("cycle test_cac_num 1 2 3");
    assertEqual(t_num.string, "1", "wraps forward");
    run("cycleback test_cac_num 1 2 3");
    assertEqual(t_num.string, "3", "wraps back");
    // numbers compare as numbers: "1.0" matches 1
    cvar.Cvar_Set("test_cac_num", "1.0");
    run("cycle test_cac_num 1 2");
    assertEqual(t_num.string, "2", "numeric match");
    // a value not in the list starts at the first
    cvar.Cvar_Set("test_cac_num", "9");
    run("cycle test_cac_num 1 2");
    assertEqual(t_num.string, "1", "no match");

    cvar.Cvar_Set("test_cac_num", "2");
    run("cycleback test_cac_num 1 2 3");
    assertEqual(t_num.string, "1", "back from the middle");

    run("cycle test_cac_str abc def");
    assertEqual(t_str.string, "def", "strings");

    assert(
      run("cycle test_cac_missing 1 2").includes("not found"),
      "missing cvar",
    );
    assert(
      run("cycle test_cac_num").startsWith("cycle <cvar> <value list>"),
      "usage",
    );
  } finally {
    restore();
  }
});

Deno.test("reset, resetall and resetcfg restore defaults", () => {
  try {
    cvar.Cvar_Set("test_cac_num", "8");
    run("reset test_cac_num");
    assertEqual(t_num.string, "1", "reset");
    assertEqual(
      run("reset test_cac_missing"),
      'variable "test_cac_missing" not found\n',
      "missing",
    );

    cvar.Cvar_Set("test_cac_num", "8");
    cvar.Cvar_Set("test_cac_arch", "8");
    run("resetcfg");
    assertEqual(t_num.string, "8", "resetcfg leaves unarchived cvars");
    assertEqual(t_arch.string, "5", "resetcfg resets archived cvars");

    cvar.Cvar_Set("test_cac_arch", "8");
    cvar.Cvar_Set("test_cac_str", "zzz");
    run("resetall");
    assertEqual(t_num.string, "1", "resetall num");
    assertEqual(t_str.string, "abc", "resetall str");
    assertEqual(t_arch.string, "5", "resetall arch");
  } finally {
    restore();
  }
});

Deno.test("cvarlist lists matching cvars, sorted, with flags", () => {
  const out = run("cvarlist test_cac_");
  const lines = out.split("\n");
  const i_arch = lines.indexOf('*  test_cac_arch "5"');
  const i_num = lines.indexOf('   test_cac_num "1"');
  assert(
    i_arch !== -1 && i_num !== -1 && i_arch < i_num,
    "sorted with flags: " + out,
  );
  assert(
    out.endsWith(' cvars beginning with "test_cac_"\n'),
    "count line: " + out,
  );
});

Deno.test("cmdlist lists matching commands, sorted", () => {
  assert(/\n\d+ commands\n$/.test(run("cmdlist")), "no argument");
  assertEqual(
    run("cmdlist unal"),
    '   unalias\n   unaliasall\n2 commands beginning with "unal"\n',
    "unal",
  );
});

Deno.test("apropos and find search commands and cvars, ignoring case", () => {
  const out = run("apropos TEST_CAC_N");
  assertEqual(
    out,
    "   test_cac_num (current value: \"1\")\n1 cvar/command containing 'TEST_CAC_N'\n",
    "apropos",
  );
  assert(run("find unalias").includes("   unaliasall\n"), "find");
  assertEqual(
    run("find zzz_nothing"),
    "no cvars/commands contain 'zzz_nothing'\n",
    "none",
  );
  assert(run("apropos").startsWith("apropos <substring>"), "usage");
});

Deno.test("alias with one argument prints it; unalias and unaliasall remove aliases", () => {
  try {
    run("alias cac_a echo hi");
    run("alias cac_b echo bye");
    assertEqual(run("alias cac_a"), "   cac_a: echo hi \n", "print");
    assertEqual(run("alias cac_missing"), "", "missing prints nothing");

    run("unalias cac_a");
    assertEqual(run("alias cac_a"), "", "removed");
    assertEqual(run("alias cac_b"), "   cac_b: echo bye \n", "other kept");
    assertEqual(run("unalias cac_a"), "No alias named cac_a\n", "already gone");
    assertEqual(run("unalias"), "unalias <name> : delete alias\n", "usage");

    run("unaliasall");
    assertEqual(cmd_state.cmd_alias.size, 0, "all removed");
  } finally {
    run("unaliasall");
  }
});

Deno.test("alias lists aliases newest-first and unalias restores a differently-cased twin", () => {
  try {
    run("unaliasall");
    run("alias cac_first echo one");
    run("alias cac_second echo two");
    const list = run("alias");
    // Ironwail cmd.c Cmd_Alias_f: newest first, then the count
    assertEqual(
      list,
      "   cac_second: echo two \n   cac_first: echo one \n" +
        "2 alias command(s)\n",
      "listing",
    );
    run("unaliasall");
    assertEqual(run("alias"), "no alias commands found\n", "none");

    run("alias Cac_Twin echo older");
    run("alias cac_twin echo newer");
    assertEqual(cmd.Cmd_AliasExists("CAC_TWIN"), true, "exists");

    printed.length = 0;
    cmd.Cbuf_AddText("CAC_TWIN\n");
    cmd.Cbuf_Execute();
    assertEqual(printed.join(""), "newer \n", "newest twin runs");

    run("unalias cac_twin");
    assertEqual(cmd.Cmd_AliasExists("CAC_TWIN"), true, "older twin restored");
    printed.length = 0;
    cmd.Cbuf_AddText("cac_twin\n");
    cmd.Cbuf_Execute();
    assertEqual(printed.join(""), "older \n", "older twin runs");

    run("unalias Cac_Twin");
    assertEqual(cmd.Cmd_AliasExists("cac_twin"), false, "all twins gone");
  } finally {
    run("unaliasall");
  }
});

Deno.test("Cvar_WriteVariables sorts by name and prefixes seta cvars", () => {
  const b = new cvar.cvar_t("test_cac_order_b", "2", true);
  const upper = new cvar.cvar_t("test_cac_order_Z", "1", true);
  cvar.Cvar_RegisterVariable(b);
  cvar.Cvar_RegisterVariable(upper);
  run("seta test_cac_order_a 3");

  const written = cvar.Cvar_WriteVariables()
    .split("\n")
    .filter((line) => line.includes("test_cac_order_"));
  // Ironwail cvar.c keeps its list in strcmp order, so Z sorts before a
  assertEqual(
    written.join("|"),
    'test_cac_order_Z "1"|seta test_cac_order_a "3"|test_cac_order_b "2"',
    "strcmp order with seta prefix",
  );
});

Deno.test("Cvar_SetServerBroadcast and Cvar_SetAutocvarCallback accept null teardown", () => {
  const sv = new cvar.cvar_t("test_cac_srv_cb", "0", false, true);
  sv.autocvar = true;
  cvar.Cvar_RegisterVariable(sv);

  const broadcasts = [];
  const autos = [];
  try {
    cvar.Cvar_SetServerBroadcast((msg) => broadcasts.push(msg));
    cvar.Cvar_SetAutocvarCallback((v) => autos.push(v.string));
    cvar.Cvar_Set("test_cac_srv_cb", "1");
    assertEqual(broadcasts.length, 1, "broadcast fired");
    assertEqual(autos.join(","), "1", "autocvar fired");

    cvar.Cvar_SetServerBroadcast(null);
    cvar.Cvar_SetAutocvarCallback(null);
    cvar.Cvar_Set("test_cac_srv_cb", "2");
    assertEqual(broadcasts.length, 1, "broadcast cleared");
    assertEqual(autos.join(","), "1", "autocvar cleared");
  } finally {
    cvar.Cvar_SetServerBroadcast(null);
    cvar.Cvar_SetAutocvarCallback(null);
    cvar.Cvar_Set("test_cac_srv_cb", "0");
  }
});

Deno.test("Cvar_SetChangeListener hears every change of value, and only changes", () => {
  const plain = new cvar.cvar_t("test_cac_change", "0");
  cvar.Cvar_RegisterVariable(plain);
  const heard = [];
  try {
    cvar.Cvar_SetChangeListener((v) => heard.push(v.name + "=" + v.string));
    cvar.Cvar_Set("test_cac_change", "1");
    cvar.Cvar_Set("test_cac_change", "1");
    run("test_cac_change 2");
    cvar.Cvar_SetValue("test_cac_change", 3);
    assertEqual(
      heard.join(","),
      "test_cac_change=1,test_cac_change=2,test_cac_change=3",
    );
    cvar.Cvar_SetChangeListener(null);
    cvar.Cvar_Set("test_cac_change", "4");
    assertEqual(heard.length, 3, "cleared");
  } finally {
    cvar.Cvar_SetChangeListener(null);
    cvar.Cvar_Set("test_cac_change", "0");
  }
});

Deno.test("Cmd_CompleteCommand and Cvar_CompleteVariable return the newest matching name", () => {
  assertEqual(cmd.Cmd_CompleteCommand(""), null, "empty partial cmd");
  assertEqual(cvar.Cvar_CompleteVariable(""), null, "empty partial cvar");

  cmd.Cmd_AddCommand("zz_comp_first", () => {});
  cmd.Cmd_AddCommand("zz_comp_second", () => {});
  try {
    assertEqual(
      cmd.Cmd_CompleteCommand("zz_comp_"),
      "zz_comp_second",
      "newest matching command wins",
    );
    assertEqual(
      cmd.Cmd_CompleteCommand("zz_comp_missing"),
      null,
      "no matching command",
    );
  } finally {
    cmd.Cmd_RemoveCommand("zz_comp_second");
    cmd.Cmd_RemoveCommand("zz_comp_first");
  }

  cvar.Cvar_RegisterVariable(new cvar.cvar_t("test_cac_comp_a", "1"));
  cvar.Cvar_RegisterVariable(new cvar.cvar_t("test_cac_comp_b", "2"));
  assertEqual(
    cvar.Cvar_CompleteVariable("test_cac_comp_"),
    "test_cac_comp_b",
    "newest matching cvar wins",
  );
  assertEqual(
    cvar.Cvar_CompleteVariable("test_cac_comp_missing"),
    null,
    "no matching cvar",
  );
});

Deno.test("Cmd_CheckParm matches case-insensitively and handles null", () => {
  cmd.Cmd_TokenizeString("cmd -Foo bar -BAZ");
  assertEqual(cmd.Cmd_CheckParm("-foo"), 1, "case-insensitive first");
  assertEqual(cmd.Cmd_CheckParm("-baz"), 3, "case-insensitive third");
  assertEqual(cmd.Cmd_CheckParm("-none"), 0, "missing returns 0");
  printed.length = 0;
  assertEqual(cmd.Cmd_CheckParm(null), 0, "null returns 0");
  assertEqual(printed.join(""), "Cmd_CheckParm: NULL\n", "null logs warning");
});

Deno.test("Cvar_SetValue formats integers, fractions without trailing zeros, large values, and non-finite", () => {
  const v = new cvar.cvar_t("test_cac_fmt", "0");
  cvar.Cvar_RegisterVariable(v);
  try {
    cvar.Cvar_SetValue("test_cac_fmt", 42);
    assertEqual(v.string, "42", "integer has no decimal");

    cvar.Cvar_SetValue("test_cac_fmt", -7);
    assertEqual(v.string, "-7", "negative integer");

    cvar.Cvar_SetValue("test_cac_fmt", 1.25);
    assertEqual(v.string, "1.25", "fraction strips trailing zeros");

    cvar.Cvar_SetValue("test_cac_fmt", 0.5);
    assertEqual(v.string, "0.5", "half");

    cvar.Cvar_SetValue("test_cac_fmt", 0x80000000);
    assertEqual(v.string, "2147483648.0", "2^31 uses fixed notation, not sci");

    cvar.Cvar_SetValue("test_cac_fmt", Number.POSITIVE_INFINITY);
    assertEqual(v.string, "Infinity", "non-finite infinity");

    cvar.Cvar_SetValue("test_cac_fmt", Number.NaN);
    assertEqual(v.string, "NaN", "non-finite NaN");
  } finally {
    cvar.Cvar_Set("test_cac_fmt", "0");
  }
});

Deno.test("Cvar_Set updates source atomically before autocvar callback and Cvar_SetFromServer leaves cmd_state untouched", () => {
  const v = new cvar.cvar_t("test_cac_atomic", "0", false, false, SERVER_OK);
  v.autocvar = true;
  cvar.Cvar_RegisterVariable(v);

  const observed = [];
  try {
    cvar.Cvar_SetAutocvarCallback((changed) => {
      observed.push({
        value: changed.string,
        source: changed.source,
        cmdServerText: cmd_state.cmd_server_text,
      });
    });

    cvar.Cvar_Set("test_cac_atomic", "1", { source: "default.cfg" });
    assertEqual(observed.length, 1, "callback fired on explicit source set");
    assertEqual(
      observed[0].source,
      "default.cfg",
      "source updated before callback",
    );
    assertEqual(
      observed[0].cmdServerText,
      false,
      "cmd_server_text unaffected",
    );

    // Cvar_SetFromServer must not mutate cmd_state.cmd_server_text
    assertEqual(cmd_state.cmd_server_text, false, "initially false");
    cvar.Cvar_SetFromServer("test_cac_atomic", "2");
    assertEqual(observed.length, 2, "callback fired on Cvar_SetFromServer");
    assertEqual(observed[1].source, "stuffcmd", "source is stuffcmd");
    assertEqual(
      observed[1].cmdServerText,
      false,
      "cmd_server_text stayed false during Cvar_SetFromServer",
    );
    assertEqual(cmd_state.cmd_server_text, false, "still false after");

    cvar.Cvar_RestoreServerChanges();
    assertEqual(v.string, "1", "restored value");
    assertEqual(v.source, "default.cfg", "restored previous source");
  } finally {
    cvar.Cvar_SetAutocvarCallback(null);
    cvar.Cvar_RestoreServerChanges();
    cvar.Cvar_Set("test_cac_atomic", "0");
  }
});

Deno.test("nested Cmd_ExecuteString restores cmd_state cleanly", () => {
  const snapshots = [];
  cmd.Cmd_AddCommand("zz_outer_ctx", () => {
    snapshots.push({
      where: "outer-before",
      source: cmd_state.cmd_source,
      textSource: cmd_state.cmd_text_source,
      fromServer: cmd_state.cmd_server_text,
      cmdFromServer: cmd.Cmd_FromServer(),
      cmdTextSource: cmd.Cmd_TextSource(),
    });
    cmd.Cmd_ExecuteString("zz_inner_ctx", cmd.src_client, {
      textSource: "inner.cfg",
      fromServer: true,
    });
    snapshots.push({
      where: "outer-after",
      source: cmd_state.cmd_source,
      textSource: cmd_state.cmd_text_source,
      fromServer: cmd_state.cmd_server_text,
      cmdFromServer: cmd.Cmd_FromServer(),
      cmdTextSource: cmd.Cmd_TextSource(),
    });
  });
  cmd.Cmd_AddCommand("zz_inner_ctx", () => {
    snapshots.push({
      where: "inner",
      source: cmd_state.cmd_source,
      textSource: cmd_state.cmd_text_source,
      fromServer: cmd_state.cmd_server_text,
      cmdFromServer: cmd.Cmd_FromServer(),
      cmdTextSource: cmd.Cmd_TextSource(),
    });
  }, SERVER_OK);

  try {
    cmd.Cmd_ExecuteString("zz_outer_ctx", cmd.src_command, {
      textSource: "outer.cfg",
      fromServer: false,
    });

    assertEqual(snapshots.length, 3, "three snapshots");
    assertEqual(snapshots[0].source, cmd.src_command, "outer-before source");
    assertEqual(
      snapshots[0].textSource,
      "outer.cfg",
      "outer-before textSource",
    );
    assertEqual(snapshots[0].fromServer, false, "outer-before fromServer");
    assertEqual(
      snapshots[0].cmdFromServer,
      false,
      "outer-before Cmd_FromServer",
    );
    assertEqual(
      snapshots[0].cmdTextSource,
      "outer.cfg",
      "outer-before Cmd_TextSource",
    );

    assertEqual(snapshots[1].source, cmd.src_client, "inner source");
    assertEqual(snapshots[1].textSource, "inner.cfg", "inner textSource");
    assertEqual(snapshots[1].fromServer, true, "inner fromServer");
    assertEqual(snapshots[1].cmdFromServer, true, "inner Cmd_FromServer");
    assertEqual(
      snapshots[1].cmdTextSource,
      "stuffcmd",
      "inner Cmd_TextSource",
    );

    assertEqual(snapshots[2].source, cmd.src_command, "outer-after source");
    assertEqual(
      snapshots[2].textSource,
      "outer.cfg",
      "outer-after textSource restored",
    );
    assertEqual(
      snapshots[2].fromServer,
      false,
      "outer-after fromServer restored",
    );
    assertEqual(
      snapshots[2].cmdFromServer,
      false,
      "outer-after Cmd_FromServer restored",
    );
    assertEqual(
      snapshots[2].cmdTextSource,
      "outer.cfg",
      "outer-after Cmd_TextSource restored",
    );

    assertEqual(cmd_state.cmd_source, cmd.src_command, "top source restored");
    assertEqual(
      cmd_state.cmd_text_source,
      "console",
      "top textSource restored",
    );
    assertEqual(cmd_state.cmd_server_text, false, "top fromServer restored");
  } finally {
    cmd.Cmd_RemoveCommand("zz_outer_ctx");
  }
});

Deno.test("nested executeString and throw preserve scratch context for Cvar_Command and cvar commands", () => {
  const srvVar = new cvar.cvar_t(
    "test_cac_reent_srv",
    "0",
    false,
    false,
    SERVER_OK,
  );
  const localVar = new cvar.cvar_t("test_cac_reent_local", "0");
  cvar.Cvar_RegisterVariable(srvVar);
  cvar.Cvar_RegisterVariable(localVar);

  cmd.Cmd_AddCommand("zz_reent_throw", () => {
    throw new Error("boom");
  }, SERVER_OK);

  cmd.Cmd_AddCommand("zz_reent_outer", () => {
    // Nested server cvar command overwrites scratch #execCtx
    cmd.Cmd_ExecuteString("test_cac_reent_srv 7", cmd.src_command, {
      textSource: "inner.cfg",
      fromServer: true,
    });
    // Nested throwing command under different context must also restore in finally
    let threw = false;
    try {
      cmd.Cmd_ExecuteString("zz_reent_throw", cmd.src_client, {
        textSource: "throw.cfg",
        fromServer: true,
        csqcUntrusted: true,
      });
    } catch {
      threw = true;
    }
    assertEqual(threw, true, "inner throw propagated");
    assertEqual(cmd.Cmd_FromServer(), false, "fromServer restored after throw");
    assertEqual(
      cmd.Cmd_TextSource(),
      "outer.cfg",
      "textSource restored after throw",
    );
    // Subsequent cvar command inherits outer.cfg and fromServer=false
    cmd.Cmd_ExecuteString("inc test_cac_reent_local 3", cmd.src_command);
  });

  try {
    cmd.Cmd_ExecuteString("zz_reent_outer", cmd.src_command, {
      textSource: "outer.cfg",
      fromServer: false,
    });
    assertEqual(srvVar.string, "7", "nested server cvar set");
    assertEqual(srvVar.source, "stuffcmd", "nested server cvar source");
    assertEqual(localVar.string, "3", "outer cvar command updated");
    assertEqual(
      localVar.source,
      "outer.cfg",
      "outer cvar command preserved outer.cfg source",
    );
    assertEqual(cmd.Cmd_FromServer(), false, "top fromServer clean");
    assertEqual(cmd.Cmd_TextSource(), "console", "top textSource clean");
  } finally {
    cmd.Cmd_RemoveCommand("zz_reent_outer");
    cvar.Cvar_RestoreServerChanges();
    cvar.Cvar_Set("test_cac_reent_srv", "0");
    cvar.Cvar_Set("test_cac_reent_local", "0");
  }
});

Deno.test("remote server stuffcmd cvar.source parity for cvar commands, blocked commands, and SERVER_OK handlers", () => {
  const v = new cvar.cvar_t("test_cac_srv_src", "1", true, false, SERVER_OK);
  cvar.Cvar_RegisterVariable(v);

  cmd.Cmd_AddCommand("zz_srv_set_cvar", () => {
    cvar.Cvar_SetValue("test_cac_srv_src", 42);
  }, SERVER_OK);
  cmd.Cmd_AddCommand("zz_srv_reset_cvar", () => {
    cvar.Cvar_Reset("test_cac_srv_src");
  }, SERVER_OK);

  const key = Cvar_StorageKey(null, "test_cac_srv_src");
  try {
    // Establish a non-default player value and config source
    cmd.Cbuf_AddText("test_cac_srv_src 5\n", "config.cfg");
    cmd.Cbuf_Execute();
    assertEqual(v.string, "5", "player value");
    assertEqual(v.source, "config.cfg", "player source");

    // 1) Non-SERVER_OK cvar commands are blocked under Cbuf_AddServerText
    for (
      const blocked of [
        "set test_cac_srv_src 9",
        "seta test_cac_srv_src 9",
        "toggle test_cac_srv_src",
        "inc test_cac_srv_src",
        "cycle test_cac_srv_src 1 2 5",
        "cycleback test_cac_srv_src 1 2 5",
        "reset test_cac_srv_src",
        "resetall",
        "resetcfg",
      ]
    ) {
      cmd.Cbuf_AddServerText(blocked + "\n");
      cmd.Cbuf_Execute();
      assertEqual(v.string, "5", `blocked command kept value: ${blocked}`);
      assertEqual(
        v.source,
        "config.cfg",
        `blocked command kept source: ${blocked}`,
      );
    }

    // 2) Direct SERVER_OK cvar command from stuffcmd sets source="stuffcmd"
    cmd.Cbuf_AddServerText("test_cac_srv_src 9\n");
    cmd.Cbuf_Execute();
    assertEqual(v.string, "9", "server cvar command applied");
    assertEqual(v.source, "stuffcmd", "server cvar command source");
    assertEqual(localStorage.getItem(key), "5", "server value not persisted");

    // 3) SERVER_OK command calling Cvar_SetValue/Cvar_Reset directly under stuffcmd
    cmd.Cbuf_AddServerText("zz_srv_set_cvar\n");
    cmd.Cbuf_Execute();
    assertEqual(v.string, "42", "SERVER_OK handler Cvar_SetValue applied");
    assertEqual(v.source, "stuffcmd", "SERVER_OK handler source is stuffcmd");
    assertEqual(localStorage.getItem(key), "5", "handler value not persisted");

    cmd.Cbuf_AddServerText("zz_srv_reset_cvar\n");
    cmd.Cbuf_Execute();
    assertEqual(v.string, "1", "SERVER_OK handler Cvar_Reset applied");
    assertEqual(v.source, "stuffcmd", "SERVER_OK reset source is stuffcmd");

    // 4) Restore puts back both value and pre-server source
    cvar.Cvar_RestoreServerChanges();
    assertEqual(v.string, "5", "restored player value");
    assertEqual(v.source, "config.cfg", "restored player source");
  } finally {
    cvar.Cvar_RestoreServerChanges();
    cvar.Cvar_Set("test_cac_srv_src", "1");
    localStorage.removeItem(key);
  }
});

Deno.test("Cvar_RegisterVariable normalizes a plain CvarDesc in place", () => {
  const desc = { name: "test_cac_plain_desc", string: "3.5", value: 0 };
  cvar.Cvar_RegisterVariable(desc);
  const found = cvar.Cvar_FindVar("test_cac_plain_desc");
  assertEqual(found, desc, "registered same object reference in place");
  assertEqual(found.value, 3.5, "value parsed");
  assertEqual(found.default_string, "3.5", "default_string initialized");
  assertEqual(found.archive, false, "archive defaulted");
  assertEqual(found.server, false, "server defaulted");
  assertEqual(found.flags, 0, "flags defaulted");
  assertEqual(found.userdefined, false, "userdefined defaulted");
  assertEqual(found.seta, false, "seta defaulted");
  assertEqual(found.autocvar, false, "autocvar defaulted");
  assertEqual(found.source, "code", "source defaulted");
  assertEqual(
    found.source_before_server,
    "code",
    "source_before_server defaulted",
  );
  cvar.Cvar_Set("test_cac_plain_desc", "7");
  assertEqual(desc.value, 7, "caller reference sees updated value");
});

Deno.test("cvar_t constructor tolerates undefined or null initial string", () => {
  const fromUndef = new cvar.cvar_t("test_cac_undef", undefined);
  assertEqual(fromUndef.string, "", "undefined defaults to empty string");
  assertEqual(fromUndef.value, 0, "undefined numeric value is 0");

  const fromNull = new cvar.cvar_t("test_cac_null", null);
  assertEqual(fromNull.string, "", "null defaults to empty string");
  assertEqual(fromNull.value, 0, "null numeric value is 0");
});

Deno.test("a read-only cvar ignores the console and cvar_set", () => {
  const rom = new cvar.cvar_t("test_cac_rom", "1");
  rom.rom = true;
  cvar.Cvar_RegisterVariable(rom);

  run("test_cac_rom 2");
  run("set test_cac_rom 3");
  run("toggle test_cac_rom");
  cvar.Cvar_Set("test_cac_rom", "4"); // as QC's cvar_set does
  assertEqual(rom.string, "1", "unchanged");

  cvar.Cvar_SetROM("test_cac_rom", "5");
  assertEqual(rom.value, 5, "the engine's own write");
});
