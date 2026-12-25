import { assertEqual, assertExists } from "../../support/assert.ts";
import { addFakePack, makeWav, withSound } from "../../support/fake_audio.ts";
import { keyState } from "../../../src/console/keys/key_state.ts"; // Tests for the input and sound fixes from the second Ironwail review:
// stray key-ups, menu key repeat, getWavInfo checks and the offset for an
// identical sound started twice in one frame.

const cmd = await import("../../../src/console/cmd.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
import { menuState } from "../../../src/ui/menu/menu_state.ts";
const menu = await import("../../../src/games/quake/menu.ts");
const menu_state_ns = await import("../../../src/ui/menu/menu_state.ts");
const { cls } = await import("../../../src/client/session.ts");
import { TC_BindClient, TC_StateTest } from "../../support/client_bind.ts";
import { soundState } from "../../../src/audio/output.ts";
const sound = await import("../../../src/audio/channels.ts");
const snd_dma = await import("../../../src/audio/output.ts");
const snd_mem = await import("../../../src/audio/sample_cache.ts");

const { K_DOWNARROW, K_ENTER, K_ESCAPE, K_TAB, K_UPARROW } = await import(
  "../../../src/platform/key_codes.ts"
);

cmd.cbufInit();
cmd.cmdInit();
keys.keyInit();
menu.mInit();

const FILE_STATE = {
  cls: { state: 0, demonum: -1, demoplayback: false, signon: 0 },
};

// Every test runs with FILE_STATE set and restores it after
const stateTest = (name: string, fn: () => void) =>
  TC_StateTest(name, FILE_STATE, fn);
keys.keySetExternals({ cls });

let localSounds = 0;
TC_BindClient({
  sLocalSound: () => {
    localSounds++;
  },
});

// Runs the command buffer and returns what the bound commands did
let traced: string[] = [];
cmd.cmdAddCommand("+trace", () => {
  traced.push("+trace " + cmd.cmdArgv(1));
});
cmd.cmdAddCommand("-trace", () => {
  traced.push("-trace " + cmd.cmdArgv(1));
});

function runBuffer() {
  traced = [];
  cmd.cbufExecute();
  return traced.join(",");
}

// KEYS

stateTest("keyEvent drops key-ups for keys that were never down", () => {
  const oldBindings = keyState.keybindings.slice();

  try {
    keys.keyClearStates();
    keyState.keyDest = keyCodes.key_game;
    keys.keySetBinding(119, "+trace"); // 'w'
    runBuffer();

    const count = keyState.keyCount;
    keys.keyEvent(119, false); // stray: e.g. released after alt-tabbing back
    assertEqual(runBuffer(), "", "a stray key-up sends no -command");
    assertEqual(keyState.keyCount, count, "a stray key-up is not a keypress");

    keys.keyEvent(119, true);
    keys.keyEvent(119, false);
    assertEqual(
      runBuffer(),
      "+trace 119,-trace 119",
      "a real press and release still work",
    );

    keys.keyEvent(119, false);
    assertEqual(runBuffer(), "", "a second key-up is stray too");
  } finally {
    keyState.keybindings.splice(0, keyState.keybindings.length, ...oldBindings);
    keys.keyClearStates();
  }
});

stateTest("in a demo most keys open the menu but Tab shows the scores", () => {
  const oldBindings = keyState.keybindings.slice();

  try {
    keys.keyClearStates();
    keyState.keyDest = keyCodes.key_game;
    cls.demoplayback = true;
    keys.keySetBinding(K_TAB, "+showscores");
    runBuffer();

    keys.keyEvent(K_TAB, true);
    keys.keyEvent(K_TAB, false);
    assertEqual(
      keyState.keyDest,
      keyCodes.key_game,
      "Tab leaves the menu shut",
    );

    keys.keyEvent(120, true); // 'x'
    keys.keyEvent(120, false);
    assertEqual(keyState.keyDest, keyCodes.key_menu, "another key opens it");
  } finally {
    keyState.keybindings.splice(0, keyState.keybindings.length, ...oldBindings);
    keyState.keyDest = keyCodes.key_game;
    keys.keyClearStates();
  }
});

stateTest("a stray key-up does not answer a modal prompt", () => {
  keys.keyClearStates();
  let answer = null;
  keys.keyBeginModal((yes) => {
    answer = yes;
  });

  try {
    keys.keyEvent(121, false); // stray 'y' up
    assertEqual(keys.keyModalActive(), true, "the prompt is still waiting");
    keys.keyEvent(110, true); // 'n'
    keys.keyEvent(110, false);
    assertEqual(answer, false, "the next real key answers it");
  } finally {
    if (keys.keyModalActive()) {
      keys.keyEvent(K_ESCAPE, true);
      keys.keyEvent(K_ESCAPE, false);
    }

    keys.keyClearStates();
  }
});

stateTest("menus let held arrow keys repeat but not Enter", () => {
  keys.keyClearStates();
  menu.mMenuMainF();
  assertEqual(keyState.keyDest, keyCodes.key_menu, "main menu open");

  try {
    localSounds = 0;
    keys.keyEvent(K_DOWNARROW, true);
    keys.keyEvent(K_DOWNARROW, true); // browser autorepeat
    keys.keyEvent(K_DOWNARROW, true);
    keys.keyEvent(K_DOWNARROW, false);
    assertEqual(localSounds, 3, "each arrow repeat moves the cursor");

    // Back up to Single Player, then hold Enter: one press only, so the
    // repeat doesn't also pick the single player menu's first item
    for (let i = 0; i < 3; i++) {
      keys.keyEvent(K_UPARROW, true);
      keys.keyEvent(K_UPARROW, false);
    }

    keys.keyEvent(K_ENTER, true);
    keys.keyEvent(K_ENTER, true); // repeat, ignored
    keys.keyEvent(K_ENTER, false);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_singleplayer,
      "Enter did not repeat",
    );
  } finally {
    keys.keyClearStates();
    keyState.keyDest = keyCodes.key_game;
  }
});

