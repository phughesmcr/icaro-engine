// The trust flags (cvar.ts SERVER_OK, CLIENT_OK, URL_SAFE) replaced three
// name lists: cmd.ts cmd_server_allowed (what a remote server's stuffcmd may
// run), client_messages.ts svClientCommandAllowed's own list (what a client may
// send) and url_config.ts MENU_CVARS / OWN_CVARS (what a ?cfg. link may set).
// The old lists are frozen here, as they were before the flags, and a corpus
// runs through the old predicate and the new path: both must accept and
// refuse the same. The engine runs headless (apps/headless/host.ts), so the
// flags are the ones the real registrations carry.

import { assertJson } from "../support/assert.ts";
import type { CvarDesc } from "../../src/platform/cvar_desc.ts";
import { headlessFrame, headlessInit } from "../../apps/headless/host.ts";
import { fixedGame } from "../../src/games/client_registry.ts";
import {
  cbufIsEmpty,
  cmdArgc,
  cmdArgv,
  cmdClientNames,
  cmdServerMayRun,
  cmdTokenizeString,
} from "../../src/console/cmd.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetTransient,
} from "../../src/console/cvar.ts";
import { Cvar } from "../../src/console/cvar_registry.ts";
import { CLIENT_OK, SERVER_OK, URL_SAFE } from "../../src/platform/trust.ts";
import { svClientCommandAllowed } from "../../src/server/client_messages.ts";
import {
  URLCFG_CVARS,
  urlCfgParse,
  urlCfgParseCvarValue,
} from "../../src/platform/browser/url_config.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { cmdState } from "../../src/console/cmd_state.ts";
import { cvarState } from "../../src/console/cvar_state.ts";
// The menu's cvars in the ?cfg. allowlist, as the page's compose.ts puts them
const { urlCfgAddMenuCvars } = await import(
  "../../src/platform/browser/url_config.ts"
);
const { advancedPages } = await import("../../src/ui/menu/cvars.ts");
urlCfgAddMenuCvars(advancedPages);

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
  "skyroom",
  "sizeup",
  "sizedown",
  "-forward",
  "-strafe",
]);

