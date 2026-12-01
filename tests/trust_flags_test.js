// The trust flags (cvar.js SERVER_OK, CLIENT_OK, URL_SAFE) replaced three
// name lists: cmd.js cmd_server_allowed (what a remote server's stuffcmd may
// run), sv_user.js SV_ClientCommandAllowed's own list (what a client may
// send) and url_config.js MENU_CVARS / OWN_CVARS (what a ?cfg. link may set).
// The old lists are frozen here, as they were before the flags, and a corpus
// runs through the old predicate and the new path: both must accept and
// refuse the same. The engine runs headless (server/headless_host.js), so the
// flags are the ones the real registrations carry.

import { headless_frame, headless_init } from "../server/headless_host.js";
import {
  Cbuf_IsEmpty,
  Cmd_Argc,
  Cmd_Argv,
  Cmd_ClientNames,
  cmd_functions,
  Cmd_ServerMayRun,
  Cmd_TokenizeString,
} from "../src/core/cmd.js";
import {
  CLIENT_OK,
  cvar_vars,
  SERVER_OK,
  URL_SAFE,
} from "../src/core/cvar.js";
import { SV_ClientCommandAllowed } from "../src/games/quake/sv_user.js";

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(message + ": got " + a + ", expected " + e);
}

// cmd.js cmd_server_allowed, frozen
const OLD_SERVER_ALLOWED = Object.freeze([
  "_movevars",
  "reconnect",
  "bf",
  "-attack",
  "fog",
  "r_skyfog",
  "color",
  "disconnect",
  "teamplay",
  "v_cshift",
  "sky",
  "sizeup",
  "sizedown",
  "-forward",
  "-strafe",
]);

// sv_user.js SV_ClientCommandAllowed's list (id's), frozen
const OLD_CLIENT_PREFIXES = Object.freeze([
  "status",
  "god",
  "notarget",
  "fly",
  "name",
  "noclip",
  "say",
  "say_team",
  "tell",
  "color",
  "kill",
  "pause",
  "spawn",
  "begin",
  "prespawn",
  "kick",
  "ping",
  "give",
  "ban",
]);

/** The old stuffcmd gate: the first token, lowercased, is on the list */
function oldServerMayRun(line) {
  Cmd_TokenizeString(line);
  if (Cmd_Argc() === 0) return null; // no command: neither gate runs
  return OLD_SERVER_ALLOWED.includes(Cmd_Argv(0).toLowerCase());
}

/** The new stuffcmd gate, as Cmd_ExecuteString runs it */
function newServerMayRun(line) {
  Cmd_TokenizeString(line);
  if (Cmd_Argc() === 0) return null;
  return Cmd_ServerMayRun(Cmd_Argv(0));
}

/** id's Q_strncasecmp test over the old list, as sv_user.js had it */
function oldClientCommandAllowed(s) {
  for (const name of OLD_CLIENT_PREFIXES) {
    const n = name.length;
    if (s.substring(0, n).toLowerCase() === name.substring(0, n)) return true;
  }
  return false;
}

/** The registered commands and cvars that carry flag, sorted */
function flagged(flag) {
  const names = [];
  for (let cmd = cmd_functions; cmd !== null; cmd = cmd.next) {
    if ((cmd.flags & flag) !== 0) names.push(cmd.name);
  }
  for (let v = cvar_vars; v !== null; v = v.next) {
    if ((v.flags & flag) !== 0) names.push(v.name);
  }
  return names.sort();
}

await headless_init();
// the startup configs queued by Host_Init run first (they hold a wait)
for (let i = 0; i < 10 && !Cbuf_IsEmpty(); i++) headless_frame();

Deno.test("SERVER_OK is on exactly the old cmd_server_allowed names", () => {
  assertEqual(flagged(SERVER_OK), [...OLD_SERVER_ALLOWED].sort(), "flagged");
});

