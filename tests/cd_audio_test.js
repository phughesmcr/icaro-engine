// Tests for the CD music fixes from the second port review (CD-1, CD-2 and
// part of CD-3), against WinQuake/cd_win.c, and for music tracks inside paks,
// against QuakeSpasm bgmusic.c BGM_PlayCDtrack and BGM_Play.
import { assertEqual } from "./assert.js";
import { sound_state } from "../src/core/sound_state.ts";

const cmd = await import("../src/core/cmd.ts");
const cd_audio = await import("../src/platform/browser/cd_audio.ts");
const snd_dma = await import("../src/core/snd_dma.ts");
const pak = await import("../src/core/pak.ts");
const sound = await import("../src/core/sound.ts");
cmd.Cbuf_Init();
cmd.Cmd_Init();

// a stand-in for HTMLAudioElement; play() always succeeds
class FakeAudio {
  constructor() {
    this.src = "";
    this.loop = false;
    this.volume = 1;
    this.currentTime = 0;
    this.onerror = null;
    this.onended = null;
    this.error = null;
    this.plays = [];
    this.pauses = 0;
    FakeAudio.last = this;
  }

  play() {
    this.plays.push(this.src);
    return Promise.resolve();
  }

  pause() {
    this.pauses++;
  }
}

// two candidates per track, so a load error falls through to the second
function trackURLs(track) {
  const name = "track" + String(track).padStart(2, "0");
  return ["a/" + name + ".ogg", "b/" + name + ".ogg"];
}

// Runs fn with Audio stubbed and the CD system initialized, then shuts it down
async function withCD(fn) {
  const hadAudio = "Audio" in globalThis;
  const oldAudio = globalThis.Audio;
  globalThis.Audio = FakeAudio;
  FakeAudio.last = null;

  try {
    cd_audio.CDAudio_Init();
    cd_audio.CDAudio_SetTrackURLProvider(trackURLs);
    await fn();
  } finally {
    cd_audio.CDAudio_Shutdown();
    cd_audio.CDAudio_SetTrackURLProvider(null);
    if (hadAudio) globalThis.Audio = oldAudio;
    else delete globalThis.Audio;
  }
}

function cdCommand(args) {
  cmd.Cmd_ExecuteString("cd " + args, cmd.src_command);
}

Deno.test("CD-1: a stopped track does not come back on unpause", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const plays = el.plays.length;
    cd_audio.CDAudio_Stop();
    cd_audio.CDAudio_Pause();
    cd_audio.CDAudio_Resume();
    assertEqual(el.plays.length, plays, "no play() after Stop");
  });
});

Deno.test("CD-1: stopping while paused keeps the paused track for Resume", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    cd_audio.CDAudio_Pause();
    const pauses = el.pauses;
    const plays = el.plays.length;
    cd_audio.CDAudio_Stop();
    assertEqual(
      el.pauses,
      pauses,
      "Stop while paused leaves the element alone",
    );
    cd_audio.CDAudio_Resume();
    assertEqual(el.plays.length, plays + 1, "Resume plays the paused track");
    assertEqual(el.plays[el.plays.length - 1], "a/track02.ogg", "same track");
  });
});

Deno.test("CD-1: a load falling through its candidates while paused survives Stop", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    cd_audio.CDAudio_Pause();
    cd_audio.CDAudio_Stop();
    el.onerror();
    assertEqual(el.src, "b/track02.ogg", "next candidate loaded");
    cd_audio.CDAudio_Resume();
    assertEqual(
      el.plays[el.plays.length - 1],
      "b/track02.ogg",
      "Resume plays it",
    );
  });
});

Deno.test("CD-2: a bad track keeps the current music playing", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const pauses = el.pauses;

    // a map with sounds 0 sends svc_cdtrack 0
    cd_audio.CDAudio_Play(0, false);
    assertEqual(el.pauses, pauses, "not stopped");
    assertEqual(el.src, "a/track02.ogg", "source unchanged");

    // looping wasn't cleared, so the end of the track doesn't stop it
    el.onended();
    cd_audio.CDAudio_Pause();
    assertEqual(el.pauses, pauses + 1, "still playing after onended");
  });
});