// client_messages.ts svClientCommandAllowed's list (id's), frozen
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
// (hudstyle was added with its menu row)
// deno-fmt-ignore
const OLD_URL_CVARS = Object.freeze([
  "scr_sbarscale", "scr_conscale", "scr_menuscale", "hudstyle", "scr_sbaralpha",
  "scr_showfps", "scr_clock", "host_maxfps", "con_notifytime",
  "scr_centertime", "con_logcenterprint", "scr_printspeed", "scr_conspeed",
  "showpause", "showturtle", "vid_viewlimit", "vid_dynres", "gl_farclip",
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

/** The old stuffcmd gate: the first token, lowercased, is on the list */
function oldServerMayRun(line: string) {
  cmdTokenizeString(line);
  if (cmdArgc() === 0) return null; // no command: neither gate runs
  return OLD_SERVER_ALLOWED.includes(cmdArgv(0).toLowerCase());
}

/** The new stuffcmd gate, as cmdExecuteString runs it */
function newServerMayRun(line: string) {
  cmdTokenizeString(line);
  if (cmdArgc() === 0) return null;
  return cmdServerMayRun(cmdArgv(0));
}

/** id's list and QW's rate, but matching a whole word, not a prefix (#294) */
function listedClientCommand(s: string) {
  return [...OLD_CLIENT_PREFIXES, "rate"].some((name) => {
    const n = name.length;
    return s.substring(0, n).toLowerCase() === name &&
      (s.length === n || s.charCodeAt(n) <= 32 || "{}()':".includes(s[n]));
  });
}

/** The registered commands and cvars that carry flag, sorted */
function flagged(flag: number): string[] {
  const names: string[] = [];
  for (const cmd of cmdState.cmdFunctions.values()) {
    if ((cmd.flags & flag) !== 0) names.push(cmd.name);
  }
  for (const v of cvarState.cvarVars.values()) {
    if ((v.flags & flag) !== 0) names.push(v.name);
  }
  return names.sort();
}

await TD_WithBasePak((pak: string) =>
  headlessInit(fixedGame("quake"), { pak, menuPorts: null })
);
// The headless host has no renderer,
// so the renderer's cvars and commands (rInit) are registered here, as the
// browser client's Renderer.init does.
await (await import("../../apps/web/src/render_browser.ts"))
  .rCreateBrowserRenderer()
  .renderer.init();
// the startup configs queued by hostInit run first (they hold a wait)
for (let i = 0; i < 10 && !cbufIsEmpty(); i++) headlessFrame();

Deno.test("SERVER_OK is on exactly the old cmd_server_allowed names, menu_invite and menu_credits", () => {
  const expected = [
    ...OLD_SERVER_ALLOWED,
    "menu_invite", // the base's trigger_invite
    "menu_credits", // the rerelease's endings
  ].sort();
  assertJson(flagged(SERVER_OK), expected, "flagged");
});

Deno.test("CLIENT_OK is on exactly id's client list, but ban", () => {
  // and setpos, which QuakeSpasm added to id's list (sv_user.c)
  const expected = [
    ...OLD_CLIENT_PREFIXES.filter((n) => n !== "ban"),
    "setpos",
    "rate", // QW's
    // Quakespasm-Spiked's, sent by a client whose program takes CSQC entities
    "enablecsqc",
    "disablecsqc",
    // Quakespasm-Spiked's (Cmd_AddCommand_ClientCommand): from a client it
    // only prints the serverinfo to it
    "serverinfo",
    // Icaro's, for a client program's setpause
    "setpause",
  ].sort();
  assertJson(flagged(CLIENT_OK), expected, "flagged");
  assertJson([...cmdClientNames()].sort(), expected, "Cmd_ClientNames");
  // ban is no registered command: svClientCommandAllowed names it itself
  for (const cmd of cmdState.cmdFunctions.values()) {
    assertJson(cmd.name.toLowerCase() === "ban", false, "ban registered");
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
    assertJson(newServerMayRun(line), oldServerMayRun(line), line);
  }
});

Deno.test("a client's stringcmd is allowed when its whole first word is listed", () => {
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
    assertJson(
      svClientCommandAllowed(s),
      listedClientCommand(s),
      JSON.stringify(s),
    );
  }
});

Deno.test("URL_SAFE cvars and url_config.ts value checks are the same names", () => {
  const checks = Object.keys(URLCFG_CVARS).sort();
  const flaggedNames = flagged(URL_SAFE);
  const noFlag = checks.filter((n) => !flaggedNames.includes(n));
  const noCheck = flaggedNames.filter((n) => !checks.includes(n));
  assertJson(noFlag, [], "a url_config.ts value check without URL_SAFE");
  assertJson(noCheck, [], "a URL_SAFE cvar without a url_config.ts check");
  assertJson(checks, [...OLD_URL_CVARS].sort(), "the old url_config names");
});

/** The old ?cfg. path: on the old list, and its value passes the check */
function oldUrlAccepts(name: string, raw: string) {
  return OLD_URL_CVARS.includes(name) &&
    urlCfgParseCvarValue(name, raw).error === undefined;
}

/**
 * The new ?cfg. path: urlCfgParse passes it and cvarSetTransient would
 * take it (a registered URL_SAFE cvar)
 */
function newUrlAccepts(name: string, raw: string) {
  const cfg = urlCfgParse(new URLSearchParams([["cfg." + name, raw]]));
  if (cfg.cvars.length !== 1) return false;
  const v = cvarFindVar(name);
  return v !== null && (v.flags & URL_SAFE) !== 0;
}

Deno.test("a ?cfg. parameter is accepted exactly when the old list accepted it", () => {
  const names = [
    ...OLD_URL_CVARS,
    ...OLD_URL_CVARS.map((n) => n.toUpperCase()),
    ...OLD_URL_CVARS.map((n) => n + "x"),
    ...OLD_SERVER_ALLOWED,
    ...OLD_CLIENT_PREFIXES,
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
      assertJson(
        newUrlAccepts(name, raw),
        oldUrlAccepts(name, raw),
        "cfg." + name + "=" + JSON.stringify(raw),
      );
    }
  }
});

Deno.test("Cvar_SetTransient refuses a cvar without URL_SAFE", () => {
  const plain = new Cvar("zz_trust_plain", "5");
  const safe = new Cvar("zz_trust_safe", "5", false, false, URL_SAFE);
  const literal: CvarDesc = { name: "zz_trust_literal", string: "5", value: 5 };
  cvarRegisterVariable(plain);
  cvarRegisterVariable(safe);
  cvarRegisterVariable(literal);
  assertJson(literal.flags, 0, "a literal without flags is untrusted");
  cvarSetTransient("zz_trust_plain", "7");
  cvarSetTransient("zz_trust_literal", "7");
  cvarSetTransient("zz_trust_safe", "7");
  assertJson(
    [plain.string, literal.string, safe.string],
    ["5", "5", "7"],
    "only the URL_SAFE cvar is set",
  );
  for (const name of ["sv_cheats", "sv_gravity", "developer"]) {
    const v = cvarFindVar(name);
    if (v === null) continue;
    const before = v.string;
    cvarSetTransient(name, "999");
    assertJson(v.string, before, name + " unchanged");
  }
});