stateTest(
  "a held arrow just bound in the keys menu does not repeat into the list",
  () => {
    const oldBindings = keyState.keybindings.slice();
    keys.keyClearStates();
    cmd.cmdExecuteString("menu_keys");
    assertEqual(menuState.mState, menu_state_ns.m_keys, "keys menu open");

    try {
      keys.keyEvent(K_ENTER, true); // start the grab
      keys.keyEvent(K_ENTER, false);

      localSounds = 0;
      keys.keyEvent(K_UPARROW, true); // bound
      keys.keyEvent(K_UPARROW, true); // held past the repeat delay
      keys.keyEvent(K_UPARROW, true);
      assertEqual(localSounds, 1, "only the grab itself");
      keys.keyEvent(K_UPARROW, false);
      cmd.cbufExecute();
      assertEqual(
        keyState.keybindings[K_UPARROW],
        "+attack",
        "Up bound to the first action",
      );

      // A fresh press of the same key navigates and repeats again
      localSounds = 0;
      keys.keyEvent(K_UPARROW, true);
      keys.keyEvent(K_UPARROW, true);
      keys.keyEvent(K_UPARROW, false);
      assertEqual(localSounds, 2, "press and repeat both move the cursor");
    } finally {
      keyState.keybindings.splice(
        0,
        keyState.keybindings.length,
        ...oldBindings,
      );
      keys.keyClearStates();
      keyState.keyDest = keyCodes.key_game;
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
      const bits12 = snd_dma.sPrecacheSound("review/bits12.wav");
      assertExists(bits12);
      assertEqual(
        snd_mem.sLoadSound(bits12),
        null,
        "12-bit refused",
      );
      const empty = snd_dma.sPrecacheSound("review/empty.wav");
      assertExists(empty);
      assertEqual(
        snd_mem.sLoadSound(empty),
        null,
        "zero samples refused",
      );

      const ok16 = snd_dma.sPrecacheSound("review/ok16.wav");
      assertExists(ok16);
      const sc16 = snd_mem.sLoadSound(ok16);
      assertEqual(sc16 !== null && sc16.length, 500, "16-bit still loads");
    });
  },
);

