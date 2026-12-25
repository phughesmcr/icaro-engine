// Tests for external music formats: QuakeSpasm bgmusic.c's extension search
// order, the music command and its music_* companions, snd_umx.c's container
// parsing, and the tracker player (with a stand-in for libopenmpt).

import { assertEqual, assertExists } from "../../../support/assert.ts";
import {
  type FakeLibopenmpt,
  fakeLibopenmpt,
} from "../../../support/fake_libopenmpt.ts";
import { openAudioContext } from "../../../support/open_audio_context.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import { webAudioOutput } from "../../../../src/platform/browser/audio/web_audio_device.ts";
const cmd = await import("../../../../src/console/cmd.ts");
const { audioPort } = await import(
  "../../../../src/platform/ports/audio_port.ts"
);
const cd_audio = await import(
  "../../../../src/platform/browser/audio/cd_audio.ts"
);
const bgm_tracker = await import(
  "../../../../src/platform/browser/audio/bgm_tracker.ts"
);
const { MUSIC_HANDLERS } = await import(
  "../../../../src/platform/browser/audio/music_formats.ts"
);
const snd_dma = await import("../../../../src/audio/output.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../../../src/wire/server.ts"
);
wireServerPorts({ ...noClientPorts, audio: snd_dma.audioOutputPorts });
import { soundState } from "../../../../src/audio/output.ts";
const pak = await import("../../../../src/fs/game_files.ts");
const { umxFindMusic, umxGetFCI } = await import(
  "../../../../src/audio/umx.ts"
);
const { fci, makeMOD, makeUMX, makeWAV } = await import(
  "../../../support/music_fixtures.ts"
);

cmd.cbufInit();
cmd.cmdInit();

const ALL = [
  "ogg",
  "opus",
  "mp3",
  "flac",
  "wav",
  "it",
  "s3m",
  "xm",
  "mod",
  "umx",
];

Deno.test("the music handlers keep bgmusic.c's order", () => {
  assertEqual(
    MUSIC_HANDLERS.map((h) => h.ext).join(" "),
    ALL.join(" "),
    "wanted_handlers order",
  );
  assertEqual(
    cd_audio.cdAudioDetectMusicExtensions(() => "maybe", true).join(" "),
    ALL.join(" "),
    "everything available",
  );
});

Deno.test("a format the browser can't play is skipped for the next one", () => {
  // Safari without Ogg: no ogg or opus
  const safari = (mime: string) => mime.startsWith("audio/ogg") ? "" : "maybe";
  assertEqual(
    cd_audio.cdAudioDetectMusicExtensions(safari, true).join(" "),
    "mp3 flac wav it s3m xm mod umx",
    "no Ogg",
  );
  const noOpus = (mime: string) => mime.includes("opus") ? "" : "probably";
  assertEqual(
    cd_audio.cdAudioDetectMusicExtensions(noOpus, false).join(" "),
    "ogg mp3 flac wav",
    "no Opus, no Web Audio for trackers",
  );
  assertEqual(
    cd_audio.cdAudioDetectMusicExtensions(null, false).join(" "),
    "ogg opus mp3 flac wav",
    "no canPlayType: every streamed format is tried",
  );
});

Deno.test("music <name> URLs: with an extension, without one, and unhandled", () => {
  try {
    cd_audio.cdAudioSetMusicExtensions(["ogg", "mp3", "it"]);
    const dirs = ["static/mod", "static"];
    assertEqual(
      cd_audio.cdAudioMusicURLs("boss.IT", dirs)?.join(" "),
      "static/mod/music/boss.IT static/music/boss.IT",
      "an extension is matched in any case",
    );
    // BGM_Play_noext: each extension, each in every directory
    assertEqual(
      cd_audio.cdAudioMusicURLs("boss", dirs)?.join(" "),
      "static/mod/music/boss.ogg static/music/boss.ogg " +
        "static/mod/music/boss.mp3 static/music/boss.mp3 " +
        "static/mod/music/boss.it static/music/boss.it",
      "no extension",
    );
    assertEqual(
      cd_audio.cdAudioMusicURLs("boss.flac", dirs),
      null,
      "an unavailable handler is unhandled",
    );
    assertEqual(
      cd_audio.cdAudioMusicURLs("boss.mid", dirs),
      null,
      "an unknown extension is unhandled",
    );
  } finally {
    cd_audio.cdAudioSetMusicExtensions(null);
  }
});

