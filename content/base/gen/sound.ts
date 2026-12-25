// The base's sounds (web-only tooling): each content/base/sound/<name>.json is a
// description for synth.ts, built into sound/<name>.wav in the pak. Plain
// TypeScript with no Deno or Node API.

import type { PakFile } from "./lump.ts";
import type { Sources } from "./sources.ts";
import { Synth_Render } from "./synth.ts";
import { Wav_Write } from "../../../tools/formats/wav.js";

/**
 * The sounds of the pak. The engine and the Quake game module name these
 * outside the game's own progs (docs/wiki/base-content.md): the
 * console's chat sound (`console.ts`), the two ambient loops (`sInit`), the
 * menu sounds (`menu.ts`) and the temporary entities' (`clInitTEnts`).
 * The base's own progs (content/base/qc/) play those in items/ and movers/.
 */
export const BASE_SOUND_NAMES = [
  "sound/ambience/rain1.wav",
  "sound/ambience/thunder1.wav",
  "sound/ambience/water1.wav",
  "sound/ambience/wind2.wav",
  "sound/hknight/hit.wav",
  "sound/misc/menu1.wav",
  "sound/misc/menu2.wav",
  "sound/misc/menu3.wav",
  "sound/misc/talk.wav",
  "sound/items/pickup.wav",
  "sound/movers/button.wav",
  "sound/movers/move.wav",
  "sound/movers/stop.wav",
  "sound/weapons/r_exp3.wav",
  "sound/weapons/ric1.wav",
  "sound/weapons/ric2.wav",
  "sound/weapons/ric3.wav",
  "sound/weapons/tink1.wav",
  "sound/wizard/hit.wav",
];

/** The sound sources a name in the pak is built from, by path under content/base/ */
export function Sound_SourceName(wavName: string): string {
  return wavName.replace(/\.wav$/, ".json");
}

/** True for a path under content/base/ that is a sound description */
export function Sound_IsSource(name: string): boolean {
  return /^sound\/[a-z0-9_]+(\/[a-z0-9_]+)*\.json$/.test(name);
}

/**
 * sources: what Base_Build takes. Returns the WAV files of BASE_SOUND_NAMES, in
 * that order. Throws on a missing or malformed description.
 */
export function Sound_Build(sources: Sources): PakFile[] {
  const out: PakFile[] = [];
  for (const name of BASE_SOUND_NAMES) {
    const src = Sound_SourceName(name);
    const bytes = sources.get(src);
    if (bytes === undefined) throw new Error("Sound_Build: missing " + src);
    let clip: unknown;
    try {
      clip = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      throw new Error(
        "Sound_Build: " + src + ": " + (e instanceof Error ? e.message : e),
      );
    }
    const rendered = Synth_Render(src, clip);
    out.push({
      name: name,
      data: Wav_Write(rendered.samples, rendered.loopstart),
    });
  }
  return out;
}