stateTest("S_LoadSound refuses damaged files", () => {
  const DATA_LENGTH = 40; // makeWav's data chunk length, with no cue
  const RATE = 24;
  const damage = (offset: number, value: number) => {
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
      const sfx = snd_dma.sPrecacheSound("review/" + name + ".wav");
      assertExists(sfx);
      assertEqual(sfx.cache, null, name + " refused");
    }
    const exact = snd_dma.sPrecacheSound("review/exact.wav");
    assertEqual(exact?.cache?.length, 2000, "data up to the last byte loads");
    const slow = snd_dma.sPrecacheSound("review/rate1000.wav");
    assertEqual(slow?.cache?.length, 22050, "1000 Hz loads, resampled");
  });
});

stateTest("GetWavinfo counts whole 16-bit samples", () => {
  const wav = makeWav(4, { bits: 16 });
  new DataView(wav.buffer).setUint32(40, 7, true);
  assertEqual(snd_mem.getWavInfo("odd", wav).samples, 3, "7 bytes");
});

// A WAV of 400 samples with one more chunk of 4 bytes at its end
function withShortChunk(name: string) {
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
      const cue = snd_dma.sPrecacheSound("review/shortcue.wav");
      assertEqual(cue?.cache?.length, 400, "a short cue chunk: loaded");
      snd_dma.sStartSound(1, 1, cue, new Float32Array(3), 1, 0);
      assertEqual(ctx.playing.length, 1, "plays");
      assertEqual(ctx.playing[0].loop, false, "once");
      const fmt = snd_dma.sPrecacheSound("review/shortfmt.wav");
      assertExists(fmt);
      assertEqual(fmt.cache, null, "a short fmt chunk: refused");
    });
  },
);

stateTest("GetWavinfo drops a loop that starts at or past the end", () => {
  const lateWav = makeWav(400, { loopstart: 400 });
  const late = snd_mem.getWavInfo("latecue", lateWav);
  assertEqual(late.loopstart, -1, "loop start >= end: not looped");
  assertEqual(late.samples, 400, "all samples kept");

  const markedWav = makeWav(400, { loopstart: 100, mark: 200 });
  const marked = snd_mem.getWavInfo("marked", markedWav);
  assertEqual(marked.loopstart, 100, "a good cue is kept");
  assertEqual(marked.samples, 300, "the mark chunk sets the loop end");
});

stateTest(
  "GetWavinfo plays a loop that ends past the data once, unlooped",
  () => {
    // the mark chunk puts the loop end at 500, past the 400 samples
    const longWav = makeWav(400, { loopstart: 100, mark: 400 });
    const long = snd_mem.getWavInfo("longloop", longWav);
    assertEqual(long.loopstart, -1, "not looped");
    assertEqual(long.samples, 400, "all the data, no more");
  },
);

stateTest(
  "an identical sound started twice in one frame starts the second one offset",
  () => {
    withSound((ctx) => {
      const sfx = snd_dma.sPrecacheSound("review/ok.wav");
      const origin = new Float32Array(3);
      const zero = new Float32Array(3);
      const fwd = new Float32Array([1, 0, 0]);
      const right = new Float32Array([0, -1, 0]);
      const up = new Float32Array([0, 0, 1]);
      snd_dma.sUpdate(zero, fwd, right, up);

      // Math.random is the C rand(); pin it so the skip is known
      const oldRandom = Math.random;
      Math.random = () => 0.5;

      try {
        snd_dma.sStartSound(1, 1, sfx, origin, 1, 0);
        snd_dma.sStartSound(2, 1, sfx, origin, 1, 0);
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
        assertExists(ch);
        assertEqual(ch.pos, skip, "pos holds the skip");
        assertEqual(
          ch.end,
          soundState.paintedtime + 2000 - skip,
          "end moves in by the skip",
        );

        // A different sound in the same frame is not offset
        snd_dma.sStartSound(
          4,
          1,
          snd_dma.sPrecacheSound("review/ok16.wav"),
          origin,
          1,
          0,
        );
        assertEqual(ctx.sources[2].offset, 0, "another sfx starts at 0");

        // Next frame: the earlier ones count as mixed, no offset
        snd_dma.sUpdate(zero, fwd, right, up);
        snd_dma.sStartSound(3, 1, sfx, origin, 1, 0);
        assertEqual(ctx.sources[3].offset, 0, "a later frame starts at 0");
      } finally {
        Math.random = oldRandom;
      }
    });
  },
);
