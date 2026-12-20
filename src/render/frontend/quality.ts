// Origin: Icaro
// vid_quality: presets over the cvars that cost the most (applied once when
// it changes), and r_particlecap's limit on the particles.

import { cvarSetValue } from "../../console/cvar.ts";
import { rSetParticleLimit } from "../../fx/particles.ts";
import type { CvarDesc } from "../../platform/cvar_desc.ts";

// Web-only, no C equivalent. vid_quality sets the cvars below as a group,
// for battery and heat on phones. 3 (custom, the default) sets nothing, so
// the cvars keep their own defaults. A preset writes
// the cvars once, when vid_quality changes; changing one of them by hand
// later is left alone, until vid_quality changes again. Choosing the same
// preset again does nothing; switch to another and back to re-apply it. The value read
// when the first frame is drawn (after config.cfg) counts as already applied,
// so a saved preset does not overwrite hand-tuned values on the next start.
// Columns: vid_viewlimit (0 = no limit), host_maxfps, gl_dlightcap,
// r_particlecap (0 = the whole pool), gl_texture_anisotropy.
// Saver's and medium's view pixels are what a small phone (360x800) has at 1x
// and 1.5x: 0.28 and 0.64 million.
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
  [400, 30, 4, 2048, 1], // 0: saver
  [600, 60, 8, 8192, 2], // 1: medium
  [0, 250, 64, 0, 8], // 2: high (no limits; anisotropy at its default)
];

let _appliedQuality = -1;

export function qualityApply(preset: number): void {
  const row = VID_QUALITY_PRESETS[preset];
  if (row === undefined) return;
  cvarSetValue("vid_viewlimit", row[0]);
  cvarSetValue("host_maxfps", row[1]);
  cvarSetValue("gl_dlightcap", row[2]);
  cvarSetValue("r_particlecap", row[3]);
  cvarSetValue("gl_texture_anisotropy", row[4]);
}

// Once a frame (hostFrame calls it, so it also runs on the title screen): applies a changed vid_quality, and the particle limit it drives
// (the view's target, sized each frame, follows vid_viewlimit). The anisotropy change is picked up by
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
