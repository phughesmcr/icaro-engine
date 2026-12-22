// The cvars whose default or saved state was chosen on purpose, in one table.
// A default that a behaviour test already shows isn't repeated here.

import { assertEquals } from "@std/assert";
import { volume } from "../../src/audio/channels.ts";
import { freelook } from "../../src/client/cvars.ts";
import { cl_maxpitch, cl_minpitch } from "../../src/client/input.ts";
import { v_contrast } from "../../src/client/view/view.ts";
import {
  scr_hudstyle,
  touch_hud,
} from "../../src/games/quake/status_bar_common.ts";
import { r_scale } from "../../src/render/dynamic_resolution.ts";
import {
  r_showbboxes,
  r_showtris,
} from "../../src/render/frontend/debug_view.ts";
import {
  r_softemu,
  r_softemu_metric,
} from "../../src/render/software_emulation.ts";
import {
  external_ents,
  external_vis,
} from "../../src/sim/model/bsp_external.ts";
import {
  sv_autosave,
  sv_autosave_interval,
  sys_ticrate,
} from "../../src/sim/rules_cvars.ts";
import {
  sv_aim,
  sv_altnoclip,
  sv_autoload,
} from "../../src/sim/server_cvars.ts";
import { vid_fsaa } from "../../src/platform/vid_state.ts";
import { max_edicts, nomonsters } from "../../src/vm/edict.ts";

const SAVED = true;
const NOT_SAVED = false;

const TABLE: [
  { name: string; string: string; archive?: boolean },
  string,
  string,
  boolean,
][] = [
  [volume, "volume", "0.7", SAVED],
  [freelook, "freelook", "1", SAVED],
  [cl_maxpitch, "cl_maxpitch", "90", SAVED],
  [cl_minpitch, "cl_minpitch", "-90", SAVED],
  [v_contrast, "contrast", "1", SAVED],
  [scr_hudstyle, "hudstyle", "2", SAVED],
  [touch_hud, "touch_hud", "1", SAVED],
  [r_scale, "r_scale", "1", SAVED],
  [r_softemu, "r_softemu", "0", SAVED],
  [r_softemu_metric, "r_softemu_metric", "-1", SAVED],
  [r_showtris, "r_showtris", "0", NOT_SAVED],
  [r_showbboxes, "r_showbboxes", "0", NOT_SAVED],
  [external_ents, "external_ents", "1", SAVED],
  [external_vis, "external_vis", "1", SAVED],
  [sv_autosave, "sv_autosave", "1", SAVED],
  [sv_autosave_interval, "sv_autosave_interval", "30", SAVED],
  [sv_autoload, "sv_autoload", "2", SAVED],
  // QuakeSpasm's: autoaim is off, so a shot goes where the player looks
  [sv_aim, "sv_aim", "1", NOT_SAVED],
  // QuakeSpasm's and Ironwail's: noclip flies where the player looks
  [sv_altnoclip, "sv_altnoclip", "1", SAVED],
  [sys_ticrate, "sys_ticrate", String(1 / 60), NOT_SAVED],
  [nomonsters, "nomonsters", "0", NOT_SAVED],
  // QS and IW's default: off
  [vid_fsaa, "vid_fsaa", "0", SAVED],
  [max_edicts, "max_edicts", "16384", NOT_SAVED],
];

Deno.test("cvars keep their names, defaults and saved state", () => {
  assertEquals(
    TABLE.map(([v]) => [v.name, v.string, v.archive === true]),
    TABLE.map(([, name, value, saved]) => [name, value, saved]),
  );
});
