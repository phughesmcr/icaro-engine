// Tests for CD tracks (track numbers played from music files), against
// WinQuake/cd_win.c, and for music tracks inside paks, against QuakeSpasm
// bgmusic.c BGM_PlayCDtrack and BGM_Play.

import {
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../../support/assert.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { webAudioOutput } from "../../../../src/platform/browser/audio/web_audio_device.ts";
import { soundState } from "../../../../src/audio/output.ts";

const cmd = await import("../../../../src/console/cmd.ts");
const cmd_state = await import("../../../../src/console/cmd_state.ts");
const cvar = await import("../../../../src/console/cvar.ts");
const cd_audio = await import(
  "../../../../src/platform/browser/audio/cd_audio.ts"
);
const snd_dma = await import("../../../../src/audio/output.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
wireServerPorts({ ...noClientPorts, audio: snd_dma.audioOutputPorts });
const pak = await import("../../../../src/fs/game_files.ts");
const { COM_LAZY_PAK_SIZE } = await import(
  "../../../../src/fs/readers.ts"
);
const sound = await import("../../../../src/audio/channels.ts");
cmd.cbufInit();
cmd.cmdInit();

// a stand-in for HTMLAudioElement
class FakeAudio {
  /** the last one made */
  static last: FakeAudio | null = null;
  src = "";
  loop = false;
  volume = 1;
  currentTime = 0;
  onerror: (() => void) | null = null;
  onended: (() => void) | null = null;
  error: { code: number } | null = null;
  readonly plays: string[] = [];
  pauses = 0;
  /** what the next play() does */
  next: "ok" | "blocked" | "missing" = "ok";

  constructor() {
    FakeAudio.last = this;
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

  /** The current source fails to load, as the browser reports it */
  fail() {
    assertExists(this.onerror, "listens for errors");
    this.onerror();
  }
}

/** The element the music plays in */
function element(): FakeAudio {
  assertExists(FakeAudio.last, "an element was made");
  return FakeAudio.last;
}

// two candidates per track, so a load error falls through to the second
function trackURLs(track: number): string[] {
  const name = "track" + String(track).padStart(2, "0");
  return ["a/" + name + ".ogg", "b/" + name + ".ogg"];
}

// Runs fn with Audio stubbed and the CD system initialized, then shuts it down
async function withCD(fn: () => void | Promise<void>): Promise<void> {
  using _audio = stubGlobal("Audio", FakeAudio);
  FakeAudio.last = null;

  try {
    cd_audio.cdAudioInit();
    cd_audio.cdAudioSetTrackURLProvider(trackURLs);
    await fn();
  } finally {
    cd_audio.cdAudioShutdown();
    cd_audio.cdAudioSetTrackURLProvider(null);
  }
}

function stopMusic() {
  cmd.cmdExecuteString("music_stop", cmd_state.srcCommand);
}

Deno.test("a stopped track does not come back on unpause", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const plays = el.plays.length;
    stopMusic();
    cd_audio.cdAudioPause();
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "no play() after Stop");
  });
});

Deno.test("a load falling through its candidates while paused waits for Resume", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    cd_audio.cdAudioPause();
    const plays = el.plays.length;
    el.fail();
    assertEqual(el.src, "b/track02.ogg", "next candidate loaded");
    assertEqual(el.plays.length, plays, "not played while paused");
    cd_audio.cdAudioResume();
    assertEqual(
      el.plays[el.plays.length - 1],
      "b/track02.ogg",
      "Resume plays it",
    );
  });
});

Deno.test("a track that ended without looping does not come back on unpause", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, false);
    const el = element();
    // an earlier pause must not leave the ended track to be resumed
    cd_audio.cdAudioPause();
    cd_audio.cdAudioResume();
    const plays = el.plays.length;
    assertExists(el.onended, "listens for the end");
    el.onended();
    cd_audio.cdAudioPause();
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "no play() after the end");
  });
});

/** Pause then resume: a play() only if music was playing. */
function resumes(el: FakeAudio): boolean {
  const plays = el.plays.length;
  cd_audio.cdAudioPause();
  cd_audio.cdAudioResume();
  return el.plays.length > plays;
}