Deno.test("CLIENT_OK is on exactly id's client list, but ban", () => {
  const expected = OLD_CLIENT_PREFIXES.filter((n) => n !== "ban").sort();
  assertEqual(flagged(CLIENT_OK), expected, "flagged");
  assertEqual([...Cmd_ClientNames()].sort(), expected, "Cmd_ClientNames");
  // ban is no registered command: SV_ClientCommandAllowed names it itself
  for (let cmd = cmd_functions; cmd !== null; cmd = cmd.next) {
    assertEqual(cmd.name.toLowerCase() === "ban", false, "ban registered");
  }
});

Deno.test("a stuffcmd line passes the new gate exactly when the old", () => {
  const corpus = [
    ...OLD_SERVER_ALLOWED,
    ...OLD_SERVER_ALLOWED.map((n) => n.toUpperCase()),
    ...OLD_SERVER_ALLOWED.map((n) => n[0].toUpperCase() + n.slice(1)),
    ...OLD_SERVER_ALLOWED.map((n) => n + " 1 2 3"),
    ...OLD_SERVER_ALLOWED.map((n) => "  " + n + "\t0.5"),
    ...OLD_SERVER_ALLOWED.map((n) => '"' + n + '" "x"'),
    ...OLD_SERVER_ALLOWED.map((n) => n + "x"),
    ...OLD_CLIENT_PREFIXES,
    "fog 0.05 0.3 0.3 0.3",
    "r_skyfog 0",
    "R_SKYFOG 0",
    "teamplay 1",
    "TEAMPLAY",
    "v_cshift 0 0 0 0",
    "sky unit1_",
    "+attack",
    "+forward",
    "+strafe",
    "-back",
    "-ATTACK",
    "bind q quit",
    "alias zz quit",
    "unbindall",
    "exec autoexec.cfg",
    "connect evil.example",
    "quit",
    "writeconfig",
    "host_writeconfig",
    "cmd say hi",
    "set foo 1",
    "seta foo 1",
    "gl_texturemode GL_NEAREST",
    "sv_cheats 1",
    "developer 1",
    "name x",
    "say hi",
    "god",
    "status",
    "webmcp 1",
    "fogx",
    "bfa",
    "sizeup2",
    "_movevarsx",
    "",
    "   ",
    "// bf",
    "Kill", // KELVIN SIGN, lowercases to k
  ];
  for (const line of corpus) {
    assertEqual(newServerMayRun(line), oldServerMayRun(line), line);
  }
});

Deno.test("a client's stringcmd is allowed exactly when id's list allowed it", () => {
  const corpus = [
    ...OLD_CLIENT_PREFIXES,
    ...OLD_CLIENT_PREFIXES.map((n) => n.toUpperCase()),
    ...OLD_CLIENT_PREFIXES.map((n) => n[0].toUpperCase() + n.slice(1)),
    ...OLD_CLIENT_PREFIXES.map((n) => n + " some args"),
    ...OLD_CLIENT_PREFIXES.map((n) => n + "x"),
    ...OLD_CLIENT_PREFIXES.map((n) => n.slice(0, -1)),
    ...OLD_SERVER_ALLOWED,
    "sayfoo",
    "statusx",
    "godmode",
    "SAYFOO",
    "say_team hi",
    "sa",
    "banana",
    "BAN 1.2.3.4",
    "ba",
    "kickall",
    "pingx",
    "givex",
    "quit",
    "bind q quit",
    "alias",
    "exec",
    "connect",
    "map e1m1",
    "changelevel e1m2",
    "restart",
    "sv_cheats 1",
    "rcon x",
    "cmd say",
    " say hi",
    "\tsay",
    "",
    "Kill", // KELVIN SIGN: "Kill" to toLowerCase, as in the old test
    "İstatus", // LATIN CAPITAL I WITH DOT: two code units lowercased
  ];
  for (const s of corpus) {
    assertEqual(
      SV_ClientCommandAllowed(s),
      oldClientCommandAllowed(s),
      JSON.stringify(s),
    );
  }
});

Deno.test("URL_SAFE is on no command", () => {
  for (let cmd = cmd_functions; cmd !== null; cmd = cmd.next) {
    assertEqual((cmd.flags & URL_SAFE) !== 0, false, cmd.name);
  }
});
