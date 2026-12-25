// cmd.ts: the command buffer (cbufInsertText, cbufExecute and its size).

import { assertEqual } from "../support/assert.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const print = await import("../../src/console/print.ts");
const tokenizeModule = await import("../../src/util/tokenize.ts");
await import("../../src/fs/game_files.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const zone = await import("../../src/console/flush_command.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
await import("../../src/server/physics.ts");
const demo = await import("../../src/client/net/demo.ts");
const { TC_InitClMain } = await import("../support/client_bind.ts");
await TC_InitClMain();
const { TC_BindClientHost } = await import("../support/client_host_bind.ts");
const cl_main = await import("../../src/client/connection.ts");
TC_BindClientHost({
  clDisconnect: cl_main.clDisconnect,
  clEstablishConnection: cl_main.clEstablishConnection,
  clNextDemo: cl_main.clNextDemo,
  clStopPlayback: demo.clStopPlayback,
});
const sprintf_ns = await import("../../src/console/sprintf.ts");
const cbuf = await import("../../src/console/cbuf.ts");
const cmdArgs = await import("../../src/console/cmd_args.ts");

const printed: string[] = [];

print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

function output(fn: () => void): string {
  printed.length = 0;
  fn();
  return printed.join("");
}

zone.memoryInit();

cmd.cbufInit();

cmd.cmdInit();

hostInitCommands(quakeGame);

// a command that records its arguments
const ran: string[] = [];

cmd.cmdAddCommand("zz_record", () => ran.push(cmd.cmdArgs() ?? ""));

const argv1: string[] = [];
cmd.cmdAddCommand(
  "zz_argv",
  () => argv1.push(cmd.cmdArgv(1) + "#" + cmd.cmdArgc()),
);

Deno.test("an argescape string is one argument of one command, whatever it holds", () => {
  const texts = [
    "plain",
    'say "hi" now',
    'a"; zz_record evil; "b',
    'x\\"; zz_record evil //',
    "line\nbreak\r\ttab $cvar 'q'",
    '"',
    "\\",
    'a\\"b;c',
  ];
  for (const t of texts) {
    const escaped = /[\r\n"]/.test(t) ?
      '\\"' + t.replace(/[\n\r\t'"\\$]/g, (c) =>
        ({
          "\n": "\\n",
          "\r": "\\r",
          "\t": "\\t",
          "'": "\\'",
          '"': '\\"',
          "\\": "\\\\",
          $: "\\$",
        })[c] ?? c) +
      '"' :
      '"' + t + '"';
    argv1.length = 0;
    ran.length = 0;
    cmd.cbufAddText("zz_argv " + escaped + "; zz_argv next\n");
    cmd.cbufExecute();
    assertEqual(argv1.join("|"), t + "#2|next#2", JSON.stringify(t));
    assertEqual(ran.length, 0, "no injected command: " + JSON.stringify(t));
  }
});

Deno.test("argescape strings joined without a space stay inside their command", () => {
  const e = (t: string) => '\\"' + t.replace(/[\\"]/g, (c) => "\\" + c) + '"';
  const s = 'x"; zz_record evil; "y';
  const joined = [
    "zz_argv " + e(s) + e(s),
    'zz_argv "pre"' + e(s),
    "zz_argv (" + e(s) + ")",
    "zz_argv k:" + e(s),
  ];
  for (const line of joined) {
    argv1.length = 0;
    ran.length = 0;
    cmd.cbufAddText(line + "; zz_argv next\n");
    cmd.cbufExecute();
    assertEqual(ran.length, 0, "no injected command: " + line);
    assertEqual(argv1.length, 2, line);
  }
});

function execute(text: string): string[] {
  ran.length = 0;
  cmd.cbufAddText(text);
  cmd.cbufExecute();
  return ran.slice();
}

Deno.test("Cbuf_InsertText adds a newline, so a file without one ends its last command (QuakeSpasm)", () => {
  ran.length = 0;
  cmd.cbufAddText("zz_record b\n");
  cmd.cbufInsertText("zz_record a");
  cmd.cbufExecute();
  assertEqual(ran.join("|"), "a|b", "two commands");
});

Deno.test("Cbuf_Execute: a ; after a // comment does not split (Ironwail)", () => {
  assertEqual(
    execute("zz_record a // note; zz_record b\n").join("|"),
    "a // note; zz_record b",
    "commented ;",
  );
  assertEqual(
    execute("zz_record a; zz_record b\n").join("|"),
    "a|b",
    "plain ;",
  );
  assertEqual(
    execute('zz_record "x//y"; zz_record b\n').join("|"),
    '"x//y"|b',
    "// inside quotes",
  );
  assertEqual(
    execute("zz_record wts://h:1/x;zz_record b\n").join("|"),
    "wts://h:1/x|b",
    "// inside a word",
  );
});

Deno.test("the command buffer holds 1<<18 bytes (QuakeSpasm/Ironwail)", () => {
  const long = "zz_record " + "a".repeat(100000) + "\n";
  const out = output(() => execute(long));
  assertEqual(out.includes("overflow"), false, "no overflow");
  assertEqual(ran.length, 1, "ran");
  assertEqual(ran[0].length, 100000, "whole argument");
});

Deno.test("Cmd_FindCommand picks the newest registration ignoring case, and Cmd_RemoveCommand restores the older twin", () => {
  const hits: string[] = [];
  cmd.cmdAddCommand("zz_CaseCmd", () => hits.push("older"));
  cmd.cmdAddCommand("zz_casecmd", () => hits.push("newer"));
  try {
    assertEqual(
      cmd.cmdFindCommand("ZZ_CASECMD")?.name,
      "zz_casecmd",
      "newest wins",
    );
    cmd.cmdExecuteString("ZZ_CASECMD", cmd_state.srcCommand);
    assertEqual(hits.join(","), "newer", "runs newest");

    cmd.cmdRemoveCommand("zz_casecmd");
    assertEqual(
      cmd.cmdFindCommand("ZZ_CASECMD")?.name,
      "zz_CaseCmd",
      "older twin restored",
    );
    cmd.cmdExecuteString("zz_casecmd", cmd_state.srcCommand);
    assertEqual(hits.join(","), "newer,older", "runs restored twin");

    cmd.cmdRemoveCommand("zz_CaseCmd");
    assertEqual(cmd.cmdFindCommand("zz_casecmd"), null, "removed completely");
  } finally {
    cmd.cmdRemoveCommand("zz_casecmd");
    cmd.cmdRemoveCommand("zz_CaseCmd");
  }
});

Deno.test("CommandBuffer handles window advance, lazy compaction, and overflow", () => {
  const buf = new cbuf.CommandBuffer(32);
  const lines: unknown[][] = [];

  // Fill part of the buffer, consume first line with wait() so head > 0
  buf.addText("alpha\nbeta\n", "a.cfg");
  buf.execute((line, source, mark) => {
    lines.push([line, source, mark]);
    if (line === "alpha") buf.wait();
  });
  assertEqual(lines.length, 1, "stopped on wait");
  assertEqual(lines[0][0], "alpha", "first line");
  assertEqual(lines[0][1], "a.cfg", "source tag");
  assertEqual(buf.isEmpty(), false, "beta remains");

  // Append enough that tail + len > maxsize while active + len < maxsize -> lazy compact
  buf.addText("0123456789012345678901\n", "b.cfg");

  // Overflow leaves buffer intact
  const overflowOut = output(() => buf.addText("overflow!\n"));
  assertEqual(overflowOut, "Cbuf_AddText: overflow\n", "overflow warning");
  const markedOut = output(() =>
    buf.addMarkedText("overflow!\n", cbuf.CMD_MARK_SERVER)
  );
  assertEqual(markedOut, "Cbuf_AddText: overflow\n", "server text overflow");

  buf.execute((line, source, mark) => lines.push([line, source, mark]));
  assertEqual(buf.isEmpty(), true, "empty after execute");
  assertEqual(lines.length, 3, "all three lines ran");
  assertEqual(lines[1][0], "beta", "second line");
  assertEqual(lines[1][1], "a.cfg", "second line kept original tag");
  assertEqual(lines[2][0], "0123456789012345678901", "third line");
  assertEqual(lines[2][1], "b.cfg", "third line tag");
});

Deno.test("CommandBuffer dropSource drops one source's text and keeps the rest in order", () => {
  const buf = new cbuf.CommandBuffer(32);
  const lines: string[] = [];
  const run = (line: string) => {
    lines.push(line);
    if (line === "wait") buf.wait();
  };
  buf.addText("wait;held\n", "qc");
  buf.execute(run);
  buf.addText("one\n", "a.cfg");
  buf.addText("late\n", "qc");
  buf.addText("two\n");
  buf.dropSource("qc");
  assertEqual(buf.length, "one\ntwo\n".length, "the dropped text's room");
  buf.execute(run);
  assertEqual(lines.join(), "wait,one,two", "what ran");
  assertEqual(buf.isEmpty(), true, "nothing left");
});

Deno.test("CommandBuffer insertText uses headroom when available and shifts in place otherwise", () => {
  const buf = new cbuf.CommandBuffer(64);
  const events: string[] = [];

  // 1) Headroom path: consume a long first line, pause, then insert short line
  buf.addText("first_long_command\ntrailing\n", "outer.cfg");
  buf.execute((line, source) => {
    events.push(`${source}:${line}`);
    if (line === "first_long_command") {
      buf.insertText("inserted", "inner.cfg");
    }
  });
  assertEqual(
    events.join("|"),
    "outer.cfg:first_long_command|inner.cfg:inserted|outer.cfg:trailing",
    "headroom insert order and source tags",
  );

  // 2) Shift path: head is 0, insert before existing content
  events.length = 0;
  buf.addText("second\n", "second.cfg");
  buf.insertText("first", "first.cfg");
  buf.execute((line, source) => events.push(`${source}:${line}`));
  assertEqual(
    events.join("|"),
    "first.cfg:first|second.cfg:second",
    "shift insert order and source tags",
  );

  // 3) Insert overflow guard
  const small = new cbuf.CommandBuffer(16);
  small.addText("1234567890\n");
  const err = output(() => small.insertText("abcdef"));
  assertEqual(err, "Cbuf_InsertText: overflow\n", "insert overflow warning");
  events.length = 0;
  small.execute((line) => events.push(line));
  assertEqual(events.join("|"), "1234567890", "existing text preserved");
});

Deno.test("CommandBuffer propagates server and CSQC marks across semicolons and handles 0x80..0x9F + 100KB lines", () => {
  const buf = new cbuf.CommandBuffer();
  const ran: [line: string, mark: number][] = [];

  buf.addText("local_cmd");
  buf.addMarkedText("srv_a; srv_b; srv_c\nsrv_d\n", cbuf.CMD_MARK_SERVER);
  buf.addMarkedText("csqc_a; csqc_b;\n", cbuf.CMD_MARK_CSQC);
  buf.execute((line, _source, mark) => ran.push([line.trim(), mark]));

  assertEqual(ran.length, 8, "line count including trailing empty after ;");
  assertEqual(ran[0][0], "local_cmd", "local before server");
  assertEqual(ran[0][1], cbuf.CMD_MARK_NONE, "local unmarked");
  assertEqual(ran[1][0], "srv_a", "srv_a");
  assertEqual(ran[1][1], cbuf.CMD_MARK_SERVER, "srv_a marked");
  assertEqual(ran[2][0], "srv_b", "srv_b");
  assertEqual(ran[2][1], cbuf.CMD_MARK_SERVER, "srv_b propagated");
  assertEqual(ran[3][0], "srv_c", "srv_c");
  assertEqual(ran[3][1], cbuf.CMD_MARK_SERVER, "srv_c propagated");
  assertEqual(ran[4][0], "srv_d", "srv_d");
  assertEqual(ran[4][1], cbuf.CMD_MARK_SERVER, "srv_d marked");
  assertEqual(ran[5][0], "csqc_a", "csqc_a");
  assertEqual(ran[5][1], cbuf.CMD_MARK_CSQC, "csqc_a marked");
  assertEqual(ran[6][0], "csqc_b", "csqc_b");
  assertEqual(ran[6][1], cbuf.CMD_MARK_CSQC, "csqc_b propagated");
  assertEqual(ran[7][0], "", "empty segment after trailing semicolon");
  assertEqual(ran[7][1], cbuf.CMD_MARK_CSQC, "trailing segment stays marked");

  // 0x80..0x9F bytes must round-trip 1-to-1 (not windows-1252 decoded)
  let raw = "echo ";
  for (let b = 0x80; b <= 0x9F; b++) raw += String.fromCharCode(b);
  let decoded = "";
  buf.addText(raw + "\n");
  buf.execute((line) => {
    decoded = line;
  });
  assertEqual(decoded, raw, "0x80..0x9F preserved 1-to-1");

  // 100KB line decodes without call-stack overflow
  const huge = "say " + "z".repeat(100000);
  let hugeOut = "";
  buf.addText(huge + "\n");
  buf.execute((line) => {
    hugeOut = line;
  });
  assertEqual(hugeOut.length, huge.length, "100KB line length");
  assertEqual(hugeOut, huge, "100KB line exact content");
});

Deno.test("CommandLine matches COM_Parse grammar across quotes, comments, punctuation, MAX_ARGS, and CheckParm", () => {
  // Reference tokenizer using common.comParse directly
  function refTokenize(text: string) {
    const tokens: string[] = [];
    let args: string | null = null;
    let pos = 0;
    const state = { comToken: "" };
    while (true) {
      while (
        pos < text.length && text.charCodeAt(pos) <= 32 &&
        text.charAt(pos) !== "\n"
      ) {
        pos++;
      }
      if (pos >= text.length || text.charAt(pos) === "\n") break;
      if (tokens.length === 1) args = text.substring(pos);
      const rem = tokenizeModule.comParse(text.substring(pos), state);
      if (rem === null) break;
      pos = text.length - rem.length;
      if (tokens.length < 80) tokens.push(state.comToken);
    }
    return { tokens, args };
  }

  const samples = [
    "",
    "   \t  \nignored",
    "say hello world",
    'bind "F1" "say hello; wait"',
    'echo "unterminated quote',
    "foo // line comment\nbar baz",
    "foo /* block comment */ bar /* unclosed",
    "cmd {a}(b)'c' :leading mid:colon https://example.com:4433/room",
    "cmd " + Array.from({ length: 85 }, (_, i) => `a${i}`).join(" "),
  ];

  const cl = new cmdArgs.CommandLine();
  for (const sample of samples) {
    const ref = refTokenize(sample);
    cl.tokenize(sample);
    assertEqual(
      cl.argc,
      ref.tokens.length,
      `argc for ${JSON.stringify(sample)}`,
    );
    assertEqual(cl.args, ref.args, `args for ${JSON.stringify(sample)}`);
    for (let i = 0; i < ref.tokens.length; i++) {
      assertEqual(
        cl.argv(i),
        ref.tokens[i],
        `argv(${i}) for ${JSON.stringify(sample)}`,
      );
    }
    assertEqual(cl.argv(-1), "", "negative argv returns empty");
    assertEqual(cl.argv(cl.argc), "", "out-of-range argv returns empty");
  }
});

Deno.test("CommandBuffer handles partial lines across addText calls and addMarkedText separation", () => {
  const buf = new cbuf.CommandBuffer();
  const lines: unknown[][] = [];

  // Partial line split across consecutive addText calls
  buf.addText("zz_record ", "split.cfg");
  buf.addText("hello\n", "other.cfg");
  buf.execute((line, source, mark) => lines.push([line, source, mark]));
  assertEqual(lines.length, 1, "merged into one line");
  assertEqual(lines[0][0], "zz_record hello", "joined line text");
  assertEqual(lines[0][1], "split.cfg", "keeps first chunk source");
  assertEqual(lines[0][2], cbuf.CMD_MARK_NONE, "unmarked");

  // Unterminated local text separated from following marked server text
  lines.length = 0;
  buf.addText("local_partial");
  buf.addMarkedText("srv_cmd\n", cbuf.CMD_MARK_SERVER);
  buf.execute((line, _source, mark) => lines.push([line, mark]));
  assertEqual(lines.length, 2, "separated into two lines");
  assertEqual(lines[0][0], "local_partial", "local line");
  assertEqual(lines[0][1], cbuf.CMD_MARK_NONE, "local unmarked");
  assertEqual(lines[1][0], "srv_cmd", "server line");
  assertEqual(lines[1][1], cbuf.CMD_MARK_SERVER, "server marked");
});

Deno.test("CommandBuffer carries marks across semicolons even across chunk boundaries", () => {
  const buf = new cbuf.CommandBuffer();
  const lines: unknown[][] = [];

  // Marked fragment continued by unmarked text containing ';' and a subsequent local line
  buf.addMarkedText("srv_part", cbuf.CMD_MARK_SERVER);
  buf.addText("1; srv_part2\nlocal_after\n", "local.cfg");
  buf.execute((line, source, mark) => lines.push([line.trim(), source, mark]));

  assertEqual(lines.length, 3, "three commands");
  assertEqual(lines[0][0], "srv_part1", "first marked fragment");
  assertEqual(lines[0][2], cbuf.CMD_MARK_SERVER, "first marked");
  assertEqual(lines[1][0], "srv_part2", "after semicolon on same line");
  assertEqual(lines[1][2], cbuf.CMD_MARK_SERVER, "inherited server mark");
  assertEqual(lines[2][0], "local_after", "next line after newline");
  assertEqual(lines[2][1], "local.cfg", "next line keeps its source");
  assertEqual(lines[2][2], cbuf.CMD_MARK_NONE, "next line is unmarked");
});

Deno.test("CommandBuffer wait pauses mid-chunk and insertText runs ahead of remaining commands", () => {
  const buf = new cbuf.CommandBuffer();
  const ran: string[] = [];

  buf.addText("a; b; c\nd\n", "main.cfg");
  buf.execute((line, source) => {
    ran.push(`${source}:${line.trim()}`);
    if (line.trim() === "a") {
      buf.insertText("alias_1; alias_2", "alias.cfg");
    }
    if (line.trim() === "alias_1") {
      buf.wait();
    }
  });

  assertEqual(
    ran.join("|"),
    "main.cfg:a|alias.cfg:alias_1",
    "paused right after alias_1",
  );
  assertEqual(buf.isEmpty(), false, "remaining commands queued");

  buf.execute((line, source) => ran.push(`${source}:${line.trim()}`));
  assertEqual(
    ran.join("|"),
    "main.cfg:a|alias.cfg:alias_1|alias.cfg:alias_2|main.cfg:b|main.cfg:c|main.cfg:d",
    "resumed alias_2 then remaining mid-chunk commands in order",
  );
  assertEqual(buf.isEmpty(), true, "empty after resume");
});

Deno.test("a qcinterceptable command is the QC hook's first, a client's line is not", () => {
  const ran: string[] = [];
  cmd.cmdAddCommand("cmdtest_icept", () => ran.push("engine"), 0, true);
  cmd.cmdAddCommand("cmdtest_plain", () => ran.push("plain"));
  cmd.cmdAddCommand("cmdtest_qconly", null, 0, true);
  let answer = true;
  cmd.cmdSetQcConsoleHook((text) => {
    ran.push("hook " + text);
    return answer;
  });
  try {
    cmd.cmdExecuteString("cmdtest_icept a b", cmd_state.srcCommand);
    cmd.cmdExecuteString("cmdtest_plain", cmd_state.srcCommand);
    assertEqual(ran.join(","), "hook cmdtest_icept a b,plain");

    ran.length = 0;
    answer = false;
    cmd.cmdExecuteString("cmdtest_icept", cmd_state.srcCommand);
    assertEqual(ran.join(","), "hook cmdtest_icept,engine");

    // a command only the program answers: refused when it doesn't
    ran.length = 0;
    const out = output(() =>
      cmd.cmdExecuteString("cmdtest_qconly x", cmd_state.srcCommand)
    );
    assertEqual(out, 'gamecode not running, cannot "cmdtest_qconly"\n');
    assertEqual(ran.join(","), "hook cmdtest_qconly x");

    // a line a client sent is the engine's
    ran.length = 0;
    cmd.cmdExecuteString("cmdtest_icept", cmd_state.srcClient);
    assertEqual(ran.join(","), "engine");
  } finally {
    cmd.cmdSetQcConsoleHook(null);
    cmd.cmdRemoveCommand("cmdtest_icept");
    cmd.cmdRemoveCommand("cmdtest_plain");
    cmd.cmdRemoveCommand("cmdtest_qconly");
  }
});