Deno.test("a bad track stops the current music", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    assertEqual(resumes(el), true, "playing");

    // a map with sounds 0 sends svc_cdtrack 0: silence, as in QuakeSpasm
    cd_audio.cdAudioPlay(0, false);
    assertEqual(resumes(el), false, "stopped");

    // the next map's track starts afresh
    cd_audio.cdAudioPlay(2, true);
    assertEqual(element().src, "a/track02.ogg", "plays again");
  });
});

Deno.test("a track with no URL stops the current music", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    cd_audio.cdAudioSetTrackURLProvider((track) =>
      track === 2 ? trackURLs(track) : []
    );
    cd_audio.cdAudioPlay(3, false);
    assertEqual(resumes(el), false, "stopped");

    // nor does a paused one come back
    cd_audio.cdAudioPlay(2, true);
    cd_audio.cdAudioPause();
    const plays = el.plays.length;
    cd_audio.cdAudioPlay(3, false);
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "stopped while paused");
  });
});

Deno.test("the same track already playing continues", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const plays = el.plays.length;
    cd_audio.cdAudioPlay(2, true);
    assertEqual(FakeAudio.last, el, "same element");
    assertEqual(el.plays.length, plays, "not restarted");
  });
});

Deno.test("the track number wraps to a byte, as in C", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(258, true);
    assertEqual(element().src, "a/track02.ogg", "258 plays track 2");

    // 256 wraps to 0: a bad track, which stops the music
    cd_audio.cdAudioPlay(256, true);
    assertEqual(resumes(element()), false, "256 is track 0");

    // -1 wraps to 255, a track like any other: bgmusic.c looks for its file
    cd_audio.cdAudioPlay(-1, true);
    assertEqual(element().src, "a/track255.ogg", "-1 plays track 255");
  });
});

Deno.test("Shutdown while paused forgets the paused track", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    cd_audio.cdAudioPause();
  });

  await withCD(() => {
    // Resume has nothing to restart, so the same track loads afresh
    cd_audio.cdAudioResume();
    assertEqual(FakeAudio.last, null, "no element from Resume");
    cd_audio.cdAudioPlay(2, true);
    const el = FakeAudio.last;
    assertEqual(
      el !== null && el.src,
      "a/track02.ogg",
      "same track loads after re-init",
    );
  });
});

class FakeGain {
  readonly gain = { value: 1 };
  connect() {}
  disconnect() {}
}

