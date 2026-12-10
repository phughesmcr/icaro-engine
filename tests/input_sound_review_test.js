import { assertEqual } from "./support/assert.js";
import { addFakePack, makeWav, withSound } from "./support/fake_audio.js";
import { key_state } from "../src/core/keys/key_state.ts"; // Tests for the input and sound fixes from the second Ironwail review:
// stray key-ups, menu key repeat, GetWavinfo checks and the offset for an
// identical sound started twice in one frame.

const cmd = await import("../src/core/console/cmd.ts");
const keys = await import("../src/core/keys/keys.ts");
const { keybindings } = await import("../src/core/keys/key_tables.ts");
import { menu_state } from "../src/games/shared/menu/menu_state.ts";
const menu = await import("../src/games/quake/menu.ts");
const { cls } = await import("../src/core/client/client.ts");
import { TC_BindClient, TC_StateTest } from "./support/client_bind.js";
import { sound_state } from "../src/core/sound/sound_state.ts";
const sound = await import("../src/core/sound/sound.ts");
const snd_dma = await import("../src/core/sound/snd_dma.ts");
const snd_mem = await import("../src/core/sound/snd_mem.ts");

const { K_DOWNARROW, K_UPARROW, K_ENTER, K_ESCAPE } = keys;

cmd.Cbuf_Init();
cmd.Cmd_Init();
keys.Key_Init();
menu.M_Init();

const FILE_STATE = {
  cls: { state: 0, demonum: -1, demoplayback: false, signon: 0 },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name, fn) => TC_StateTest(name, FILE_STATE, fn);
keys.Key_SetExternals({ cls });

let localSounds = 0;
TC_BindClient({
  S_LocalSound: () => {
    localSounds++;
  },
});

// Runs the command buffer and returns what the bound commands did
let traced = [];
cmd.Cmd_AddCommand("+trace", () => {
  traced.push("+trace " + cmd.Cmd_Argv(1));
});
cmd.Cmd_AddCommand("-trace", () => {
  traced.push("-trace " + cmd.Cmd_Argv(1));
});

function runBuffer() {
  traced = [];
  cmd.Cbuf_Execute();
  return traced.join(",");
}

// KEYS

stateTest("Key_Event drops key-ups for keys that were never down", () => {
  const oldBindings = keybindings.slice();

  try {
    keys.Key_ClearStates();
    key_state.key_dest = keys.key_game;
    keys.Key_SetBinding(119, "+trace"); // 'w'
    runBuffer();

    const count = key_state.key_count;
    keys.Key_Event(119, false); // stray: e.g. released after alt-tabbing back
    assertEqual(runBuffer(), "", "a stray key-up sends no -command");
    assertEqual(key_state.key_count, count, "a stray key-up is not a keypress");

    keys.Key_Event(119, true);
    keys.Key_Event(119, false);
    assertEqual(
      runBuffer(),
      "+trace 119,-trace 119",
      "a real press and release still work",
    );

    keys.Key_Event(119, false);
    assertEqual(runBuffer(), "", "a second key-up is stray too");
  } finally {
    keybindings.splice(0, keybindings.length, ...oldBindings);
    keys.Key_ClearStates();
  }
});

stateTest("a stray key-up does not answer a modal prompt", () => {
  keys.Key_ClearStates();
  let answer = null;
  keys.Key_BeginModal((yes) => {
    answer = yes;
  });

  try {
    keys.Key_Event(121, false); // stray 'y' up
    assertEqual(keys.Key_ModalActive(), true, "the prompt is still waiting");
    keys.Key_Event(110, true); // 'n'
    keys.Key_Event(110, false);
    assertEqual(answer, false, "the next real key answers it");
  } finally {
    if (keys.Key_ModalActive()) {
      keys.Key_Event(K_ESCAPE, true);
      keys.Key_Event(K_ESCAPE, false);
    }

    keys.Key_ClearStates();
  }
});

stateTest("menus let held arrow keys repeat but not Enter", () => {
  keys.Key_ClearStates();
  menu.M_Menu_Main_f();
  assertEqual(key_state.key_dest, keys.key_menu, "main menu open");

  try {
    localSounds = 0;
    keys.Key_Event(K_DOWNARROW, true);
    keys.Key_Event(K_DOWNARROW, true); // browser autorepeat
    keys.Key_Event(K_DOWNARROW, true);
    keys.Key_Event(K_DOWNARROW, false);
    assertEqual(localSounds, 3, "each arrow repeat moves the cursor");

    // Back up to Single Player, then hold Enter: one press only, so the
    // repeat doesn't also pick the single player menu's first item
    for (let i = 0; i < 3; i++) {
      keys.Key_Event(K_UPARROW, true);
      keys.Key_Event(K_UPARROW, false);
    }

    keys.Key_Event(K_ENTER, true);
    keys.Key_Event(K_ENTER, true); // repeat, ignored
    keys.Key_Event(K_ENTER, false);
    assertEqual(
      menu_state.m_state,
      menu.m_singleplayer,
      "Enter did not repeat",
    );
  } finally {
    keys.Key_ClearStates();
    key_state.key_dest = keys.key_game;
  }
});

