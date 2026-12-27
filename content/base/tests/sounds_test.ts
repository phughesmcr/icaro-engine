// The base's sounds (docs/wiki/base-content.md): every sound the engine, the
// Quake game module and the base's own progs name is in the pak, the
// engine's own getWavInfo reads each clip (rate, width, loop points), the
// ambient loops join at their seam, and the synthesiser is deterministic.

import { assertEqual, assertThrows } from "../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import { getWavInfo } from "../../../src/audio/sample_cache.ts";
import { comLoadPackFile } from "../../../src/fs/game_files.ts";
import { Base_Build } from "../gen/build.ts";
import { BASE_SOUND_NAMES, Sound_Build } from "../gen/sound.ts";
import { Render_Sounds } from "../gen/render.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { Synth_Render, Synth_Sine } from "../gen/synth.ts";
import { Wav_Write } from "../../../tools/formats/wav.ts";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

const sources = Base_ReadSources(BASE_DIR);
const pakBytes = Base_Build(sources);
const pack = comLoadPackFile("base.pak", pakBytes.buffer.slice(0));

/** A file of the pak, as the engine's COM_LoadFile would give it */
function packFile(name: string): Uint8Array {
  const f = pack.files.find((e) => e.name === name);
  if (f === undefined) throw new Error(name + " is not in the pak");
  return pakBytes.subarray(f.filepos, f.filepos + f.filelen);
}

/** The loops: the sounds the engine plays as ambience (sInit) */
const LOOPS = ["sound/ambience/water1.wav", "sound/ambience/wind2.wav"];

Deno.test("base sounds: every sound the engine or the progs name is in the pak", async () => {
  // The names come from the engine's own sources, so a sound added there
  // without one here fails: buffer.ts (chat), output.ts (ambience),
  // the menu files (menu sounds), temp_entities.ts (temporary entities) and
  // the base's QuakeC (map entities)
  const found = new Set<string>();
  for (
    const file of [
      "src/console/buffer.ts",
      "src/console/console.ts",
      "src/audio/output.ts",
      "src/games/icaro/menu.ts",
      "src/games/quake/menu.ts",
      "src/ui/menu/advanced.ts",
      "src/ui/menu/dispatch.ts",
      "src/ui/menu/gameoptions.ts",
      "src/ui/menu/join.ts",
      "src/ui/menu/keys.ts",
      "src/ui/menu/main.ts",
      "src/ui/menu/maps.ts",
      "src/ui/menu/multiplayer.ts",
      "src/ui/menu/options.ts",
      "src/ui/menu/quit.ts",
      "src/ui/menu/save.ts",
      "src/ui/menu/setup.ts",
      "src/ui/menu/touch.ts",
      "src/games/shared/temp_entities.ts",
      "content/base/qc/movers.qc",
      "content/base/qc/run.qc",
      "content/base/qc/sky.qc",
      "content/base/qc/targets.qc",
      "content/base/qc/triggers.qc",
      "content/base/qc/world.qc",
    ]
  ) {
    const text = await Deno.readTextFile(
      fileURLToPath(new URL("../../../" + file, import.meta.url)),
    );
    for (const m of text.matchAll(/"([a-z0-9_]+\/[a-z0-9_]+\.wav)"/g)) {
      found.add("sound/" + m[1]);
    }
  }
  assertEqual(
    [...found].sort().join(),
    [...BASE_SOUND_NAMES].sort().join(),
    "the sounds they name",
  );
  for (const name of found) {
    assertEqual(packFile(name).length > 44, true, name + " has samples");
  }
});

Deno.test("base sounds: GetWavinfo reads every clip, and the loops loop", () => {
  for (const name of BASE_SOUND_NAMES) {
    const wav = packFile(name);
    const info = getWavInfo(name, wav);
    assertEqual(info.rate, 11025, name + " rate");
    assertEqual(info.width, 1, name + " width");
    assertEqual(info.channels, 1, name + " channels");
    assertEqual(info.samples > 0, true, name + " has samples");
    assertEqual(
      info.dataofs + info.samples <= wav.length,
      true,
      name + " data is inside the file",
    );
    if (LOOPS.includes(name)) {
      // the cue point's sample offset, inside the clip, so the sound repeats
      assertEqual(info.loopstart, 0, name + " loops from the start");
      assertEqual(info.loopstart < info.samples, true, name + " loop start");
    } else {
      assertEqual(info.loopstart, -1, name + " plays once");
    }
    const seconds = info.samples / info.rate;
    assertEqual(
      seconds >= 0.05 && seconds <= 3,
      true,
      name + " is " + seconds + " s",
    );
  }
});