// Runs fn with a stub AudioContext and the sound system started.
// mode: 'ok' routes the element, 'nocontext' has no AudioContext at all,
// 'throws' makes createMediaElementSource throw.
async function withSound(
  mode: "ok" | "nocontext" | "throws",
  fn: (gains: FakeGain[]) => void,
): Promise<void> {
  const oldVolume = sound.bgmvolume.value;
  const gains: FakeGain[] = [];

  class FakeAudioContext {
    state: AudioContextState = "running";
    readonly sampleRate = 44100;
    readonly destination = {};

    createGain() {
      const g = new FakeGain();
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

  using _window = stubGlobal(
    "window",
    mode === "nocontext" ? {} : { AudioContext: FakeAudioContext },
  );

  try {
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    await withCD(() => fn(gains));
  } finally {
    snd_dma.sShutdown();
    soundState.sndBlocked = 0;
    sound.bgmvolume.value = oldVolume;
  }
}

Deno.test("routed through the gain node, the node alone sets the level", async () => {
  await withSound("ok", (gains) => {
    sound.bgmvolume.value = 0.5;
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const gain = gains[gains.length - 1];
    assertEqual(el.volume, 1, "element stays at 1.0");
    assertEqual(gain.gain.value, 0.5, "gain node follows bgmvolume at play");

    sound.bgmvolume.value = 0.25;
    cd_audio.cdAudioUpdate();
    assertEqual(el.volume, 1, "element still 1.0 after a change");
    assertEqual(gain.gain.value, 0.25, "gain node follows bgmvolume");
  });
});

Deno.test("bgmvolume is kept between 0 and 1", async () => {
  await withSound("ok", (gains) => {
    cvar.cvarSetValue("bgmvolume", 3);
    cd_audio.cdAudioPlay(2, true);
    const gain = gains[gains.length - 1];
    assertEqual(sound.bgmvolume.value, 1, "clamped at play");
    assertEqual(gain.gain.value, 1, "gain at play");

    cvar.cvarSetValue("bgmvolume", -1);
    cd_audio.cdAudioUpdate();
    assertEqual(sound.bgmvolume.value, 0, "clamped by Update");
    assertEqual(gain.gain.value, 0, "gain after Update");
  });
});

Deno.test("the track that is playing carries on when it is asked for again", async () => {
  await withCD(() => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const pauses = el.pauses;
    cd_audio.cdAudioPlay(2, true);
    assertEqual(el.plays.length, 1, "not started again");
    assertEqual(el.pauses, pauses, "not stopped");
  });
});

Deno.test("unrouted (routing throws, or no AudioContext), the element volume follows bgmvolume", async () => {
  for (const mode of ["throws", "nocontext"] as const) {
    await withSound(mode, () => {
      sound.bgmvolume.value = 0.5;
      cd_audio.cdAudioPlay(2, true);
      const el = element();
      assertEqual(el.volume, 0.5, mode + ": element volume at play");

      sound.bgmvolume.value = 0.25;
      cd_audio.cdAudioUpdate();
      assertEqual(el.volume, 0.25, mode + ": element follows bgmvolume");
    });
  }
});

Deno.test("an unrouted element pauses with the hidden tab and resumes with it", async () => {
  await withSound("throws", () => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const plays = el.plays.length;
    const pauses = el.pauses;

    snd_dma.sBlockSound();
    assertEqual(el.pauses, pauses + 1, "paused when sound is blocked");
    snd_dma.sBlockSound();
    assertEqual(el.pauses, pauses + 1, "a second block does not pause again");
    snd_dma.sUnblockSound();
    assertEqual(el.plays.length, plays, "still blocked once");
    snd_dma.sUnblockSound();
    assertEqual(el.plays.length, plays + 1, "plays again on unblock");
    assertEqual(el.plays[el.plays.length - 1], "a/track02.ogg", "same track");
  });
});

Deno.test("a hidden tab leaves a routed element and a paused track alone", async () => {
  await withSound("ok", () => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const pauses = el.pauses;
    const plays = el.plays.length;
    snd_dma.sBlockSound();
    snd_dma.sUnblockSound();
    assertEqual(
      el.pauses,
      pauses,
      "the AudioContext silences a routed element",
    );
    assertEqual(el.plays.length, plays, "no extra play()");
  });

  await withSound("throws", () => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    cd_audio.cdAudioPause();
    const pauses = el.pauses;
    const plays = el.plays.length;
    snd_dma.sBlockSound();
    snd_dma.sUnblockSound();
    assertEqual(el.pauses, pauses, "a user-paused track is not paused again");
    assertEqual(el.plays.length, plays, "and not resumed");
  });
});

Deno.test("a track started or resumed while hidden waits for the tab to return", async () => {
  await withSound("throws", () => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    snd_dma.sBlockSound();
    const plays = el.plays.length;

    cd_audio.cdAudioPlay(3, true);
    assertEqual(
      el.plays.length,
      plays,
      "a new track does not play while hidden",
    );
    assertEqual(el.src, "a/track03.ogg", "but it is loaded");

    cd_audio.cdAudioPause();
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "Resume does not play while hidden");

    snd_dma.sUnblockSound();
    assertEqual(el.plays.length, plays + 1, "plays on unblock");
    assertEqual(
      el.plays[el.plays.length - 1],
      "a/track03.ogg",
      "the new track",
    );
  });
});