Deno.test("COM_FileGetExtension: the last component's extension only", () => {
  assertEqual(cd_audio.cdAudioFileExtension("a/b.OGG"), "ogg", "ext");
  assertEqual(cd_audio.cdAudioFileExtension("a.d/b"), "", "dotted dir");
  assertEqual(cd_audio.cdAudioFileExtension("track02"), "", "none");
  assertEqual(cd_audio.cdAudioFileExtension("x.tar.umx"), "umx", "last dot");
});

Deno.test("FCompactIndex decodes signs and multi-byte values", () => {
  for (const v of [0, 1, 63, 64, -2, 8191, 8192, -100000, 123456789]) {
    const bytes = new Uint8Array(fci(v));
    const cursor = { pos: 0 };
    assertEqual(umxGetFCI(bytes, cursor), v, "value " + v);
    assertEqual(cursor.pos, bytes.length, "length for " + v);
  }
});

Deno.test("UMX: the module inside an Unreal and a UT package is found", () => {
  const mod = makeMOD();
  for (const version of [61, 68]) {
    const umx = makeUMX(mod, "Mod", version);
    const music = umxFindMusic(umx.bytes);
    if (music === null) throw new Error("no music in v" + version);
    assertEqual(music.type, "mod", "type v" + version);
    assertEqual(music.offset, umx.offset, "offset v" + version);
    assertEqual(music.size, mod.length, "size v" + version);
    const inner = umx.bytes.subarray(music.offset, music.offset + music.size);
    assertEqual(inner[1080], 0x4d, "M.K. at 1080 v" + version);
  }
});

Deno.test("UMX: an s3m that is really an it, and WAV payloads", () => {
  // SpaceMarines.umx and Starseek.umx report s3m but hold an it
  const it = new Uint8Array(200);
  it.set([0x49, 0x4d, 0x50, 0x4d]); // "IMPM"
  const s3m = umxFindMusic(makeUMX(it, "S3M").bytes);
  assertEqual(s3m?.type, "it", "s3m retried as it");

  const wav = umxFindMusic(makeUMX(makeWAV(), "WAV", 68).bytes);
  assertEqual(wav?.type, "wav", "wav");
});

Deno.test("UMX: what isn't a umx with music is refused", () => {
  const mod = makeMOD();
  assertEqual(umxFindMusic(mod), null, "a bare module");
  assertEqual(umxFindMusic(new Uint8Array(10)), null, "too short");

  const wrongClass = makeUMX(mod, "Texture").bytes;
  assertEqual(umxFindMusic(wrongClass), null, "not a music class");

  const lying = makeUMX(makeWAV(), "XM").bytes;
  assertEqual(umxFindMusic(lying), null, "class doesn't match data");

  const umx = makeUMX(mod, "MOD").bytes;
  assertEqual(
    umxFindMusic(umx.subarray(0, umx.length - 20)),
    null,
    "export table cut off",
  );
  const badSize = makeUMX(mod, "MOD", 61, mod.length + 100).bytes;
  assertEqual(umxFindMusic(badSize), null, "size past the end");
  const fits = makeUMX(mod, "MOD", 61, mod.length - 100).bytes;
  assertEqual(umxFindMusic(fits)?.size, mod.length - 100, "size taken as is");
});

class FakeSource {
  output: unknown = null;
  onended: (() => void) | null = null;
  stopped = false;
  /** when start() was asked to start it; Infinity until then */
  when = Infinity;
  duration = 0;

  connect(node: unknown) {
    this.output = node;
  }
  disconnect() {}
  start(when: number, _offset: number, duration: number) {
    this.when = when;
    this.duration = duration;
  }
  stop() {
    this.stopped = true;
  }
}

class FakeGain {
  readonly gain = { value: 1 };
  connect() {}
  disconnect() {}
}

