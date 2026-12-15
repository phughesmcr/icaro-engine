// Origin: Icaro
// vid_quality: presets over the cvars that cost the most (applied once when
// it changes), and r_particlecap's limit on the particles.

import { cvarSetValue } from "../../console/cvar.ts";
import { rSetParticleLimit } from "../../fx/particles.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";

// Web-only, no C equivalent. vid_quality sets the cvars below as a group,
// for battery and heat on phones. 3 (custom, the default) sets nothing, so
// desktop behaviour and the touch DPR cap stay as before. A preset writes
// the cvars once, when vid_quality changes; changing one of them by hand
// later is left alone, until vid_quality changes again. Choosing the same
// preset again does nothing; switch to another and back to re-apply it. The value read
// when the first frame is drawn (after config.cfg) counts as already applied,
// so a saved preset does not overwrite hand-tuned values on the next start.
// Columns: vid_dprcap (0 = default rule), host_maxfps, gl_dlightcap,
// r_particlecap (0 = the whole pool), gl_texture_anisotropy.
export const vid_quality: CvarDesc = {
  name: "vid_quality",
  string: "3",
  value: 3,
  archive: true,
};
export const r_particlecap: CvarDesc = {
  name: "r_particlecap",
  string: "0",
  value: 0,
  archive: true,
};

const VID_QUALITY_PRESETS = [
  [1, 30, 4, 2048, 1], // 0: saver
  [1.5, 60, 8, 8192, 2], // 1: medium
  [0, 250, 64, 0, 4], // 2: high (the engine's defaults, plus anisotropy)
];

let _appliedQuality = -1;

export function qualityApply(preset: number): void {
  const row = VID_QUALITY_PRESETS[preset];
  if (row === undefined) return;
  cvarSetValue("vid_dprcap", row[0]);
  cvarSetValue("host_maxfps", row[1]);
  cvarSetValue("gl_dlightcap", row[2]);
  cvarSetValue("r_particlecap", row[3]);
  cvarSetValue("gl_texture_anisotropy", row[4]);
}

// Once a frame (hostFrame calls it, so it also runs on the title screen): applies a changed vid_quality, and the particle limit it drives
// (Scene.beginFrame, next, applies the DPR cap). The anisotropy change is picked up by
// glCheckAnisotropy, and host_maxfps by the frame filter.
export function qualityCheck(): void {
  if (_appliedQuality === -1) {
    _appliedQuality = vid_quality.value;
  } else if (vid_quality.value !== _appliedQuality) {
    _appliedQuality = vid_quality.value;
    qualityApply(_appliedQuality);
  }

  rSetParticleLimit(r_particlecap.value);
}

// For tests
export function qualityReset(): void {
  _appliedQuality = -1;
}
