// A test file under tests/ is named for the src/ module it covers:
// tests/<folder>/<module>_test.ts for src/<folder>/<module>.ts (or a folder
// src/<folder>/<module>/). A test of a module goes in that module's file, so
// a fix extends it rather than adding a file of its own. The files listed
// here predate the rule; merge them into their module's file when touching
// them, and take them off the list.

import { assertEquals } from "@std/assert";

const ROOT = new URL("../../", import.meta.url);
const SKIP = new Set(["support", "sockets", "fixtures"]);

/** Test files named for no src/ module, from before this test. */
const UNMATCHED = new Set([
  "tests/client/cl_pitch_limits_test.ts",
  "tests/client/net/cl_fte_demo_test.ts",
  "tests/client/net/stufftext_trust_test.ts",
  "tests/client/view/zoom_test.ts",
  "tests/console/console_commands_test.ts",
  "tests/console/console_input_test.ts",
  "tests/console/cvar_alias_commands_test.ts",
  "tests/console/cvar_defaults_test.ts",
  "tests/console/default_cfg_test.ts",
  "tests/console/keys/input_sound_review_test.ts",
  "tests/console/localization_test.ts",
  "tests/console/loose_cfg_exec_test.ts",
  "tests/console/qs_config_compat_test.ts",
  "tests/game-api/stub_client_game_test.ts",
  "tests/game-api/stub_game_test.ts",
  "tests/games/icaro/icaro_game_test.ts",
  "tests/games/quake/hudstyle_test.ts",
  "tests/games/quake/mission_pack_test.ts",
  "tests/games/quake/sbar_solo_scoreboard_test.ts",
  "tests/games/shared/protocol_icaro_test.ts",
  "tests/host/commands/game_switch_base_test.ts",
  "tests/host/game_config_test.ts",
  "tests/host/host_error_format_test.ts",
  "tests/net/angle_precision_test.ts",
  "tests/platform/browser/audio/bgm_music_test.ts",
  "tests/platform/browser/gamepad_test.ts",
  "tests/platform/browser/in_rawmouse_test.ts",
  "tests/platform/browser/vid_gamma_test.ts",
  "tests/platform/browser/vid_quality_test.ts",
  "tests/platform/trust_flags_test.ts",
  "tests/render/brush_water_test.ts",
  "tests/render/client_render_test.ts",
  "tests/render/fence_texture_test.ts",
  "tests/render/frontend/gl_texturemode_test.ts",
  "tests/render/gl_commands_test.ts",
  "tests/render/gl_cvars_test.ts",
  "tests/render/gl_flashblend_default_test.ts",
  "tests/render/gl_lightmap_arrays_test.ts",
  "tests/render/gl_lightpoint_model_errors_test.ts",
  "tests/render/gl_lightstyles_test.ts",
  "tests/render/gl_model_test.ts",
  "tests/render/lerp_test.ts",
  "tests/render/liquid_alpha_test.ts",
  "tests/render/lq_style_cvars_test.ts",
  "tests/server/custom_stats_test.ts",
  "tests/server/determinism_test.ts",
  "tests/server/entity_scale_test.ts",
  "tests/server/host_maxfps_test.ts",
  "tests/server/host_timescale_test.ts",
  "tests/server/listen_server_test.ts",
  "tests/server/max_msglen_test.ts",
  "tests/server/qex_effect_lights_test.ts",
  "tests/server/sv_move_nomonsters_test.ts",
  "tests/server/sv_nomonsters_test.ts",
  "tests/server/sv_packetentities_test.ts",
  "tests/server/sv_qc_robustness_test.ts",
  "tests/server/sv_signon_test.ts",
  "tests/sim/mathlib_rotate_test.ts",
  "tests/sim/model/alias_skin_test.ts",
  "tests/sim/model/bsp2_test.ts",
  "tests/sim/model/bspx_test.ts",
  "tests/sim/model/dedicated_model_load_test.ts",
  "tests/sim/model/external_ents_test.ts",
  "tests/sim/model/external_textures_test.ts",
  "tests/sim/model/lit_test.ts",
  "tests/sim/struct_vectors_test.ts",
  "tests/ui/audio_ui_test.ts",
  "tests/ui/menu/menu_help_test.ts",
  "tests/ui/menu/menu_hud_test.ts",
  "tests/ui/menu/menu_maps_mods_test.ts",
  "tests/ui/menu/menu_room_list_test.ts",
  "tests/ui/menu/menu_server_url_test.ts",
  "tests/util/common_test.ts",
  "tests/vm/builtins/qc_extension_builtins_test.ts",
  "tests/vm/pr_autocvar_test.ts",
  "tests/vm/pr_qcvm_test.ts",
]);

/** Every *_test.ts or *_test.js under dir, as a path from the root. */
function* testFiles(dir: string): Generator<string> {
  for (const entry of Deno.readDirSync(new URL(dir, ROOT))) {
    if (SKIP.has(entry.name)) continue;
    const path = dir + entry.name;
    if (entry.isDirectory) yield* testFiles(path + "/");
    else if (/_test\.[jt]s$/.test(entry.name)) yield path;
  }
}

/** True if path exists under the repository root. */
function exists(path: string): boolean {
  try {
    Deno.statSync(new URL(path, ROOT));
    return true;
  } catch {
    return false;
  }
}

Deno.test("each test file under tests/ is named for a src/ module", () => {
  const unnamed: string[] = [];
  const fixed: string[] = [];
  for (const file of testFiles("tests/")) {
    const module = "src/" + file.slice(6).replace(/_test\.[jt]s$/, "");
    const named = exists(module + ".ts") || exists(module + ".js") ||
      exists(module + "/");
    if (named === false && UNMATCHED.has(file) === false) unnamed.push(file);
    if (named === true && UNMATCHED.has(file)) fixed.push(file);
  }
  assertEquals(unnamed, [], "put these tests in their module's test file");
  assertEquals(fixed, [], "take these off UNMATCHED");
});