class FakeContext {
  state: AudioContextState = "running";
  readonly sampleRate = 48000;
  currentTime = 0;
  readonly destination = {};
  readonly sources: FakeSource[] = [];
  readonly gains: FakeGain[] = [];
  /** none unless a test adds it */
  audioWorklet?: { addModule(): Promise<void> };

  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createMediaElementSource() {
    return { connect() {}, disconnect() {} };
  }
  createBuffer(channels: number, length: number) {
    return { channels, length, copyToChannel() {} };
  }
  createBufferSource() {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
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

/** Ends every source the audio clock has passed, as the browser would */
function advance(ctx: FakeContext, seconds: number): void {
  ctx.currentTime += seconds;
  for (const s of ctx.sources) {
    if (
      !s.stopped && s.onended !== null && s.when + s.duration <= ctx.currentTime
    ) {
      const f = s.onended;
      s.onended = null;
      f();
    }
  }
}

Deno.test("tracker player: renders ahead, ends once after the last chunk", () => {
  const ctx = new FakeContext();
  const audio = openAudioContext(ctx);
  const lib = fakeLibopenmpt(48000); // a one-second song
  let ended = 0;
  const player = bgm_tracker.BGMTrackerPlayer.create(
    lib,
    audio,
    audio.destination,
    new Uint8Array([1, 2, 3]),
    false,
    () => ended++,
  );
  if (player === null) throw new Error("no player");
  assertEqual(lib.repeat, 0, "no repeat");
  assertEqual(ctx.sources.length, 0, "starts paused");

  player.resume();
  assertEqual(ctx.sources.length > 0, true, "chunks scheduled");
  const first = ctx.sources[0];
  assertEqual(first.when, 0.05, "first chunk just after now");
  assertEqual(
    ctx.sources[1].when,
    first.when + first.duration,
    "chunks back to back",
  );

  for (let i = 0; i < 20; i++) {
    player.pump();
    advance(ctx, 0.25);
  }
  assertEqual(lib.played, 48000, "whole song rendered");
  assertEqual(ended, 1, "ended once");
  player.destroy();
  assertEqual(lib.destroyed, 1, "module destroyed");
});

Deno.test("tracker player: pause winds back to what was heard", () => {
  const ctx = new FakeContext();
  const audio = openAudioContext(ctx);
  const lib = fakeLibopenmpt(48000 * 60);
  const player = bgm_tracker.BGMTrackerPlayer.create(
    lib,
    audio,
    audio.destination,
    new Uint8Array([1]),
    true,
    null,
  );
  assertExists(player);
  assertEqual(lib.repeat, -1, "repeats forever");
  player.resume();
  for (let i = 0; i < 4; i++) player.pump();
  advance(ctx, 1.0);
  const rendered = lib.played / 48000;
  assertEqual(rendered > 1.5, true, "rendered ahead of the clock");

  player.pause();
  assertEqual(
    ctx.sources.every((s) => s.stopped || s.onended === null),
    true,
    "sources stopped",
  );
  const pos = lib.seeks[lib.seeks.length - 1];
  assertEqual(Math.abs(pos - 0.95) < 1e-6, true, "position heard: " + pos);

  const before = ctx.sources.length;
  player.resume();
  assertEqual(ctx.sources.length > before, true, "carries on");

  player.setLoop(false);
  assertEqual(lib.repeat, 0, "music_loop off");
  player.jump(3);
  assertEqual(lib.jumps[0].join(","), "3,0", "music_jump");
  player.destroy();
});

Deno.test("an unreadable module gives no player", () => {
  const ctx = new FakeContext();
  const audio = openAudioContext(ctx);
  const lib = fakeLibopenmpt(100);
  const player = bgm_tracker.BGMTrackerPlayer.create(
    lib,
    audio,
    audio.destination,
    new Uint8Array([0]),
    false,
    null,
  );
  assertEqual(player, null, "refused");
});

// A stand-in for HTMLAudioElement; play() always succeeds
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

  constructor() {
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

/** The element the music plays in */
function element(): FakeAudio {
  assertExists(FakeAudio.last, "an element was made");
  return FakeAudio.last;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What withMusic gives its test */
interface MusicFakes {
  readonly ctx: FakeContext;
  readonly lib: FakeLibopenmpt;
  /** how often libopenmpt was loaded */
  readonly loads: { count: number };
  /** the URLs fetched, in order */
  readonly fetched: string[];
}

/**
 * Runs fn with stand-ins for the element, Web Audio, fetch (files maps a
 * URL to its bytes; anything else is a 404) and libopenmpt.
 */
async function withMusic(
  files: Record<string, Uint8Array<ArrayBuffer>>,
  fn: (t: MusicFakes) => void | Promise<void>,
): Promise<void> {
  const saved = {
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  const ctx = new FakeContext();
  const lib = fakeLibopenmpt(48000 * 30);
  const loads = { count: 0 };
  const fetched: string[] = [];
  using _audio = stubGlobal("Audio", FakeAudio);
  FakeAudio.last = null;
  using _window = stubGlobal("window", {
    AudioContext: function () {
      return ctx;
    },
  });
  using _fetch = stubGlobal("fetch", (url: string) => {
    fetched.push(url);
    const bytes: Uint8Array<ArrayBuffer> | undefined = files[url];
    return Promise.resolve(
      bytes !== undefined ?
        new Response(bytes) :
        new Response("", { status: 404 }),
    );
  });
  let blobs = 0;
  URL.createObjectURL = () => "blob:music/" + (++blobs);
  URL.revokeObjectURL = () => {};
  bgm_tracker.bgmSetTrackerLoader(() => {
    loads.count++;
    return Promise.resolve(lib);
  });
  const oldDirs = pak.comGetLooseFileBasePaths();

  try {
    cd_audio.cdAudioSetMusicExtensions(ALL);
    snd_dma.sSetOutput(webAudioOutput);
    snd_dma.sInit();
    cd_audio.cdAudioInit();
    pak.comSetLooseFileBasePaths(["g/mod/", "g/id1/"]);
    cd_audio.cdAudioSetTrackURLProvider((track) =>
      cd_audio.cdAudioTrackURLs(track, ["g/mod", "g/id1"])
    );
    await fn({ ctx, lib, loads, fetched });
  } finally {
    cd_audio.cdAudioShutdown();
    snd_dma.sShutdown();
    soundState.sndBlocked = 0;
    cd_audio.cdAudioSetTrackURLProvider(null);
    cd_audio.cdAudioSetMusicExtensions(null);
    bgm_tracker.bgmSetTrackerLoader(null);
    pak.comSetLooseFileBasePaths(oldDirs);
    URL.createObjectURL = saved.createObjectURL;
    URL.revokeObjectURL = saved.revokeObjectURL;
  }
}

/** Fails the element's current candidate as a missing file */
function failElement(el: FakeAudio): void {
  el.error = { code: 4 };
  assertExists(el.onerror, "listens for errors");
  el.onerror();
}

Deno.test("a CD track falls through streamed formats to a tracker module", async () => {
  await withMusic({ "g/mod/music/track02.xm": makeMOD() }, async (t) => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    for (const ext of ["ogg", "opus", "mp3", "flac", "wav"]) {
      assertEqual(el.src, "g/mod/music/track02." + ext, ext + " tried");
      failElement(el);
    }
    assertEqual(t.loads.count, 0, "libopenmpt not loaded for a 404");
    await settle();
    await settle();
    assertEqual(
      t.fetched.join(" "),
      "g/mod/music/track02.it g/mod/music/track02.s3m g/mod/music/track02.xm",
      "tracker candidates fetched in order",
    );
    assertEqual(t.loads.count, 1, "libopenmpt loaded once found");
    assertEqual(t.lib.repeat, -1, "loops");
    assertEqual(t.ctx.sources.length > 0, true, "playing through Web Audio");
    const gain = t.ctx.gains[t.ctx.gains.length - 1];
    assertEqual(t.ctx.sources[0].output, gain, "through the music gain");

    // pause and resume reach the tracker; a resume doesn't replay the element
    const plays = el.plays.length;
    cd_audio.cdAudioPause();
    assertEqual(t.lib.seeks.length, 1, "paused");
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "element left alone");

    // music_loop reaches the playing module
    cmd.cmdExecuteString("music_loop 0", 0);
    assertEqual(t.lib.repeat, 0, "music_loop 0");
    cmd.cmdExecuteString("music_loop 1", 0);

    // a new track destroys the module
    cd_audio.cdAudioPlay(3, true);
    assertEqual(t.lib.destroyed, 1, "destroyed on the next track");
  });
});

Deno.test("a new track replaces a tracker module that is paused or has ended", async () => {
  for (const state of ["paused", "ended"]) {
    const files = { "g/mod/music/boss.xm": makeMOD() };
    await withMusic(files, async (t) => {
      cmd.cmdExecuteString("music boss.xm", 0);
      await settle();
      await settle();
      assertEqual(t.lib.modules, 1, state + ": the module plays");

      if (state === "ended") {
        cmd.cmdExecuteString("music_loop 0", 0);
        for (let i = 0; i < 200; i++) {
          cd_audio.cdAudioUpdate();
          advance(t.ctx, 0.25);
        }
        cmd.cmdExecuteString("music_loop 1", 0);
      } else {
        cd_audio.cdAudioPause();
      }

      cd_audio.cdAudioPlay(3, true);
      const el = element();
      assertEqual(el.src, "g/mod/music/track03.ogg", state + ": new track");
      assertEqual(t.lib.destroyed, 1, state + ": the module is destroyed");

      cd_audio.cdAudioPause();
      const plays = el.plays.length;
      const chunks = t.ctx.sources.length;
      cd_audio.cdAudioResume();
      assertEqual(el.plays.length, plays + 1, state + ": new track resumes");
      assertEqual(
        t.ctx.sources.length,
        chunks,
        state + ": the old one doesn't",
      );
    });
  }
});

Deno.test("music_pause, music_resume and music_loop act on the element", async () => {
  await withMusic({}, () => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    assertEqual(el.loop, true, "a CD track loops");
    const plays = el.plays.length;
    const pauses = el.pauses;

    cmd.cmdExecuteString("music_resume", 0);
    assertEqual(el.plays.length, plays, "nothing to resume while playing");
    cmd.cmdExecuteString("music_pause", 0);
    cmd.cmdExecuteString("music_pause", 0);
    assertEqual(el.pauses, pauses + 1, "paused once");

    cmd.cmdExecuteString("music_loop off", 0);
    assertEqual(el.loop, false, "music_loop reaches a paused track");
    cmd.cmdExecuteString("music_loop TOGGLE", 0);
    assertEqual(el.loop, true, "toggled, whatever the case");

    cmd.cmdExecuteString("music_resume", 0);
    assertEqual(el.plays.length, plays + 1, "resumed");
    cmd.cmdExecuteString("music_jump 3", 0);
    assertEqual(el.plays.length, plays + 1, "only a module jumps");
  });
});

Deno.test("music_pause, music_resume and music_jump act on a module", async () => {
  await withMusic({ "g/mod/music/boss.xm": makeMOD() }, async (t) => {
    cmd.cmdExecuteString("music boss.xm", 0);
    await settle();
    await settle();
    const el = element();
    cmd.cmdExecuteString("music_pause", 0);
    assertEqual(t.lib.seeks.length, 1, "paused");
    const chunks = t.ctx.sources.length;
    cmd.cmdExecuteString("music_resume", 0);
    assertEqual(t.ctx.sources.length > chunks, true, "resumed");
    cmd.cmdExecuteString("music_jump 3", 0);
    assertEqual(t.lib.jumps.join(" "), "3,0", "jumped");
    assertEqual(el.plays.length, 0, "the element stays silent");
  });
});

Deno.test("a module paused while it loads waits for Resume", async () => {
  await withMusic({ "g/mod/music/boss.xm": makeMOD() }, async (t) => {
    cmd.cmdExecuteString("music boss.xm", 0);
    cd_audio.cdAudioPause();
    await settle();
    await settle();
    assertEqual(t.lib.modules, 1, "loaded");
    assertEqual(t.ctx.sources.length, 0, "but silent");
    cd_audio.cdAudioResume();
    assertEqual(t.ctx.sources.length > 0, true, "Resume starts it");
  });
});

Deno.test("music_stop while a module loads keeps it from starting", async () => {
  await withMusic({ "g/mod/music/boss.xm": makeMOD() }, async (t) => {
    cmd.cmdExecuteString("music boss.xm", 0);
    cmd.cmdExecuteString("music_stop", 0);
    await settle();
    await settle();
    cd_audio.cdAudioResume();
    assertEqual(t.ctx.sources.length, 0, "silent");
  });
});

Deno.test("a module that ended without looping does not come back on unpause", async () => {
  await withMusic({ "g/mod/music/boss.xm": makeMOD() }, async (t) => {
    cmd.cmdExecuteString("music_loop 0", 0);
    try {
      cmd.cmdExecuteString("music boss.xm", 0);
      await settle();
      await settle();
      cd_audio.cdAudioPause();
      cd_audio.cdAudioResume();
      for (let i = 0; i < 200; i++) {
        cd_audio.cdAudioUpdate();
        advance(t.ctx, 0.25);
      }
      cd_audio.cdAudioPause();
      cd_audio.cdAudioResume();
      // music_loop acts on music that is playing or paused
      cmd.cmdExecuteString("music_loop 1", 0);
      assertEqual(t.lib.repeat, 0, "no music left to loop");
    } finally {
      cmd.cmdExecuteString("music_loop 1", 0);
    }
  });
});

Deno.test("a tracker worklet that fails while playing stops the music and says so", async () => {
  const sent: string[] = [];
  class LoadedNode {
    static last: LoadedNode | null = null;
    onprocessorerror: (() => void) | null = null;
    readonly port: {
      onmessage: ((e: { data: unknown }) => void) | null;
      postMessage(msg: { type: string }): void;
    } = {
      onmessage: null,
      postMessage: (msg) => {
        sent.push(msg.type);
        if (msg.type === "load") {
          assertExists(this.port.onmessage, "listens for the reply");
          this.port.onmessage({ data: { type: "loaded", ok: true } });
        }
      },
    };

    constructor() {
      LoadedNode.last = this;
    }
    connect() {}
    disconnect() {}
  }
  using _node = stubGlobal("AudioWorkletNode", LoadedNode);
  const printed: string[] = [];
  const oldPrintf = audioPort.conPrintf;
  audioPort.conPrintf = (fmt) => printed.push(fmt);
  try {
    await withMusic({ "g/mod/music/boss.xm": makeMOD() }, async (t) => {
      t.ctx.audioWorklet = { addModule: () => Promise.resolve() };
      cmd.cmdExecuteString("music boss.xm", 0);
      await settle();
      await settle();
      assertEqual(sent.join(" "), "load loop resume", "playing");

      printed.length = 0;
      const node = LoadedNode.last;
      assertExists(node?.onprocessorerror, "listens for a failure");
      node.onprocessorerror();
      assertEqual(
        printed.join(""),
        "Stream read error, stopping.\n",
        "says so",
      );
      cd_audio.cdAudioPause();
      cd_audio.cdAudioResume();
      assertEqual(
        sent.join(" "),
        "load loop resume destroy",
        "stopped for good",
      );
    });
  } finally {
    audioPort.conPrintf = oldPrintf;
  }
});

Deno.test("music <name> plays a umx's module; music_stop stops it", async () => {
  const umx = makeUMX(makeMOD(), "MOD", 68).bytes;
  await withMusic({ "g/id1/music/tune.umx": umx }, async (t) => {
    cmd.cmdExecuteString("music tune.umx", 0);
    await settle();
    await settle();
    assertEqual(
      t.fetched.join(" "),
      "g/mod/music/tune.umx g/id1/music/tune.umx",
      "game directory first",
    );
    assertEqual(t.lib.modules, 1, "the module inside opened");
    cmd.cmdExecuteString("music_stop", 0);
    assertEqual(t.lib.destroyed, 1, "stopped");
  });
});

Deno.test("a WAV inside a umx plays in the element", async () => {
  const umx = makeUMX(makeWAV(), "WAV").bytes;
  await withMusic({ "g/mod/music/track04.umx": umx }, async (t) => {
    cd_audio.cdAudioSetMusicExtensions(["umx"]);
    cd_audio.cdAudioPlay(4, true);
    await settle();
    await settle();
    const el = element();
    assertEqual(el.src, "blob:music/1", "the WAV as a blob");
    assertEqual(el.plays.length, 1, "played");
    assertEqual(t.loads.count, 0, "no libopenmpt for a WAV");
  });
});

Deno.test("bgm_extmusic 0 plays no CD track; music_stop stops a paused one", async () => {
  await withMusic({}, () => {
    cd_audio.bgm_extmusic.value = 0;
    try {
      cd_audio.cdAudioPlay(2, true);
      assertEqual(
        FakeAudio.last === null || FakeAudio.last.src === "",
        true,
        "nothing loaded",
      );
    } finally {
      cd_audio.bgm_extmusic.value = 1;
    }

    cd_audio.cdAudioPlay(5, true);
    const el = element();
    cd_audio.cdAudioPause();
    cmd.cmdExecuteString("music_stop", 0);
    const plays = el.plays.length;
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "nothing to resume after music_stop");
  });
});

Deno.test("music with an unhandled extension stops the music and says so", async () => {
  await withMusic({}, () => {
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    const printed: string[] = [];
    const oldPrintf = audioPort.conPrintf;
    audioPort.conPrintf = (fmt, ...args) => {
      printed.push(args.length === 0 ? fmt : `${fmt} ${args.join(" ")}`);
    };
    try {
      cmd.cmdExecuteString("music boss.mid", 0);
    } finally {
      audioPort.conPrintf = oldPrintf;
    }
    assertEqual(
      printed.join(""),
      "Unhandled extension for %s\n boss.mid",
      "says so",
    );
    // a pause and resume would start the track again if it were still on
    const plays = el.plays.length;
    cd_audio.cdAudioPause();
    cd_audio.cdAudioResume();
    assertEqual(el.plays.length, plays, "stopped first, as BGM_Play");
  });
});

Deno.test("a tracker library that won't load moves on to the next candidate", async () => {
  await withMusic({ "g/mod/music/track02.mod": makeMOD() }, async (t) => {
    // as under a CSP without 'wasm-unsafe-eval', or offline
    let loads = 0;
    bgm_tracker.bgmSetTrackerLoader(() => {
      loads++;
      return Promise.reject(new Error("blocked"));
    });
    cd_audio.cdAudioPlay(2, true);
    const el = element();
    for (const ext of ["ogg", "opus", "mp3", "flac", "wav"]) {
      assertEqual(el.src, "g/mod/music/track02." + ext, ext + " tried");
      failElement(el);
    }
    for (let i = 0; i < 8; i++) await settle();
    assertEqual(loads, 1, "load tried once");
    assertEqual(
      t.fetched.slice(-2).join(" "),
      "g/mod/music/track02.mod g/mod/music/track02.umx",
      "the next candidate after the module",
    );
    assertEqual(el.src, "g/id1/music/track02.ogg", "then the next directory");
    assertEqual(t.ctx.sources.length, 0, "nothing scheduled");

    // a later streamed track still plays
    cd_audio.cdAudioPlay(3, true);
    assertEqual(
      element().plays.at(-1),
      "g/mod/music/track03.ogg",
      "streamed track plays",
    );
  });
});

// the client build's CSP connect-src doesn't allow fetch() of a blob: URL
Deno.test("a stored tracker track is read from its file, not fetched", async () => {
  await withMusic({}, async (t) => {
    cd_audio.cdAudioSetStoredTracks(
      new Map([["g/mod/music/track02.mod", new Blob([makeMOD()])]]),
    );
    try {
      cd_audio.cdAudioSetMusicExtensions(["mod"]);
      cd_audio.cdAudioPlay(2, true);
      await settle();
      await settle();
      assertEqual(t.fetched.length, 0, "nothing fetched");
      assertEqual(t.lib.modules, 1, "the stored module opened");
    } finally {
      cd_audio.cdAudioSetStoredTracks(new Map());
    }
  });
});