stateTest(
  "a held arrow just bound in the keys menu does not repeat into the list",
  () => {
    const oldBindings = keybindings.slice();
    keys.Key_ClearStates();
    cmd.Cmd_ExecuteString("menu_keys");
    assertEqual(menu_state.m_state, menu.m_keys, "keys menu open");

    try {
      keys.Key_Event(K_ENTER, true); // start the grab
      keys.Key_Event(K_ENTER, false);

      localSounds = 0;
      keys.Key_Event(K_UPARROW, true); // bound
      keys.Key_Event(K_UPARROW, true); // held past the repeat delay
      keys.Key_Event(K_UPARROW, true);
      assertEqual(localSounds, 1, "only the grab itself");
      keys.Key_Event(K_UPARROW, false);
      cmd.Cbuf_Execute();
      assertEqual(
        keybindings[K_UPARROW],
        "+attack",
        "Up bound to the first action",
      );

      // A fresh press of the same key navigates and repeats again
      localSounds = 0;
      keys.Key_Event(K_UPARROW, true);
      keys.Key_Event(K_UPARROW, true);
      keys.Key_Event(K_UPARROW, false);
      assertEqual(localSounds, 2, "press and repeat both move the cursor");
    } finally {
      keybindings.splice(0, keybindings.length, ...oldBindings);
      keys.Key_ClearStates();
      key_state.key_dest = keys.key_game;
    }
  },
);

// SOUND

addFakePack([
  { name: "sound/review/ok.wav", data: makeWav(2000) },
  { name: "sound/review/ok16.wav", data: makeWav(500, { bits: 16 }) },
  { name: "sound/review/bits12.wav", data: makeWav(500, { bits: 12 }) },
  { name: "sound/review/empty.wav", data: makeWav(0) },
]);

stateTest(
  "S_LoadSound refuses widths other than 8 or 16 bit and empty sounds",
  () => {
    withSound(() => {
      assertEqual(
        snd_mem.S_LoadSound(snd_dma.S_PrecacheSound("review/bits12.wav")),
        null,
        "12-bit refused",
      );
      assertEqual(
        snd_mem.S_LoadSound(snd_dma.S_PrecacheSound("review/empty.wav")),
        null,
        "zero samples refused",
      );

      const sc16 = snd_mem.S_LoadSound(
        snd_dma.S_PrecacheSound("review/ok16.wav"),
      );
      assertEqual(sc16 !== null && sc16.length, 500, "16-bit still loads");
    });
  },
);

stateTest("S_LoadSound refuses damaged files", () => {
  const DATA_LENGTH = 40; // makeWav's data chunk length, with no cue
  const RATE = 24;
  const damage = (offset, value) => {
    const wav = makeWav(2000);
    new DataView(wav.buffer).setUint32(offset, value, true);
    return wav;
  };
  // the loop end, start + length, is then -200
  const negativeCue = makeWav(2000, { loopstart: 1, mark: 100 });
  new DataView(negativeCue.buffer).setInt32(68, -300, true);
  addFakePack([
    { name: "sound/review/cut.wav", data: makeWav(2000).subarray(0, 1000) },
    { name: "sound/review/long.wav", data: damage(DATA_LENGTH, 2001) },
    { name: "sound/review/huge.wav", data: damage(DATA_LENGTH, 0x7ffffff0) },
    { name: "sound/review/rate0.wav", data: damage(RATE, 0) },
    { name: "sound/review/rateneg.wav", data: damage(RATE, 0x80000000) },
    // resampled to 11025 Hz, 2000 samples at 1 Hz would be 22 million
    { name: "sound/review/rate1.wav", data: damage(RATE, 1) },
    { name: "sound/review/rate999.wav", data: damage(RATE, 999) },
    { name: "sound/review/rate1000.wav", data: damage(RATE, 1000) },
    { name: "sound/review/cueneg.wav", data: negativeCue },
    { name: "sound/review/exact.wav", data: damage(DATA_LENGTH, 2000) },
  ]);

  withSound(() => {
    for (
      const name of [
        "cut",
        "long",
        "huge",
        "rate0",
        "rateneg",
        "rate1",
        "rate999",
        "cueneg",
      ]
    ) {
      const sfx = snd_dma.S_PrecacheSound("review/" + name + ".wav");
      assertEqual(sfx.cache, null, name + " refused");
    }
    const exact = snd_dma.S_PrecacheSound("review/exact.wav");
    assertEqual(exact.cache.length, 2000, "data up to the last byte loads");
    const slow = snd_dma.S_PrecacheSound("review/rate1000.wav");
    assertEqual(slow.cache.length, 22050, "1000 Hz loads, resampled");
  });
});

