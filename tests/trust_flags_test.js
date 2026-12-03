// The trust flags (cvar.ts SERVER_OK, CLIENT_OK, URL_SAFE) replaced three
// name lists: cmd.ts cmd_server_allowed (what a remote server's stuffcmd may
// run), sv_user.ts SV_ClientCommandAllowed's own list (what a client may
// send) and url_config.ts MENU_CVARS / OWN_CVARS (what a ?cfg. link may set).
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
  Cmd_ServerMayRun,
  Cmd_TokenizeString,
} from "../src/core/cmd.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_SetTransient,
  cvar_t,
} from "../src/core/cvar.ts";
import { CLIENT_OK, SERVER_OK, URL_SAFE } from "../src/platform/trust.ts";
import { SV_ClientCommandAllowed } from "../src/core/server/sv_user.ts";
import {
  URLCFG_CVARS,
  URLCfg_Parse,
  URLCfg_ParseCvarValue,
} from "../src/platform/browser/url_config.ts";
import { TD_WithBasePak } from "./test_data.js";
import { cmd_state } from "../src/core/cmd_state.ts";
import { cvar_state } from "../src/core/cvar_state.ts";

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(message + ": got " + a + ", expected " + e);
}

// cmd.ts cmd_server_allowed, frozen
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

// sv_user.ts SV_ClientCommandAllowed's list (id's), frozen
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

// url_config.ts MENU_CVARS and the keys of OWN_CVARS, frozen
// deno-fmt-ignore
const OLD_URL_CVARS = Object.freeze([
  "scr_sbarscale", "scr_conscale", "scr_menuscale", "scr_sbaralpha",
  "scr_showfps", "scr_clock", "host_maxfps", "con_notifytime",
  "scr_centertime", "con_logcenterprint", "scr_printspeed", "scr_conspeed",
  "showpause", "showturtle", "vid_dprcap", "vid_dynres", "gl_farclip",
  "gl_texture_anisotropy", "r_wateralpha", "r_lavaalpha", "r_slimealpha",
  "r_telealpha", "r_waterwarp", "r_dynamic", "gl_flashblend", "r_lerpmodels",
  "r_lerpmove", "gl_doubleeys", "r_shadows", "r_mirroralpha",
  "gl_cshiftpercent", "gl_cshiftpercent_contents", "gl_cshiftpercent_damage",
  "gl_cshiftpercent_bonus", "gl_cshiftpercent_powerup", "gl_polyblend",
  "gl_nocolors", "gl_picmip", "gl_max_size", "gl_playermip", "fov",
  "cl_gun_fovscale", "r_drawviewmodel", "v_gunkick", "v_kickpitch",
  "v_kickroll", "v_kicktime", "cl_bob", "cl_bobcycle", "cl_bobup",
  "cl_rollangle", "cl_rollspeed", "v_idlescale", "cl_maxpitch", "cl_minpitch",
  "v_centermove", "v_centerspeed", "chase_active", "chase_back", "chase_up",
  "chase_right", "cl_sidespeed", "cl_upspeed", "cl_yawspeed", "cl_pitchspeed",
  "cl_movespeedkey", "cl_anglespeedkey", "m_filter", "in_rawmouse", "m_yaw",
  "m_forward", "m_side", "gp_look_yaw", "gp_look_pitch", "joy_deadzone_move",
  "joy_deadzone_look", "joy_outer_threshold_move", "joy_outer_threshold_look",
  "joy_exponent_move", "joy_exponent", "xr_snapturn", "xr_turnspeed",
  "ambient_level", "ambient_fade",
  // OWN_CVARS
  "viewsize", "gamma", "contrast", "crosshair", "scr_crosshairscale",
  "r_particles", "r_viewmodel_quake", "volume", "bgmvolume", "sensitivity",
  "m_pitch", "lookspring", "lookstrafe", "cl_alwaysrun", "cl_forwardspeed",
  "cl_backspeed",
]);

/** The cvar object literals of a file, by name, as source text */
function literalsOf(path) {
  const source = Deno.readTextFileSync(new URL(path, import.meta.url));
  const found = new Map();
  for (const m of source.matchAll(/\{\s*name: "(\w+)",[^{}]*\}/g)) {
    found.set(m[1], m[0]);
  }
  return found;
}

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

/** id's Q_strncasecmp test over the old list, as sv_user.ts had it */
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
  for (let cmd = cmd_state.cmd_functions; cmd !== null; cmd = cmd.next) {
    if ((cmd.flags & flag) !== 0) names.push(cmd.name);
  }
  for (let v = cvar_state.cvar_vars; v !== null; v = v.next) {
    if ((v.flags & flag) !== 0) names.push(v.name);
  }
  return names.sort();
}

await TD_WithBasePak((pak) => headless_init({ pak }));
// The headless host has no renderer (docs/engine-interfaces.md decision 4),
// so the renderer's cvars and commands (R_Init) are registered here, as the
// browser client's Renderer.init does.
await (await import("../src/render/three_renderer.ts")).createThreeRenderer()
  .renderer.init();
// the startup configs queued by Host_Init run first (they hold a wait)
for (let i = 0; i < 10 && !Cbuf_IsEmpty(); i++) headless_frame();