/** A pak file holding entries: names to text */
function makePak(entries: Record<string, string>): Uint8Array<ArrayBuffer> {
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
// Each pak is the player's own (comSetUserPaks), so nothing is on disk.
async function mountPaks(
  dirs: Record<string, Record<string, string>>,
): Promise<void> {
  const paks = new Map<string, Blob>();
  for (const [dir, entries] of Object.entries(dirs)) {
    paks.set(dir + "/pak0.pak", new Blob([makePak(entries)]));
  }
  pak.comSetUserPaks(paks);
  try {
    for (const dir of Object.keys(dirs)) {
      assertEqual(await pak.comAddGameDirectory(dir), 1, dir + " mounted");
    }
  } finally {
    pak.comSetUserPaks(new Map());
  }
}

/** What withPakMusic gives its test */
interface PakMusic {
  /** the blob: URLs revoked */
  readonly revoked: string[];
  /** what the element has: a URL, or a blob's type and text */
  loaded(): Promise<string>;
}

// Runs fn with the CD system looking for tracks in dirs (highest priority
// first) and blob: URLs recorded
async function withPakMusic(
  dirs: string[],
  fn: (t: PakMusic) => Promise<void>,
): Promise<void> {
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  const blobs = new Map<string, Blob>();
  const revoked: string[] = [];
  let count = 0;
  URL.createObjectURL = (blob) => {
    const url = "blob:test/" + (++count);
    assertInstanceOf(blob, Blob);
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => revoked.push(url);
  cd_audio.cdAudioSetMusicExtensions(["ogg", "mp3"]);

  try {
    await withCD(async () => {
      cd_audio.cdAudioSetTrackURLProvider((track) =>
        cd_audio.cdAudioTrackURLs(track, dirs)
      );
      await fn({
        revoked,
        async loaded() {
          await new Promise((resolve) => setTimeout(resolve, 0));
          const src = element().src;
          const blob = blobs.get(src);
          return blob === undefined ?
            src :
            blob.type.split(";")[0] + " " + await blob.text();
        },
      });
    });
  } finally {
    cd_audio.cdAudioSetMusicExtensions(null);
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
}

function failElement(): void {
  const el = element();
  el.error = { code: 4 };
  el.fail();
}

Deno.test("a track in a pak is searched for game directory first, then extension, pak before an unlisted loose file", async () => {
  await mountPaks({
    "order/id1": {
      "music/track02.ogg": "id1 ogg",
      "music/track02.mp3": "id1 mp3",
    },
    "order/mod": { "music/track02.mp3": "mod mp3" },
  });

  cd_audio.cdAudioSetMusicExtensions(["ogg", "mp3"]);
  try {
    assertEqual(
      cd_audio.cdAudioTrackURLs(2, ["order/mod", "order/id1"]).join(" "),
      "order/mod/music/track02.ogg " +
        "pak:order/mod/music/track02.mp3 order/mod/music/track02.mp3 " +
        "pak:order/id1/music/track02.ogg order/id1/music/track02.ogg " +
        "pak:order/id1/music/track02.mp3 order/id1/music/track02.mp3",
      "candidates",
    );
  } finally {
    cd_audio.cdAudioSetMusicExtensions(null);
  }
});

Deno.test("a pak track plays from a blob URL, falling through as loose files do", async () => {
  await mountPaks({
    "play/id1": { "music/track180.mp3": "id1 mp3" },
    "play/mod": { "music/track180.mp3": "mod mp3" },
  });

  await withPakMusic(["play/mod", "play/id1"], async (t) => {
    // past a CD's 99 tracks, as Arcane Dimensions' is
    cd_audio.cdAudioPlay(180, true);
    const el = element();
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
    cd_audio.cdAudioPlay(3, true);
    assertEqual(await t.loaded(), "none/id1/music/track03.ogg", "loose ogg");
    failElement();
    assertEqual(await t.loaded(), "none/id1/music/track03.mp3", "loose mp3");
    failElement();
    cd_audio.cdAudioPause();
    const plays = element().plays.length;
    cd_audio.cdAudioResume();
    assertEqual(element().plays.length, plays, "nothing to resume");
  });
});

Deno.test("a loose track the directory is known to have comes before its pak's, as Quakespasm-Spiked searches", async () => {
  pak.comSetUserFiles(
    new Map([["known/mod/music/track02.ogg", new Blob(["loose"])]]),
  );
  try {
    await mountPaks({ "known/mod": { "music/track02.ogg": "pak" } });
  } finally {
    pak.comSetUserFiles(new Map());
  }

  cd_audio.cdAudioSetMusicExtensions(["ogg"]);
  try {
    assertEqual(
      cd_audio.cdAudioTrackURLs(2, ["known/mod"]).join(" "),
      "known/mod/music/track02.ogg pak:known/mod/music/track02.ogg",
      "candidates",
    );
  } finally {
    cd_audio.cdAudioSetMusicExtensions(null);
  }
});

Deno.test("a directory the web server listed isn't asked for a track it doesn't name, unless it is stored", async () => {
  const dir = "http://test/static/listed";
  {
    using _fetch = stubGlobal("fetch", (url: string | URL) =>
      Promise.resolve(
        String(url) === dir + "/icaro-files.json" ?
          new Response('{"files":[["music/Track02.OGG",5]]}') :
          new Response(null, { status: 404 }),
      ));
    await mountPaks({ [dir]: { "music/track03.ogg": "pak" } });
  }

  const urls = (track: number) =>
    cd_audio.cdAudioTrackURLs(track, [dir]).join(" ");
  cd_audio.cdAudioSetMusicExtensions(["ogg", "mp3"]);
  try {
    assertEqual(urls(2), dir + "/music/track02.ogg", "the listed file alone");
    assertEqual(urls(3), "pak:" + dir + "/music/track03.ogg", "the pak's");
    assertEqual(urls(4), "", "nowhere");

    cd_audio.cdAudioSetStoredTracks(
      new Map([[dir + "/music/track04.mp3", new Blob(["mine"])]]),
    );
    assertEqual(urls(4).startsWith("blob:"), true, "the stored track");
  } finally {
    cd_audio.cdAudioSetStoredTracks(new Map());
    cd_audio.cdAudioSetMusicExtensions(null);
  }
});

Deno.test("of a directory's paks, the later one's track plays, as common.c searches", async () => {
  const paks = new Map(
    ["pak0", "pak1"].map((name) => [
      "two/id1/" + name + ".pak",
      new Blob([makePak({ "music/track02.ogg": name })]),
    ]),
  );
  pak.comSetUserPaks(paks);
  try {
    assertEqual(await pak.comAddGameDirectory("two/id1"), 2, "mounted");
  } finally {
    pak.comSetUserPaks(new Map());
  }

  await withPakMusic(["two/id1"], async (t) => {
    cd_audio.cdAudioPlay(2, true);
    assertEqual(await t.loaded(), "audio/ogg pak1", "pak1's entry");
  });
});

Deno.test("the music command plays a file from a pak", async () => {
  await mountPaks({ "cmd/id1": { "music/boss.mp3": "boss" } });
  const oldDirs = pak.comGetLooseFileBasePaths();
  pak.comSetLooseFileBasePaths(["cmd/id1/"]);

  try {
    await withPakMusic([], async (t) => {
      cd_audio.bgmPlay("Boss.mp3");
      assertEqual(await t.loaded(), "audio/mpeg boss", "pak entry");
    });
  } finally {
    pak.comSetLooseFileBasePaths(oldDirs);
  }
});

// The browser's path for a big pak such as Arcane Dimensions' pak0
Deno.test("a lazily opened pak reads a track when it plays and does not keep it", async () => {
  pak.comSetLazyPakSize(16);
  try {
    await mountPaks({ "lazy/ad": { "music/track180.ogg": "ad ogg" } });
  } finally {
    pak.comSetLazyPakSize(COM_LAZY_PAK_SIZE);
  }

  assertEqual(
    pak.comPakEntryIsDeferred("music/track180.ogg", 5000000),
    true,
    "not fetched with the pak",
  );
  assertEqual(
    pak.comPakEntryIsDeferred("sound/music/a.wav", 100),
    false,
    "only the music directory",
  );
  assertEqual(pak.comFindFile("music/track180.ogg"), null, "not fetched");

  await withPakMusic(["lazy/ad"], async (t) => {
    cd_audio.cdAudioPlay(180, true);
    assertEqual(await t.loaded(), "audio/ogg ad ogg", "read on demand");
    assertEqual(pak.comFindFile("music/track180.ogg"), null, "not kept");
  });
});

Deno.test("music stopped while its pak entry is read does not start", async () => {
  await mountPaks({ "stop/id1": { "music/track02.ogg": "two" } });

  await withPakMusic(["stop/id1"], async (t) => {
    cd_audio.cdAudioPlay(2, true);
    stopMusic();
    assertEqual(await t.loaded(), "", "no source");
    assertEqual(element().plays.length, 0, "no play()");
  });
});

// let promise callbacks run
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("CD tracks fall through missing files and retry autoplay on a user gesture", async () => {
  using _audio = stubGlobal("Audio", FakeAudio);

  try {
    // two candidates per directory
    cd_audio.cdAudioSetMusicExtensions(["ogg", "mp3"]);
    cd_audio.cdAudioInit();
    cd_audio.cdAudioSetTrackURLProvider((track) =>
      cd_audio.cdAudioTrackURLs(track, ["static/rogue", "static"])
    );

    // the rogue ogg is missing: the mp3 next to it plays
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    assertEqual(el.src, "static/rogue/music/track02.ogg", "first candidate");
    el.fail();
    assertEqual(el.src, "static/rogue/music/track02.mp3", "second candidate");
    assertEqual(el.plays.length, 2, "play per candidate");
    await settle();

    // a missing URL isn't fetched again
    stopMusic();
    cd_audio.cdAudioPlay(2, true);
    assertEqual(
      el.src,
      "static/rogue/music/track02.mp3",
      "known-missing ogg skipped",
    );

    // autoplay refused: the next gesture (sUnlockAudio) plays it, once
    el.next = "blocked";
    cd_audio.cdAudioPlay(3, true);
    await settle();
    el.next = "ok";
    const before = el.plays.length;
    snd_dma.sUnlockAudio();
    assertEqual(el.plays.length, before + 1, "retried on the gesture");
    await settle();
    snd_dma.sUnlockAudio();
    assertEqual(el.plays.length, before + 1, "no retry once playing");

    // a load error from an earlier track does nothing
    cd_audio.cdAudioPlay(4, true);
    const stale = el.onerror;
    cd_audio.cdAudioPlay(5, true);
    assertExists(stale);
    stale();
    assertEqual(
      el.src,
      "static/rogue/music/track05.ogg",
      "stale error ignored",
    );

    // every candidate missing: the track stops counting as playing
    el.next = "missing";
    for (let i = 0; i < 4; i++) {
      el.fail();
    }
    await settle();
    const pauses = el.pauses;
    cd_audio.cdAudioPause();
    assertEqual(
      el.pauses,
      pauses,
      "not playing after the last candidate failed",
    );

    // paused while the candidates fail: Resume has nothing to restart, and
    // the same track can be asked for again
    el.next = "ok";
    cd_audio.cdAudioPlay(8, true);
    cd_audio.cdAudioPause();
    const plays = el.plays.length;
    for (let i = 0; i < 4; i++) {
      el.fail();
    }
    assertEqual(el.plays.length, plays, "no play() while paused");
    cd_audio.cdAudioResume();
    assertEqual(
      el.plays.length,
      plays,
      "Resume after every candidate failed does nothing",
    );
    cd_audio.cdAudioPause();
    assertEqual(el.pauses, pauses + 1, "still not playing");

    // Stop drops a pending gesture retry
    el.next = "blocked";
    cd_audio.cdAudioPlay(9, true);
    await settle();
    stopMusic();
    el.next = "ok";
    const stopped = el.plays.length;
    snd_dma.sUnlockAudio();
    assertEqual(el.plays.length, stopped, "no retry after Stop");

    // a network error isn't remembered as a missing file
    cd_audio.cdAudioPlay(10, true);
    el.error = { code: 2 };
    el.fail();
    el.error = null;
    stopMusic();
    cd_audio.cdAudioPlay(10, true);
    assertEqual(
      el.src,
      "static/rogue/music/track10.ogg",
      "retried after a network error",
    );
  } finally {
    cd_audio.cdAudioSetMusicExtensions(null);
    cd_audio.cdAudioShutdown();
  }
});