stateTest("GetWavinfo counts whole 16-bit samples", () => {
  const wav = makeWav(4, { bits: 16 });
  new DataView(wav.buffer).setUint32(40, 7, true);
  assertEqual(snd_mem.GetWavinfo("odd", wav).samples, 3, "7 bytes");
});

// A WAV of 400 samples with one more chunk of 4 bytes at its end
function withShortChunk(name) {
  const wav = makeWav(400);
  const bytes = new Uint8Array(wav.length + 12);
  bytes.set(wav);
  bytes.set([...name].map((c) => c.charCodeAt(0)), wav.length);
  bytes[wav.length + 4] = 4;
  return bytes;
}

stateTest(
  "a chunk too short for what it should hold doesn't stop the load",
  () => {
    // no fmt chunk but the short one at the end
    const noFormat = withShortChunk("fmt ");
    noFormat[12] = 0x78;
    addFakePack([
      { name: "sound/review/shortcue.wav", data: withShortChunk("cue ") },
      { name: "sound/review/shortfmt.wav", data: noFormat },
    ]);
    withSound((ctx) => {
      const cue = snd_dma.S_PrecacheSound("review/shortcue.wav");
      assertEqual(cue.cache.length, 400, "a short cue chunk: loaded");
      snd_dma.S_StartSound(1, 1, cue, new Float32Array(3), 1, 0);
      assertEqual(ctx.playing.length, 1, "plays");
      assertEqual(ctx.playing[0].loop, false, "once");
      const fmt = snd_dma.S_PrecacheSound("review/shortfmt.wav");
      assertEqual(fmt.cache, null, "a short fmt chunk: refused");
    });
  },
);

stateTest("GetWavinfo drops a loop that starts at or past the end", () => {
  const lateWav = makeWav(400, { loopstart: 400 });
  const late = snd_mem.GetWavinfo("latecue", lateWav);
  assertEqual(late.loopstart, -1, "loop start >= end: not looped");
  assertEqual(late.samples, 400, "all samples kept");

  const markedWav = makeWav(400, { loopstart: 100, mark: 200 });
  const marked = snd_mem.GetWavinfo("marked", markedWav);
  assertEqual(marked.loopstart, 100, "a good cue is kept");
  assertEqual(marked.samples, 300, "the mark chunk sets the loop end");
});

stateTest(
  "GetWavinfo plays a loop that ends past the data once, unlooped",
  () => {
    // the mark chunk puts the loop end at 500, past the 400 samples
    const longWav = makeWav(400, { loopstart: 100, mark: 400 });
    const long = snd_mem.GetWavinfo("longloop", longWav);
    assertEqual(long.loopstart, -1, "not looped");
    assertEqual(long.samples, 400, "all the data, no more");
  },
);

stateTest(
  "an identical sound started twice in one frame starts the second one offset",
  () => {
    withSound((ctx) => {
      const sfx = snd_dma.S_PrecacheSound("review/ok.wav");
      const origin = new Float32Array(3);
      const zero = new Float32Array(3);
      const fwd = new Float32Array([1, 0, 0]);
      const right = new Float32Array([0, -1, 0]);
      const up = new Float32Array([0, 0, 1]);
      snd_dma.S_Update(zero, fwd, right, up);

      // Math.random is the C rand(); pin it so the skip is known
      const oldRandom = Math.random;
      Math.random = () => 0.5;

      try {
        snd_dma.S_StartSound(1, 1, sfx, origin, 1, 0);
        snd_dma.S_StartSound(2, 1, sfx, origin, 1, 0);
        assertEqual(ctx.sources.length, 2, "both play");
        assertEqual(ctx.sources[0].offset, 0, "the first starts at 0");

        // skip = rand() % (0.1 * 11025) = 551 samples at 11025 Hz
        const skip = Math.floor(0.5 * Math.floor(0.1 * 11025));
        assertEqual(
          ctx.sources[1].offset,
          skip / 11025,
          "the second is offset",
        );

        const ch = sound.channels.find((c) => c.entnum === 2 && c.sfx === sfx);
        assertEqual(ch.pos, skip, "pos holds the skip");
        assertEqual(
          ch.end,
          sound_state.paintedtime + 2000 - skip,
          "end moves in by the skip",
        );

        // A different sound in the same frame is not offset
        snd_dma.S_StartSound(
          4,
          1,
          snd_dma.S_PrecacheSound("review/ok16.wav"),
          origin,
          1,
          0,
        );
        assertEqual(ctx.sources[2].offset, 0, "another sfx starts at 0");

        // Next frame: the earlier ones count as mixed, no offset
        snd_dma.S_Update(zero, fwd, right, up);
        snd_dma.S_StartSound(3, 1, sfx, origin, 1, 0);
        assertEqual(ctx.sources[3].offset, 0, "a later frame starts at 0");
      } finally {
        Math.random = oldRandom;
      }
    });
  },
);