Deno.test("SERVER_OK is on exactly the old cmd_server_allowed names", () => {
  assertEqual(flagged(SERVER_OK), [...OLD_SERVER_ALLOWED].sort(), "flagged");
});

Deno.test("CLIENT_OK is on exactly id's client list, but ban", () => {
  // and setpos, which QuakeSpasm added to id's list (sv_user.c)
  const expected = [
    ...OLD_CLIENT_PREFIXES.filter((n) => n !== "ban"),
    "setpos",
  ].sort();
  assertEqual(flagged(CLIENT_OK), expected, "flagged");
  assertEqual([...Cmd_ClientNames()].sort(), expected, "Cmd_ClientNames");
  // ban is no registered command: SV_ClientCommandAllowed names it itself
  for (let cmd = cmd_state.cmd_functions; cmd !== null; cmd = cmd.next) {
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

Deno.test("URL_SAFE cvars and url_config.ts value checks are the same names", () => {
  const checks = Object.keys(URLCFG_CVARS).sort();
  const flaggedNames = flagged(URL_SAFE);
  const noFlag = checks.filter((n) => !flaggedNames.includes(n));
  const noCheck = flaggedNames.filter((n) => !checks.includes(n));
  assertEqual(noFlag, [], "a url_config.ts value check without URL_SAFE");
  assertEqual(noCheck, [], "a URL_SAFE cvar without a url_config.ts check");
  assertEqual(checks, [...OLD_URL_CVARS].sort(), "the old url_config names");
});

Deno.test("webmcp keeps its own gate, outside the trust flags", () => {
  // webmcp.ts registers its cvar only in a browser: read the definition
  const webmcp = literalsOf("../src/platform/browser/webmcp.ts").get("webmcp");
  assertEqual(webmcp !== undefined, true, "webmcp cvar found");
  assertEqual(/flags:/.test(webmcp), false, "webmcp has no trust flag");
});

/** The old ?cfg. path: on the old list, and its value passes the check */
function oldUrlAccepts(name, raw) {
  return OLD_URL_CVARS.includes(name) &&
    URLCfg_ParseCvarValue(name, raw).error === undefined;
}

/**
 * The new ?cfg. path: URLCfg_Parse passes it and Cvar_SetTransient would
 * take it (a registered URL_SAFE cvar)
 */
function newUrlAccepts(name, raw) {
  const cfg = URLCfg_Parse(new URLSearchParams([["cfg." + name, raw]]));
  if (cfg.cvars.length !== 1) return false;
  const v = Cvar_FindVar(name);
  return v !== null && (v.flags & URL_SAFE) !== 0;
}

Deno.test("a ?cfg. parameter is accepted exactly when the old list accepted it", () => {
  const names = [
    ...OLD_URL_CVARS,
    ...OLD_URL_CVARS.map((n) => n.toUpperCase()),
    ...OLD_URL_CVARS.map((n) => n + "x"),
    ...OLD_SERVER_ALLOWED,
    ...OLD_CLIENT_PREFIXES,
    "webmcp",
    "vid_quality",
    "scr_ofsx",
    "sv_cheats",
    "sv_gravity",
    "developer",
    "host_timescale",
    "_cl_name",
    "cl_shownet",
    "rcon_password",
    "bind",
    "alias",
    "exec",
    "",
    "__proto__",
    "constructor",
    "toString",
  ];
  const values = ["1", "0", "0.5", "100", "-1", "abc", "1e2", "", "1;quit"];
  for (const name of names) {
    for (const raw of values) {
      assertEqual(
        newUrlAccepts(name, raw),
        oldUrlAccepts(name, raw),
        "cfg." + name + "=" + JSON.stringify(raw),
      );
    }
  }
  const cfg = URLCfg_Parse("?cfg.webmcp=1");
  assertEqual(cfg.cvars, [], "?cfg.webmcp=1 is refused");
});

Deno.test("Cvar_SetTransient refuses a cvar without URL_SAFE", () => {
  const plain = new cvar_t("zz_trust_plain", "5");
  const safe = new cvar_t("zz_trust_safe", "5", false, false, URL_SAFE);
  const literal = { name: "zz_trust_literal", string: "5", value: 5 };
  Cvar_RegisterVariable(plain);
  Cvar_RegisterVariable(safe);
  Cvar_RegisterVariable(literal);
  assertEqual(literal.flags, 0, "a literal without flags is untrusted");
  Cvar_SetTransient("zz_trust_plain", "7");
  Cvar_SetTransient("zz_trust_literal", "7");
  Cvar_SetTransient("zz_trust_safe", "7");
  assertEqual(
    [plain.string, literal.string, safe.string],
    ["5", "5", "7"],
    "only the URL_SAFE cvar is set",
  );
  for (const name of ["sv_cheats", "sv_gravity", "developer"]) {
    const v = Cvar_FindVar(name);
    if (v === null) continue;
    const before = v.string;
    Cvar_SetTransient(name, "999");
    assertEqual(v.string, before, name + " unchanged");
  }
});

Deno.test("URL_SAFE is on no command", () => {
  for (let cmd = cmd_state.cmd_functions; cmd !== null; cmd = cmd.next) {
    assertEqual((cmd.flags & URL_SAFE) !== 0, false, cmd.name);
  }
});