Deno.test("CD-2: a track with no URL keeps the current music playing", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const pauses = el.pauses;
    cd_audio.CDAudio_SetTrackURLProvider((track) =>
      track === 2 ? trackURLs(track) : []
    );
    cd_audio.CDAudio_Play(3, false);
    assertEqual(el.pauses, pauses, "not stopped");
    assertEqual(el.src, "a/track02.ogg", "source unchanged");
  });
});

Deno.test("CD-3: the track number wraps to a byte, as in C", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(258, true);
    const el = FakeAudio.last;
    assertEqual(el.src, "a/track02.ogg", "258 plays track 2");

    // 256 wraps to 0: a bad track
    cd_audio.CDAudio_Play(256, true);
    assertEqual(el.src, "a/track02.ogg", "256 rejected");

    // -1 wraps to 255, a track like any other: bgmusic.c looks for its file
    cd_audio.CDAudio_Play(-1, true);
    assertEqual(el.src, "a/track255.ogg", "-1 plays track 255");
  });
});

Deno.test("CD-3: cd subcommands ignore case, as Q_strcasecmp does", async () => {
  await withCD(() => {
    cdCommand("LOOP 3");
    const el = FakeAudio.last;
    assertEqual(el !== null && el.src, "a/track03.ogg", "LOOP plays");
    const pauses = el.pauses;
    cdCommand("Pause");
    assertEqual(el.pauses, pauses + 1, "Pause pauses");
  });
});

Deno.test("Shutdown while paused forgets the paused track", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    cd_audio.CDAudio_Pause();
  });

  await withCD(() => {
    // Resume has nothing to restart, so the same track loads afresh
    cd_audio.CDAudio_Resume();
    assertEqual(FakeAudio.last, null, "no element from Resume");
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    assertEqual(
      el !== null && el.src,
      "a/track02.ogg",
      "same track loads after re-init",
    );
  });
});

// Runs fn with a stub AudioContext and the sound system started.
// mode: 'ok' routes the element, 'nocontext' has no AudioContext at all,
// 'throws' makes createMediaElementSource throw.
async function withSound(mode, fn) {
  const hadWindow = "window" in globalThis;
  const oldWindow = globalThis.window;
  const oldVolume = sound.bgmvolume.value;
  const gains = [];

  class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.sampleRate = 44100;
      this.destination = {};
    }

    createGain() {
      const g = { gain: { value: 1 }, connect() {}, disconnect() {} };
      gains.push(g);
      return g;
    }

    createMediaElementSource() {
      if (mode === "throws") throw new Error("InvalidStateError");
      return { connect() {}, disconnect() {} };
    }

    suspend() {
      this.state = "suspended";
      return Promise.resolve();
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  globalThis.window = mode === "nocontext" ?
    {} :
    { AudioContext: FakeAudioContext };

  try {
    snd_dma.S_Init();
    await withCD(() => fn(gains));
  } finally {
    snd_dma.S_Shutdown();
    sound_state.snd_blocked = 0;
    sound.bgmvolume.value = oldVolume;
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
}

Deno.test("CD-3: routed through the gain node, the node alone sets the level", async () => {
  await withSound("ok", (gains) => {
    sound.bgmvolume.value = 0.5;
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const gain = gains[gains.length - 1];
    assertEqual(el.volume, 1, "element stays at 1.0");
    assertEqual(gain.gain.value, 0.5, "gain node follows bgmvolume at play");

    sound.bgmvolume.value = 0.25;
    cd_audio.CDAudio_Update();
    assertEqual(el.volume, 1, "element still 1.0 after a change");
    assertEqual(gain.gain.value, 0.25, "gain node follows bgmvolume");
  });
});

Deno.test("CD-3: unrouted (routing throws), the element volume follows bgmvolume", async () => {
  await withSound("throws", () => {
    sound.bgmvolume.value = 0.5;
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    assertEqual(el.volume, 0.5, "element volume at play");

    sound.bgmvolume.value = 0.25;
    cd_audio.CDAudio_Update();
    assertEqual(el.volume, 0.25, "element follows bgmvolume");
  });
});

Deno.test("CD-3: unrouted (no AudioContext), the element volume follows bgmvolume", async () => {
  await withSound("nocontext", () => {
    sound.bgmvolume.value = 0.75;
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    assertEqual(el.volume, 0.75, "element volume at play");

    sound.bgmvolume.value = 0.5;
    cd_audio.CDAudio_Update();
    assertEqual(el.volume, 0.5, "element follows bgmvolume");
  });
});

Deno.test("CD-3: an unrouted element pauses with the hidden tab and resumes with it", async () => {
  await withSound("throws", () => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const plays = el.plays.length;
    const pauses = el.pauses;

    snd_dma.S_BlockSound();
    assertEqual(el.pauses, pauses + 1, "paused when sound is blocked");
    snd_dma.S_BlockSound();
    assertEqual(el.pauses, pauses + 1, "a second block does not pause again");
    snd_dma.S_UnblockSound();
    assertEqual(el.plays.length, plays, "still blocked once");
    snd_dma.S_UnblockSound();
    assertEqual(el.plays.length, plays + 1, "plays again on unblock");
    assertEqual(el.plays[el.plays.length - 1], "a/track02.ogg", "same track");
  });
});

