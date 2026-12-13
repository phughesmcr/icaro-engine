// The base's sounds (web-only tooling): each content/base/sound/<name>.json is a
// description for synth.js, built into sound/<name>.wav in the pak. Plain
// JavaScript with no Deno or Node API.

import { Synth_Render } from "./synth.js";
import { Wav_Write } from "../../../tools/formats/wav.js";

/**
 * The sounds the engine and the Quake game module name outside the game's own
 * progs (docs/base-content.md, tiers 1 to 3), as they are in the pak: the
 * console's chat sound (`console.ts`), the two ambient loops (`sInit`), the
 * menu sounds (`menu.ts`) and the temporary entities' (`clInitTEnts`).
 * Anything the progs precache is the progs' to bring (step 6).
 */
export const BASE_SOUND_NAMES = [
  "sound/ambience/water1.wav",
  "sound/ambience/wind2.wav",
  "sound/hknight/hit.wav",
  "sound/misc/menu1.wav",
  "sound/misc/menu2.wav",
  "sound/misc/menu3.wav",
  "sound/misc/talk.wav",
  "sound/weapons/r_exp3.wav",
  "sound/weapons/ric1.wav",
  "sound/weapons/ric2.wav",
  "sound/weapons/ric3.wav",
  "sound/weapons/tink1.wav",
  "sound/wizard/hit.wav",
];

/** The sound sources a name in the pak is built from, by path under content/base/ */
export function Sound_SourceName(wavName) {
  return wavName.replace(/\.wav$/, ".json");
}

/** True for a path under content/base/ that is a sound description */
export function Sound_IsSource(name) {
  return /^sound\/[a-z0-9_]+(\/[a-z0-9_]+)*\.json$/.test(name);
}

/**
 * sources: the Map Base_Build takes. Returns an array of { name, data }, the
 * WAV files of BASE_SOUND_NAMES, in that order. Throws on a missing or
 * malformed description.
 */
export function Sound_Build(sources) {
  const out = [];
  for (const name of BASE_SOUND_NAMES) {
    const src = Sound_SourceName(name);
    const bytes = sources.get(src);
    if (bytes === undefined) throw new Error("Sound_Build: missing " + src);
    let clip;
    try {
      clip = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      throw new Error("Sound_Build: " + src + ": " + e.message);
    }
    const rendered = Synth_Render(src, clip);
    out.push({
      name: name,
      data: Wav_Write(rendered.samples, rendered.loopstart),
    });
  }
  return out;
}