Deno.test("base sounds: the cue chunk carries the loop start GetWavinfo reads", () => {
  const samples = new Uint8Array(1000).fill(128);
  for (const start of [0, 1, 400, 999]) {
    const wav = Wav_Write(samples, start);
    const info = getWavInfo("test", wav);
    assertEqual(info.loopstart, start, "loop start " + start);
    assertEqual(info.samples, 1000, "samples with loop start " + start);
    assertEqual(info.rate, 11025, "rate");
  }
  const plain = Wav_Write(samples);
  assertEqual(getWavInfo("test", plain).loopstart, -1, "no cue");

  // an odd count is padded to an even chunk, and still reads whole
  const odd = Wav_Write(new Uint8Array(1001).fill(128), 5);
  assertEqual(odd.length % 2, 0, "even file");
  assertEqual(getWavInfo("test", odd).samples, 1001, "odd count");

  assertThrows(() => Wav_Write(samples, 1000), /past the end/, "loop past end");
  assertThrows(() => Wav_Write(samples, -2), /bad loop start/, "bad start");
});

/** The data chunk of a clip Wav_Write made */
function dataOf(name: string): Uint8Array {
  const wav = packFile(name);
  const info = getWavInfo(name, wav);
  return wav.subarray(info.dataofs, info.dataofs + info.samples);
}

Deno.test("base sounds: clips are audible, don't clip, and end quietly", () => {
  for (const name of BASE_SOUND_NAMES) {
    const data = dataOf(name);
    let peak = 0;
    for (const s of data) peak = Math.max(peak, Math.abs(s - 128));
    assertEqual(peak >= 50, true, name + " is audible (peak " + peak + ")");
    assertEqual(
      peak <= 124,
      true,
      name + " leaves headroom (peak " + peak + ")",
    );
    if (LOOPS.includes(name) === false) {
      assertEqual(data[data.length - 1], 128, name + " ends at silence");
    }
  }
});

Deno.test("base sounds: a loop's end joins its start like the rest of the clip", () => {
  for (const name of LOOPS) {
    const data = dataOf(name);
    let largest = 0;
    for (let i = 1; i < data.length; i++) {
      largest = Math.max(largest, Math.abs(data[i] - data[i - 1]));
    }
    const seam = Math.abs(data[0] - data[data.length - 1]);
    assertEqual(
      seam <= largest,
      true,
      name + " seam step " + seam + " against the clip's largest " + largest,
    );
  }
});

Deno.test("base sounds: the sounds are small", () => {
  let total = 0;
  for (const name of BASE_SOUND_NAMES) total += packFile(name).length;
  assertEqual(total < 160 * 1024, true, "the sounds total " + total + " bytes");
});

Deno.test("base sounds: building twice gives the same bytes", () => {
  const a = Sound_Build(sources);
  const b = Sound_Build(sources);
  assertEqual(a.length, BASE_SOUND_NAMES.length, "one file for each name");
  for (let i = 0; i < a.length; i++) {
    assertEqual(a[i].name, BASE_SOUND_NAMES[i], "order");
    assertEqual(
      a[i].data.length === b[i].data.length &&
        a[i].data.every((v, j) => v === b[i].data[j]),
      true,
      a[i].name + " is the same twice",
    );
  }
  const files = Render_Sounds(sources);
  assertEqual(
    Object.keys(files).join(),
    "ambience_rain1.wav,ambience_thunder1.wav," +
      "ambience_water1.wav,ambience_wind2.wav,hknight_hit.wav,misc_menu1.wav," +
      "misc_menu2.wav,misc_menu3.wav,misc_talk.wav,items_pickup.wav," +
      "movers_button.wav,movers_move.wav,movers_stop.wav," +
      "weapons_r_exp3.wav," +
      "weapons_ric1.wav,weapons_ric2.wav,weapons_ric3.wav,weapons_tink1.wav," +
      "wizard_hit.wav",
    "base-render's sound files",
  );
});

Deno.test("base sounds: the sine is a sine, and uses no Math.sin", async () => {
  let worst = 0;
  for (let i = -400; i <= 400; i++) {
    const x = i / 100;
    worst = Math.max(
      worst,
      Math.abs(Synth_Sine(x) - Math.sin(x * 2 * Math.PI)),
    );
  }
  assertEqual(worst < 0.002, true, "worst error " + worst);

  // Platform-dependent maths would make the pak's hash differ between
  // machines: the generators use + - * / and exact functions only
  const forbidden =
    /Math\.(sin|cos|tan|pow|exp|sqrt|log|atan2?|hypot|random)\b|\*\*/;
  for (
    const file of [
      "content/base/gen/synth.ts",
      "content/base/gen/sound.ts",
      "tools/formats/wav.ts",
    ]
  ) {
    const text = await Deno.readTextFile(
      fileURLToPath(new URL("../../../" + file, import.meta.url)),
    );
    const code = text.split("\n").filter((l) =>
      /^\s*(\/\/|\/\*|\*)/.test(l) === false
    )
      .join("\n");
    assertEqual(forbidden.test(code), false, file + " uses platform maths");
  }
});