Deno.test("CD-3: a hidden tab leaves a routed element and a paused track alone", async () => {
  await withSound("ok", () => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const pauses = el.pauses;
    const plays = el.plays.length;
    snd_dma.S_BlockSound();
    snd_dma.S_UnblockSound();
    assertEqual(
      el.pauses,
      pauses,
      "the AudioContext silences a routed element",
    );
    assertEqual(el.plays.length, plays, "no extra play()");
  });

  await withSound("throws", () => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    cd_audio.CDAudio_Pause();
    const pauses = el.pauses;
    const plays = el.plays.length;
    snd_dma.S_BlockSound();
    snd_dma.S_UnblockSound();
    assertEqual(el.pauses, pauses, "a user-paused track is not paused again");
    assertEqual(el.plays.length, plays, "and not resumed");
  });
});

Deno.test("CD-3: cd eject stops the playing track, cd close does nothing", async () => {
  await withCD(() => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    const pauses = el.pauses;
    cdCommand("close");
    assertEqual(el.pauses, pauses, "close leaves the music playing");
    cdCommand("EJECT");
    assertEqual(el.pauses, pauses + 1, "eject stops the music");
    cd_audio.CDAudio_Resume();
    assertEqual(el.plays.length, 1, "a stopped track is not resumed");
  });
});

Deno.test("CD-3: a track started or resumed while hidden waits for the tab to return", async () => {
  await withSound("throws", () => {
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudio.last;
    snd_dma.S_BlockSound();
    const plays = el.plays.length;

    cd_audio.CDAudio_Play(3, true);
    assertEqual(
      el.plays.length,
      plays,
      "a new track does not play while hidden",
    );
    assertEqual(el.src, "a/track03.ogg", "but it is loaded");

    cd_audio.CDAudio_Pause();
    cd_audio.CDAudio_Resume();
    assertEqual(el.plays.length, plays, "Resume does not play while hidden");

    snd_dma.S_UnblockSound();
    assertEqual(el.plays.length, plays + 1, "plays on unblock");
    assertEqual(
      el.plays[el.plays.length - 1],
      "a/track03.ogg",
      "the new track",
    );
  });
});