Deno.test("base sounds: the synthesiser renders what a description says", () => {
  // a sine at 1102.5 Hz is exactly ten samples a cycle
  const tone = Synth_Render("t", {
    duration: 0.1,
    peak: 1,
    layers: [{ wave: "sine", freq: 1102.5 }],
  });
  assertEqual(tone.loopstart, -1, "plays once");
  assertEqual(tone.samples.length, 1102 + 1, /* 1102.5 rounds up */ "length");
  let crossings = 0;
  for (let i = 1; i < tone.samples.length - 8; i++) {
    if (tone.samples[i - 1] < 128 && tone.samples[i] >= 128) crossings++;
  }
  assertEqual(
    crossings >= 108 && crossings <= 111,
    true,
    "cycles " + crossings,
  );

  // silence stays silent (peak scaling must not divide by zero)
  const quiet = Synth_Render("q", {
    duration: 0.05,
    layers: [{ wave: "sine", freq: 440, gain: 0 }],
  });
  assertEqual(quiet.samples.every((s) => s === 128), true, "gain 0 is silence");

  // a loop is flagged, and a frequency in it snaps to whole cycles a clip
  const loop = Synth_Render("l", {
    duration: 0.5,
    loop: true,
    layers: [{ wave: "sine", freq: 101 }],
  });
  assertEqual(loop.loopstart, 0, "a loop starts at 0");
  assertEqual(
    Math.abs(loop.samples[0] - loop.samples[loop.samples.length - 1]) <= 8,
    true,
    "the snapped tone joins its start",
  );
});

Deno.test("base sounds: bad descriptions and stray sources fail the build", () => {
  const bad = (clip: unknown) => () => Synth_Render("bad.json", clip);
  assertThrows(bad({ layers: [] }), /duration/, "no duration");
  assertThrows(bad({ duration: 1 }), /needs layers/, "no layers");
  assertThrows(
    bad({ duration: 1, layers: [{ wave: "organ", freq: 1 }] }),
    /unknown wave organ/,
    "unknown wave",
  );
  assertThrows(
    bad({ duration: 1, layers: [{ wave: "sine", freq: "high" }] }),
    /freq must be/,
    "bad freq",
  );
  assertThrows(
    bad({ duration: 1, layers: [null] }),
    /a layer must be an object/,
    "a null layer",
  );
  assertThrows(
    bad({ duration: 1, layers: [{ wave: "sine", freq: 1, tremolo: 5 }] }),
    /tremolo must be an object/,
    "a tremolo that is a number",
  );
  assertThrows(
    bad({ duration: 1, layers: [{ wave: "sine", freq: 1, vibrato: 5 }] }),
    /vibrato must be an object/,
    "a vibrato that is a number",
  );
  for (
    const env of [
      null,
      "ab",
      [[0, 1]], // one point
      [[0, 1], null],
      [[0, 1], [1, 0, 0]],
      [[0, 1], ["1", 0]],
      [[0, 1], [1, "0"]],
    ]
  ) {
    assertThrows(
      bad({ duration: 1, layers: [{ wave: "sine", freq: 1, env }] }),
      /env must be a list of \[t, level\] pairs/,
      "env " + JSON.stringify(env),
    );
  }
  assertThrows(
    bad({ duration: 1, layers: [{ wave: "sine", freq: 1, length: 2 }] }),
    /within the clip/,
    "layer past the end",
  );
  assertThrows(
    bad({
      duration: 1,
      loop: true,
      layers: [{ wave: "sine", freq: [100, 200] }],
    }),
    /can't sweep in a loop/,
    "a sweep in a loop",
  );
  assertThrows(
    bad({
      duration: 1,
      loop: true,
      layers: [{ wave: "noise", length: 0.5 }],
    }),
    /spans the whole clip/,
    "a short layer in a loop",
  );
  assertThrows(
    bad({
      duration: 1,
      layers: [{ wave: "sine", freq: 1, env: [[1, 0], [0, 1]] }],
    }),
    /env times must rise/,
    "env out of order",
  );

  const without = new Map(sources);
  without.delete("sound/misc/talk.json");
  assertThrows(
    () => Base_Build(without),
    /missing sound\/misc\/talk.json/,
    "missing",
  );

  const stray = new Map(sources);
  stray.set("sound/misc/other.json", new TextEncoder().encode("{}"));
  assertThrows(() => Base_Build(stray), /unexpected source/, "a stray sound");

  const broken = new Map(sources);
  broken.set("sound/misc/talk.json", new TextEncoder().encode("{"));
  assertThrows(() => Base_Build(broken), /talk.json/, "malformed JSON");
});