function makePak(entries) {
  let dirofs = 12;
  for (const body of Object.values(entries)) dirofs += body.length;
  const count = Object.keys(entries).length;
  const bytes = new Uint8Array(dirofs + 64 * count);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PACK"), 0);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * count, true);
  let pos = 12;
  Object.entries(entries).forEach(([name, text], i) => {
    const body = new TextEncoder().encode(text);
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

// Search paths can't be removed, so each test mounts directories of its own.
// Each pak is the player's own (COM_SetUserPaks), so nothing is on disk.
async function mountPaks(dirs) {
  const paks = new Map();
  for (const [dir, entries] of Object.entries(dirs)) {
    paks.set(dir + "/pak0.pak", new Blob([makePak(entries)]));
  }
  pak.COM_SetUserPaks(paks);
  try {
    for (const dir of Object.keys(dirs)) {
      assertEqual(await pak.COM_AddGameDirectory(dir), 1, dir + " mounted");
    }
  } finally {
    pak.COM_SetUserPaks(new Map());
  }
}

// Runs fn with the CD system looking for tracks in dirs (highest priority
// first) and blob: URLs recorded
async function withPakMusic(dirs, fn) {
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  const blobs = new Map();
  const revoked = [];
  let count = 0;
  URL.createObjectURL = (blob) => {
    const url = "blob:test/" + (++count);
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => revoked.push(url);
  cd_audio.CDAudio_SetMusicExtensions(["ogg", "mp3"]);

  try {
    await withCD(async () => {
      cd_audio.CDAudio_SetTrackURLProvider((track) =>
        cd_audio.CDAudio_TrackURLs(track, dirs)
      );
      await fn({
        revoked,
        // what the element has: a URL, or a blob's type and text
        async loaded() {
          await new Promise((resolve) => setTimeout(resolve, 0));
          const src = FakeAudio.last.src;
          const blob = blobs.get(src);
          return blob === undefined ?
            src :
            blob.type.split(";")[0] + " " + await blob.text();
        },
      });
    });
  } finally {
    cd_audio.CDAudio_SetMusicExtensions(null);
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
}

function failElement() {
  FakeAudio.last.error = { code: 4 };
  FakeAudio.last.onerror();
}

Deno.test("a track in a pak is searched for game directory first, then extension, pak before loose", async () => {
  await mountPaks({
    "order/id1": {
      "music/track02.ogg": "id1 ogg",
      "music/track02.mp3": "id1 mp3",
    },
    "order/mod": { "music/track02.mp3": "mod mp3" },
  });

  cd_audio.CDAudio_SetMusicExtensions(["ogg", "mp3"]);
  try {
    assertEqual(
      cd_audio.CDAudio_TrackURLs(2, ["order/mod", "order/id1"]).join(" "),
      "order/mod/music/track02.ogg " +
        "pak:order/mod/music/track02.mp3 order/mod/music/track02.mp3 " +
        "pak:order/id1/music/track02.ogg order/id1/music/track02.ogg " +
        "pak:order/id1/music/track02.mp3 order/id1/music/track02.mp3",
      "candidates",
    );
  } finally {
    cd_audio.CDAudio_SetMusicExtensions(null);
  }
});

Deno.test("a pak track plays from a blob URL, falling through as loose files do", async () => {
  await mountPaks({
    "play/id1": { "music/track180.mp3": "id1 mp3" },
    "play/mod": { "music/track180.mp3": "mod mp3" },
  });

  await withPakMusic(["play/mod", "play/id1"], async (t) => {
    // past a CD's 99 tracks, as Arcane Dimensions' is
    cd_audio.CDAudio_Play(180, true);
    const el = FakeAudio.last;
    assertEqual(el.src, "play/mod/music/track180.ogg", "mod's loose ogg");
    failElement();
    assertEqual(await t.loaded(), "audio/mpeg mod mp3", "mod's pak");
    assertEqual(el.plays[el.plays.length - 1], el.src, "playing");
    assertEqual(el.loop, true, "looping");

    // a pak entry the browser can't decode falls back in the same order
    const first = el.src;
    failElement();
    assertEqual(el.src, "play/mod/music/track180.mp3", "mod's loose mp3");
    failElement();
    assertEqual(el.src, "play/id1/music/track180.ogg", "id1's loose ogg");
    failElement();
    assertEqual(await t.loaded(), "audio/mpeg id1 mp3", "id1's pak");
    assertEqual(t.revoked.join(" "), first, "the first blob is revoked");
  });
});

Deno.test("a track in no pak is only looked for as loose files", async () => {
  await mountPaks({ "none/id1": { "music/track02.ogg": "two" } });

  await withPakMusic(["none/id1"], async (t) => {
    cd_audio.CDAudio_Play(3, true);
    assertEqual(await t.loaded(), "none/id1/music/track03.ogg", "loose ogg");
    failElement();
    assertEqual(await t.loaded(), "none/id1/music/track03.mp3", "loose mp3");
    failElement();
    cd_audio.CDAudio_Pause();
    const plays = FakeAudio.last.plays.length;
    cd_audio.CDAudio_Resume();
    assertEqual(FakeAudio.last.plays.length, plays, "nothing to resume");
  });
});

Deno.test("of a directory's paks, the later one's track plays, as common.c searches", async () => {
  const paks = new Map(
    ["pak0", "pak1"].map((name) => [
      "two/id1/" + name + ".pak",
      new Blob([makePak({ "music/track02.ogg": name })]),
    ]),
  );
  pak.COM_SetUserPaks(paks);
  try {
    assertEqual(await pak.COM_AddGameDirectory("two/id1"), 2, "mounted");
  } finally {
    pak.COM_SetUserPaks(new Map());
  }

  await withPakMusic(["two/id1"], async (t) => {
    cd_audio.CDAudio_Play(2, true);
    assertEqual(await t.loaded(), "audio/ogg pak1", "pak1's entry");
  });
});

Deno.test("the music command plays a file from a pak", async () => {
  await mountPaks({ "cmd/id1": { "music/boss.mp3": "boss" } });
  const oldDirs = pak.COM_GetLooseFileBasePaths();
  pak.COM_SetLooseFileBasePaths(["cmd/id1/"]);

  try {
    await withPakMusic([], async (t) => {
      cd_audio.BGM_Play("Boss.mp3");
      assertEqual(await t.loaded(), "audio/mpeg boss", "pak entry");
    });
  } finally {
    pak.COM_SetLooseFileBasePaths(oldDirs);
  }
});

// The browser's path for a big pak such as Arcane Dimensions' pak0
Deno.test("a lazily opened pak reads a track when it plays and does not keep it", async () => {
  pak.COM_SetLazyPakSize(16);
  try {
    await mountPaks({ "lazy/ad": { "music/track180.ogg": "ad ogg" } });
  } finally {
    pak.COM_SetLazyPakSize(pak.COM_LAZY_PAK_SIZE);
  }

  assertEqual(
    pak.COM_PakEntryIsDeferred("music/track180.ogg", 5000000),
    true,
    "not fetched with the pak",
  );
  assertEqual(
    pak.COM_PakEntryIsDeferred("sound/music/a.wav", 100),
    false,
    "only the music directory",
  );
  assertEqual(pak.COM_FindFile("music/track180.ogg"), null, "not fetched");

  await withPakMusic(["lazy/ad"], async (t) => {
    cd_audio.CDAudio_Play(180, true);
    assertEqual(await t.loaded(), "audio/ogg ad ogg", "read on demand");
    assertEqual(pak.COM_FindFile("music/track180.ogg"), null, "not kept");
  });
});

Deno.test("music stopped while its pak entry is read does not start", async () => {
  await mountPaks({ "stop/id1": { "music/track02.ogg": "two" } });

  await withPakMusic(["stop/id1"], async (t) => {
    cd_audio.CDAudio_Play(2, true);
    cd_audio.CDAudio_Stop();
    assertEqual(await t.loaded(), "", "no source");
    assertEqual(FakeAudio.last.plays.length, 0, "no play()");
  });
});

// 8-bit mono PCM WAV; loopstart >= 0 adds the cue chunk GetWavinfo reads
function makeWav(rate, samples, loopstart) {
  const cue = loopstart >= 0 ? 8 + 28 : 0;
  const bytes = new Uint8Array(12 + 8 + 16 + cue + 8 + samples + (samples & 1));
  const view = new DataView(bytes.buffer);
  const tag = (ofs, s) => {
    for (let i = 0; i < 4; i++) bytes[ofs + i] = s.charCodeAt(i);
  };

  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVE");
  let p = 12;
  tag(p, "fmt ");
  view.setUint32(p + 4, 16, true);
  view.setUint16(p + 8, 1, true); // PCM
  view.setUint16(p + 10, 1, true); // mono
  view.setUint32(p + 12, rate, true);
  view.setUint32(p + 16, rate, true);
  view.setUint16(p + 20, 1, true);
  view.setUint16(p + 22, 8, true);
  p += 24;
  if (cue) {
    tag(p, "cue ");
    view.setUint32(p + 4, 28, true);
    view.setUint32(p + 8, 1, true);
    view.setUint32(p + 32, loopstart, true); // sampleOffset, read at chunk + 32
    p += cue;
  }

  tag(p, "data");
  view.setUint32(p + 4, samples, true);
  for (let i = 0; i < samples; i++) {
    bytes[p + 8 + i] = i & 0xff;
  }

  return bytes;
}

// A pak in memory holding the given files
function addFakePack(files) {
  let size = 0;
  for (const f of files) size += f.data.length;
  const data = new Uint8Array(size);
  const entries = [];
  let pos = 0;
  for (const f of files) {
    data.set(f.data, pos);
    entries.push({ name: f.name, filepos: pos, filelen: f.data.length });
    pos += f.data.length;
  }

  pak.COM_AddPack({ filename: "test.pak", files: entries, data: data.buffer });
}

addFakePack([
  { name: "sound/test/tone11.wav", data: makeWav(11025, 1000, -1) },
  { name: "sound/test/tone22.wav", data: makeWav(22050, 1000, -1) },
  { name: "sound/ambience/water1.wav", data: makeWav(11025, 400, 0) },
  { name: "sound/ambience/wind2.wav", data: makeWav(11025, 400, 0) },
]);

// CD MUSIC

class FakeAudioZzSplit {
  constructor() {
    this.src = "";
    this.loop = false;
    this.volume = 1;
    this.currentTime = 0;
    this.onerror = null;
    this.onended = null;
    this.error = null;
    this.plays = [];
    this.pauses = 0;
    // what the next play() does: 'ok', 'blocked' or 'missing'
    this.next = "ok";
    FakeAudioZzSplit.last = this;
  }

  play() {
    this.plays.push(this.src);
    const outcome = this.next;
    if (outcome === "blocked") {
      const e = new Error("autoplay");
      e.name = "NotAllowedError";
      return Promise.reject(e);
    }

    if (outcome === "missing") {
      const e = new Error("no source");
      e.name = "NotSupportedError";
      return Promise.reject(e);
    }

    return Promise.resolve();
  }

  pause() {
    this.pauses++;
  }
}

// let promise callbacks run
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("CDAudio_TrackURLs searches the mission pack before id1, then bgmusic.c's extension order", () => {
  try {
    cd_audio.CDAudio_SetMusicExtensions(["ogg", "mp3"]);
    const urls = cd_audio.CDAudio_TrackURLs(2, ["static/rogue", "static"]);
    assertEqual(
      urls.join(" "),
      "static/rogue/music/track02.ogg static/rogue/music/track02.mp3 static/music/track02.ogg static/music/track02.mp3",
      "candidates",
    );
  } finally {
    cd_audio.CDAudio_SetMusicExtensions(null);
  }
});

Deno.test("CD tracks fall through missing files and retry autoplay on a user gesture", async () => {
  const hadAudio = "Audio" in globalThis;
  const oldAudio = globalThis.Audio;
  globalThis.Audio = FakeAudioZzSplit;

  try {
    // two candidates per directory
    cd_audio.CDAudio_SetMusicExtensions(["ogg", "mp3"]);
    cd_audio.CDAudio_Init();
    cd_audio.CDAudio_SetTrackURLProvider((track) =>
      cd_audio.CDAudio_TrackURLs(track, ["static/rogue", "static"])
    );

    // the rogue ogg is missing: the mp3 next to it plays
    cd_audio.CDAudio_Play(2, true);
    const el = FakeAudioZzSplit.last;
    assertEqual(el.src, "static/rogue/music/track02.ogg", "first candidate");
    el.onerror();
    assertEqual(el.src, "static/rogue/music/track02.mp3", "second candidate");
    assertEqual(el.plays.length, 2, "play per candidate");
    await settle();

    // a missing URL isn't fetched again
    cd_audio.CDAudio_Stop();
    cd_audio.CDAudio_Play(2, true);
    assertEqual(
      el.src,
      "static/rogue/music/track02.mp3",
      "known-missing ogg skipped",
    );

    // autoplay refused: the next gesture (S_UnlockAudio) plays it, once
    el.next = "blocked";
    cd_audio.CDAudio_Play(3, true);
    await settle();
    el.next = "ok";
    const before = el.plays.length;
    snd_dma.S_UnlockAudio();
    assertEqual(el.plays.length, before + 1, "retried on the gesture");
    await settle();
    snd_dma.S_UnlockAudio();
    assertEqual(el.plays.length, before + 1, "no retry once playing");

    // a load error from an earlier track does nothing
    cd_audio.CDAudio_Play(4, true);
    const stale = el.onerror;
    cd_audio.CDAudio_Play(5, true);
    stale();
    assertEqual(
      el.src,
      "static/rogue/music/track05.ogg",
      "stale error ignored",
    );

    // every candidate missing: the track stops counting as playing
    el.next = "missing";
    for (let i = 0; i < 4; i++) {
      el.onerror();
    }
    await settle();
    const pauses = el.pauses;
    cd_audio.CDAudio_Pause();
    assertEqual(
      el.pauses,
      pauses,
      "not playing after the last candidate failed",
    );

    // paused while the candidates fail: Resume has nothing to restart, and
    // the same track can be asked for again
    el.next = "ok";
    cd_audio.CDAudio_Play(8, true);
    cd_audio.CDAudio_Pause();
    const plays = el.plays.length;
    for (let i = 0; i < 4; i++) {
      el.onerror();
    }
    assertEqual(el.plays.length, plays, "no play() while paused");
    cd_audio.CDAudio_Resume();
    assertEqual(
      el.plays.length,
      plays,
      "Resume after every candidate failed does nothing",
    );
    cd_audio.CDAudio_Pause();
    assertEqual(el.pauses, pauses + 1, "still not playing");

    // Stop drops a pending gesture retry
    el.next = "blocked";
    cd_audio.CDAudio_Play(9, true);
    await settle();
    cd_audio.CDAudio_Stop();
    el.next = "ok";
    const stopped = el.plays.length;
    snd_dma.S_UnlockAudio();
    assertEqual(el.plays.length, stopped, "no retry after Stop");

    // a network error isn't remembered as a missing file
    cd_audio.CDAudio_Play(10, true);
    el.error = { code: 2 };
    el.onerror();
    el.error = null;
    cd_audio.CDAudio_Stop();
    cd_audio.CDAudio_Play(10, true);
    assertEqual(
      el.src,
      "static/rogue/music/track10.ogg",
      "retried after a network error",
    );
  } finally {
    cd_audio.CDAudio_SetMusicExtensions(null);
    cd_audio.CDAudio_Shutdown();
    if (hadAudio) globalThis.Audio = oldAudio;
    else delete globalThis.Audio;
  }
});
