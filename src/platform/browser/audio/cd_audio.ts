/// <reference lib="dom" />
/**
 * Background music: music/trackNN.<ext> for the track numbers maps and servers
 * send, from a game directory's paks or its loose files, and the music command
 * and its music_* companions. The browser decodes ogg, opus, mp3, flac and wav
 * in a media element; tracker modules (it, s3m, xm, mod, and umx containers)
 * go through libopenmpt (bgm_tracker.ts, umx.ts). There is no CD drive, so
 * track numbers keep cd_win.c's rules for play, pause and resume but
 * nothing of the drive itself.
 *
 * Origin: WinQuake/cd_win.c; QuakeSpasm Quake/bgmusic.c; Ironwail Quake/bgmusic.c
 * @module
 */

import {
  type AudioDriver,
  audioPort,
  type PakFileRead,
} from "../../ports/audio_port.ts";
import type { CvarDesc } from "../../cvar_desc.ts";
import { bgmCreateTrackerPlayer, type MusicPlayer } from "./bgm_tracker.ts";
import { webAudioNodes } from "./web_audio_device.ts";

// The port is filled in as the core modules load, so each call reads it
const conPrintf = (fmt: string, ...args: unknown[]) =>
  audioPort.conPrintf(fmt, ...args);
const conDPrintf = (fmt: string, ...args: unknown[]) =>
  audioPort.conDPrintf(fmt, ...args);
const cmdArgc = () => audioPort.cmdArgc();
const cmdArgv = (i: number) => audioPort.cmdArgv(i);

/** bgmusic.c: whether CD tracks play from music files */
export const bgm_extmusic: CvarDesc = {
  name: "bgm_extmusic",
  string: "1",
  value: 1,
  archive: true,
};

/**
 * The media element and how it reaches the speakers. Made for the first track
 * and kept until shutdown: createMediaElementSource takes an element once.
 */
interface MusicOutput {
  readonly element: HTMLAudioElement;
  /** The element as the current player, while it holds the music */
  readonly elementPlayer: MusicPlayer;
  /** bgmvolume for trackers and a routed element; null without Web Audio */
  gain: GainNode | null;
  /** null while the element isn't routed through gain, and plays by itself */
  source: MediaElementAudioSourceNode | null;
}

let initialized = false;
let output: MusicOutput | null = null;
/**
 * What holds the current music, playing or paused: the element or a tracker
 * module. null with no music, and while a candidate's bytes are being read.
 */
let player: MusicPlayer | null = null;

let playing = false;
let wasPlaying = false;
let playLooping = false;
let playTrack = 0;
/** The music command's file name while it plays; "" for a CD track */
let playName = "";
/** bgmusic.c bgmloop, set by music_loop: music loops only while it is set */
let bgmloop = true;
/** bgmusic.c BGM_Update old_volume: the bgmvolume last applied */
let oldVolume = -1;

// blob: URL of a track read out of a pak, or of a WAV or MP2 taken out of a
// umx, revoked when the next attempt starts
let musicBlobURL: string | null = null;
// The candidates that are pak entries, by their "pak:" name
const pakFiles = new Map<string, PakFileRead>();

// The unrouted element was paused because sound was blocked (tab hidden)
let hiddenPaused = false;
// Sound is blocked (tab hidden)
let soundBlocked = false;

/** Maps a CD track to the candidate URLs of its music file, tried in order */
type TrackURLProvider = (track: number) => readonly string[];

/** Safari before 14.1 has only the prefixed constructor */
interface WebkitAudioWindow {
  webkitAudioContext?: typeof AudioContext;
}

let getTrackURLs: TrackURLProvider | null = null;

// Bumped by each new attempt and each stop, so a load error or gesture retry
// left over from an earlier track does nothing.
let playAttempt = 0;
// play() was refused by the browser's autoplay policy: retry it on the next
// user gesture (sUnlockAudio)
let gestureRetry = false;
// URLs that failed to load (missing file or a codec the browser can't play),
// so a track isn't fetched again on every level change. Network errors aren't
// recorded, so a track that exists is retried next time.
const missingURLs = new Set<string>();

const MUSIC_DIRNAME = "music";
/** MediaError.MEDIA_ERR_NETWORK */
const MEDIA_ERR_NETWORK = 2;

/** One of bgmusic.c's wanted_handlers */
interface MusicHandler {
  ext: string;
  /** what canPlayType is asked, or null for a tracker format */
  mime: string | null;
}

/**
 * QuakeSpasm/Ironwail bgmusic.c wanted_handlers, in their order. mime is what
 * canPlayType is asked; null marks a tracker format, played by libopenmpt
 * through Web Audio.
 */
export const MUSIC_HANDLERS: readonly MusicHandler[] = [
  { ext: "ogg", mime: 'audio/ogg; codecs="vorbis"' },
  { ext: "opus", mime: 'audio/ogg; codecs="opus"' },
  { ext: "mp3", mime: "audio/mpeg" },
  { ext: "flac", mime: "audio/flac" },
  { ext: "wav", mime: "audio/wav" },
  { ext: "it", mime: null },
  { ext: "s3m", mime: null },
  { ext: "xm", mime: null },
  { ext: "mod", mime: null },
  { ext: "umx", mime: null },
];

const TRACKER_EXTENSIONS: ReadonlySet<string> = new Set(
  MUSIC_HANDLERS.filter((h) => h.mime === null).map((h) => h.ext),
);

/**
 * The handlers this browser can play, as BGM_Init keeps the available
 * ones: a format canPlayType answers "" for is left out (Safari and Ogg
 * Opus, for one), so the next extension is looked for instead. With no
 * canPlayType to ask, every streamed format is tried. Tracker formats need
 * Web Audio.
 */
export function cdAudioDetectMusicExtensions(
  canPlayType: ((mime: string) => string) | null,
  hasWebAudio: boolean,
): string[] {
  const exts: string[] = [];
  for (const handler of MUSIC_HANDLERS) {
    const available = handler.mime === null ?
      hasWebAudio :
      canPlayType === null || canPlayType(handler.mime) !== "";
    if (available) {
      exts.push(handler.ext);
    }
  }
  return exts;
}

// The available extensions, worked out on first use (no DOM at import)
let musicExtensions: string[] | null = null;

/**
 * Sets the extensions searched, in order (tests), or null to ask the
 * browser again.
 */
export function cdAudioSetMusicExtensions(exts: string[] | null): void {
  musicExtensions = exts;
}

/** The music extensions this browser plays, in bgmusic.c order */
function cdAudioMusicExtensions(): string[] {
  if (musicExtensions !== null) {
    return musicExtensions;
  }

  let canPlayType: ((mime: string) => string) | null = null;
  if (typeof globalThis.Audio === "function") {
    try {
      const probe = new Audio();
      if (typeof probe.canPlayType === "function") {
        canPlayType = (mime) => probe.canPlayType(mime);
      }
    } catch { /* no element: try every format */ }
  }

  const win: (typeof globalThis & WebkitAudioWindow) | undefined =
    globalThis.window;
  const hasWebAudio = typeof WebAssembly === "object" &&
    win !== undefined && win !== null &&
    (typeof win.AudioContext === "function" ||
      typeof win.webkitAudioContext === "function");

  musicExtensions = cdAudioDetectMusicExtensions(canPlayType, hasWebAudio);
  return musicExtensions;
}

/**
 * COM_FileGetExtension, lower-cased: the text after the last dot of the
 * last path component, or "".
 */
export function cdAudioFileExtension(path: string): string {
  const dot = path.lastIndexOf(".");
  if (
    dot < 0 || dot < path.lastIndexOf("/") || dot < path.lastIndexOf("\\")
  ) {
    return ""; // no extension, or a parent directory has a dot
  }
  return path.slice(dot + 1).toLowerCase();
}

/**
 * Sets what maps a track number to its candidate URLs (cdAudioTrackURLs):
 * cdAudioPlay tries each in turn until one loads.
 */
export function cdAudioSetTrackURLProvider(
  fn: TrackURLProvider | null,
): void {
  getTrackURLs = fn;
}

// Tracks kept in the browser's storage (src/platform/browser/userdata.ts
// udMountPaks): the
// lower-case URL cdAudioTrackURLs would give, to a blob: URL of the file
let storedTracks = new Map<string, string>();
// Each stored track's blob: URL to its file, and to the file's extension,
// which the blob: URL doesn't carry
let storedFiles = new Map<string, { ext: string; file: Blob }>();

/** Web-only: sets the stored tracks, which play in place of their URLs. */
export function cdAudioSetStoredTracks(tracks: Map<string, Blob>): void {
  storedTracks = new Map<string, string>();
  storedFiles = new Map<string, { ext: string; file: Blob }>();
  for (const [url, file] of tracks) {
    const blobURL = URL.createObjectURL(file);
    storedTracks.set(url, blobURL);
    storedFiles.set(blobURL, { ext: cdAudioFileExtension(url), file });
  }
}

/** The format of a candidate URL: its extension, or a stored file's */
function cdAudioURLExtension(url: string): string {
  return storedFiles.get(url)?.ext ?? cdAudioFileExtension(url);
}

function cdAudioStoredOr(url: string): string {
  return storedTracks.get(url.toLowerCase()) ?? url;
}

/**
 * Adds the candidates for one file of one game directory: its loose file (or
 * stored one) and its entry in the directory's paks, if there is one. As
 * Quakespasm-Spiked's common.c searches a directory's loose files before its
 * paks, a loose file known to be there (game_files.ts comGameDirHasLoose) comes
 * first; one that would have to be asked for comes after the pak's. A directory
 * the web server listed (comGameDirListed) isn't asked for one it doesn't
 * name; stored tracks aren't in the listing.
 */
function cdAudioAddCandidates(
  urls: string[],
  dir: string,
  name: string,
): void {
  const path = MUSIC_DIRNAME + "/" + name;
  const url = dir + "/" + path;
  const read = audioPort.gameDirPakFile(dir, path);
  const known = audioPort.gameDirHasLoose(dir, path);
  const loose = !known && audioPort.gameDirListed(dir) &&
      !storedTracks.has(url.toLowerCase()) ?
    null :
    cdAudioStoredOr(url);
  if (known && loose !== null) urls.push(loose);
  if (read !== null) {
    pakFiles.set("pak:" + url, read);
    urls.push("pak:" + url);
  }
  if (!known && loose !== null) urls.push(loose);
}

/**
 * Candidate URLs for a track's CD rip, as QuakeSpasm/Ironwail's BGM_PlayCDtrack
 * looks for music/trackNN.<ext>: game directories in search-path priority
 * (the mission pack's before id1's), and within a directory the extensions
 * in bgmusic.c order (ogg, opus, mp3, flac, wav, it, s3m, xm, mod, umx),
 * leaving out what this browser can't play. gamedirs lists the directories
 * highest priority first. A track in a directory's paks is a "pak:" candidate,
 * after the loose file of the same name when the directory's listing names
 * it, else before. A loose file is only probed for in a directory without a
 * listing.
 */
export function cdAudioTrackURLs(
  track: number,
  gamedirs: readonly string[],
): string[] {
  const name = "track" + String(track).padStart(2, "0");
  const urls: string[] = [];

  for (const dir of gamedirs) {
    for (const ext of cdAudioMusicExtensions()) {
      cdAudioAddCandidates(urls, dir, name + "." + ext);
    }
  }

  return urls;
}

/**
 * Candidate URLs for the music command, as bgmusic.c BGM_Play opens
 * music/<filename>: with an extension, that file from each game directory;
 * without one, BGM_Play_noext tries each extension in handler order, each in
 * every game directory. null for an extension no available handler plays.
 */
export function cdAudioMusicURLs(
  filename: string,
  gamedirs: readonly string[],
): string[] | null {
  const exts = cdAudioMusicExtensions();
  const ext = cdAudioFileExtension(filename);
  const urls: string[] = [];

  if (ext === "") {
    for (const e of exts) {
      for (const dir of gamedirs) {
        cdAudioAddCandidates(urls, dir, filename + "." + e);
      }
    }
    return urls;
  }

  if (!exts.includes(ext)) {
    return null;
  }

  for (const dir of gamedirs) {
    cdAudioAddCandidates(urls, dir, filename);
  }
  return urls;
}

/** The game directories, highest priority first, from the loose-file paths */
function cdAudioGameDirs(): string[] {
  return audioPort.getLooseFileBasePaths().map((path) =>
    path.endsWith("/") ? path.slice(0, -1) : path
  );
}

/**
 * bgmusic.c BGM_Update's range check on bgmvolume, then the level itself.
 * Exactly one control sets the element's level. Routed through the gain
 * node, that node does and the element stays at 1.0, so the two aren't
 * multiplied. Unrouted (no AudioContext, or createMediaElementSource threw),
 * the element volume does. Tracker music always plays through the gain node.
 */
function cdAudioApplyVolume(): void {
  if (audioPort.bgmvolume.value < 0) {
    audioPort.cvarSetValue("bgmvolume", 0);
  } else if (audioPort.bgmvolume.value > 1) {
    audioPort.cvarSetValue("bgmvolume", 1);
  }
  oldVolume = audioPort.bgmvolume.value;

  if (output === null) {
    return;
  }
  if (output.gain !== null) {
    output.gain.gain.value = oldVolume;
  }
  output.element.volume = output.source !== null ? 1 : oldVolume;
}

/**
 * Web only. Hidden tabs suspend the AudioContext (sBlockSound), which silences
 * a routed element and tracker music. An element that isn't routed would keep
 * playing aloud, so it pauses and resumes with the same block and unblock.
 */
function cdAudioBlockSound(): void {
  soundBlocked = true;

  if (
    playing && output !== null && output.source === null &&
    player === output.elementPlayer
  ) {
    player.pause();
    hiddenPaused = true;
  }
}

function cdAudioUnblockSound(): void {
  soundBlocked = false;

  if (hiddenPaused) {
    hiddenPaused = false;
    cdAudioRestartElement();
  }
}

/** Plays the element again, if it holds music that should be playing */
function cdAudioRestartElement(): void {
  if (playing && output !== null && player === output.elementPlayer) {
    player.resume();
  }
}

/**
 * Calls play() on the music element. A refusal by the autoplay policy
 * (NotAllowedError) arms a retry on the next user gesture. Other rejections
 * (AbortError when src changes, NotSupportedError for a missing file) are left
 * to the element's error event.
 */
function cdAudioStartElement(out: MusicOutput): void {
  // An unrouted element would play aloud in a hidden tab: wait for unblock
  if (soundBlocked && out.source === null) {
    hiddenPaused = true;
    return;
  }

  const attempt = playAttempt;
  out.element.play().then(() => {
    if (attempt === playAttempt) {
      gestureRetry = false;
    }
  }, (e: DOMException) => {
    if (attempt !== playAttempt) {
      return;
    }

    if (e.name === "NotAllowedError") {
      gestureRetry = true;
      conDPrintf("CDAudio: music waits for a click or key press\n");
    } else {
      conDPrintf("CDAudio_Play: playback failed: %s\n", e.message);
    }
  });
}

/**
 * bgmusic.c BGM_UpdateStream: music that ends without looping is stopped, so
 * nothing is left for CDAudio_Resume to restart. (cd_win.c keeps wasPlaying
 * here, and unpausing would play the track again.)
 */
function cdAudioEnded(): void {
  if (!playLooping) {
    playing = false;
    wasPlaying = false;
  }
}

function cdAudioCreateOutput(): MusicOutput {
  const element = new Audio();
  element.onended = cdAudioEnded;

  const out: MusicOutput = {
    element,
    elementPlayer: {
      resume: () => cdAudioStartElement(out),
      pause: () => element.pause(),
      destroy: () => {
        element.pause();
        element.currentTime = 0;
      },
      setLoop: (loop) => {
        element.loop = loop;
      },
      // S_CodecJumpToOrder: only tracker codecs jump
      jump: () => {},
      pump: () => {},
    },
    gain: null,
    source: null,
  };
  return out;
}

/**
 * The element, routed through Web Audio where it can be. Each attempt asks
 * again for what is still missing.
 */
function cdAudioOpenOutput(): MusicOutput {
  if (output === null) {
    output = cdAudioCreateOutput();
  }

  const nodes = webAudioNodes();
  if (nodes === null) {
    return output;
  }
  const { context } = nodes;

  if (output.gain === null) {
    output.gain = context.createGain();
    output.gain.connect(context.destination);
  }

  if (output.source === null) {
    try {
      // once createMediaElementSource succeeds the element's output only
      // reaches the speakers through the graph
      const source = context.createMediaElementSource(output.element);
      source.connect(output.gain);
      output.source = source;
    } catch {
      conDPrintf("CDAudio: Web Audio routing failed, using direct playback\n");
    }
  }

  return output;
}

function cdAudioReleaseMusicBlob(): void {
  if (musicBlobURL !== null) {
    URL.revokeObjectURL(musicBlobURL);
    musicBlobURL = null;
  }
}

function cdAudioReleasePlayer(): void {
  if (player !== null) {
    player.destroy();
    player = null;
  }
}

/**
 * Loads the first candidate URL not already known to be missing, and falls
 * through to the next one when it fails to load: the element's error event
 * for streamed formats, a failed read or fetch, or a module libopenmpt can't
 * open for tracker formats.
 */
function cdAudioPlayURL(
  out: MusicOutput,
  urls: readonly string[],
  index: number,
  attempt: number,
): void {
  while (index < urls.length && missingURLs.has(urls[index])) {
    index++;
  }

  if (index >= urls.length) {
    if (playName !== "") {
      conPrintf("Couldn't handle music file %s\n", playName);
    } else {
      // Ironwail prints this with Con_Printf. Most players of the web build
      // have no music files, so keep it to developer mode, as WinQuake is
      // quiet about a missing CD.
      conDPrintf("Couldn't find a cdrip for track %d\n", playTrack);
    }
    playing = false;
    wasPlaying = false; // nothing for cdAudioResume to restart
    gestureRetry = false;
    return;
  }

  const url = urls[index];

  // tracker modules and pak entries are read as bytes first
  if (TRACKER_EXTENSIONS.has(cdAudioURLExtension(url)) || pakFiles.has(url)) {
    cdAudioPlayBytes(out, urls, index, attempt);
    return;
  }

  cdAudioPlayElement(out, urls, index, attempt, url);
}

/** Makes the loaded music current, and plays it unless it was paused first */
function cdAudioSetPlayer(loaded: MusicPlayer): void {
  player = loaded;
  player.setLoop(playLooping);
  if (playing) {
    player.resume();
  }
}

/** Plays src (urls[index], or a blob: URL of what is in it) in the element */
function cdAudioPlayElement(
  out: MusicOutput,
  urls: readonly string[],
  index: number,
  attempt: number,
  src: string,
): void {
  const url = urls[index];
  const element = out.element;

  element.onerror = () => {
    if (attempt !== playAttempt) {
      return;
    }

    // MEDIA_ERR_NETWORK may be transient; anything else is the file
    const error = element.error;
    if (error === null || error.code !== MEDIA_ERR_NETWORK) {
      missingURLs.add(url);
    }
    player = null;
    cdAudioPlayURL(out, urls, index + 1, attempt);
  };

  element.src = src;
  cdAudioSetPlayer(out.elementPlayer);
}

/**
 * A candidate whose bytes are read first. A streamed format from a pak plays
 * in the element from a blob: URL. A tracker module, or a umx (snd_umx.c
 * S_UMX_CodecOpenStream: the module inside goes to the tracker decoder, a WAV
 * or MP2 inside to the browser's decoder, as the reference forwards those to
 * its WAV and MP3 codecs). libopenmpt loads only once a tracker file is found.
 */
async function cdAudioPlayBytes(
  out: MusicOutput,
  urls: readonly string[],
  index: number,
  attempt: number,
): Promise<void> {
  const url = urls[index];
  const next = (missing: boolean) => {
    if (missing) {
      missingURLs.add(url);
    }
    cdAudioPlayURL(out, urls, index + 1, attempt);
  };

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const pakFile = pakFiles.get(url);
    const stored = storedFiles.get(url);
    if (pakFile !== undefined) {
      bytes = await pakFile();
    } else if (stored !== undefined) {
      // read from the file, not fetched: the client build's CSP connect-src
      // doesn't allow fetch() of a blob: URL
      bytes = new Uint8Array(await stored.file.arrayBuffer());
    } else {
      const response = await fetch(url);
      if (attempt !== playAttempt) {
        return;
      }
      if (!response.ok) {
        // a server error may be transient; anything else is the file
        next(response.status < 500);
        return;
      }
      bytes = new Uint8Array(await response.arrayBuffer());
    }
  } catch (e) {
    if (attempt !== playAttempt) {
      return;
    }
    conDPrintf("CDAudio: %s failed: %s\n", url, String(e));
    next(false); // a network error may be transient
    return;
  }

  if (attempt !== playAttempt) {
    return;
  }

  const ext = cdAudioURLExtension(url);
  // what the element is told the bytes are; null goes to libopenmpt
  let mime = MUSIC_HANDLERS.find((h) => h.ext === ext)?.mime ?? null;

  if (ext === "umx") {
    const music = audioPort.umxFindMusic(bytes);
    if (music === null) {
      conDPrintf("%s: unrecognized umx\n", url);
      next(true);
      return;
    }

    conDPrintf(
      "%s: %s data @ 0x%s, %d bytes\n",
      url,
      music.type.toUpperCase(),
      music.offset.toString(16),
      music.size,
    );
    bytes = bytes.subarray(music.offset, music.offset + music.size);

    if (music.type === "wav" || music.type === "mp2") {
      mime = music.type === "wav" ? "audio/wav" : "audio/mpeg";
    }
  }

  if (mime !== null) {
    cdAudioReleaseMusicBlob();
    musicBlobURL = URL.createObjectURL(new Blob([bytes], { type: mime }));
    cdAudioPlayElement(out, urls, index, attempt, musicBlobURL);
    return;
  }

  const nodes = webAudioNodes();
  if (nodes === null || out.gain === null) {
    conDPrintf("CDAudio: tracker music needs Web Audio\n");
    next(false);
    return;
  }

  const ctx = nodes.context;
  let tracker: MusicPlayer | null;
  try {
    tracker = await bgmCreateTrackerPlayer(
      ctx,
      out.gain,
      bytes,
      playLooping,
      () => {
        if (attempt === playAttempt) {
          cdAudioEnded();
        }
      },
      () => {
        // bgmusic.c BGM_UpdateStream: a read error stops the music
        if (attempt === playAttempt) {
          conPrintf("Stream read error, stopping.\n");
          bgmStop();
        }
      },
    );
  } catch (e) {
    if (attempt !== playAttempt) {
      return;
    }
    conPrintf("Couldn't load the tracker music decoder: %s\n", String(e));
    next(false);
    return;
  }

  if (attempt !== playAttempt) {
    if (tracker !== null) tracker.destroy();
    return;
  }

  if (tracker === null) {
    conDPrintf("%s: libopenmpt couldn't open it\n", url);
    next(true);
    return;
  }

  cdAudioSetPlayer(tracker);
}

/**
 * Registered as the sUnlockAudio callback, so it runs inside the user's
 * gesture handler, where the browser allows play().
 */
function cdAudioGestureRetry(): void {
  if (gestureRetry) {
    cdAudioRestartElement();
  }
}

/** Starts a new attempt at urls: loads the first candidate that plays. */
function cdAudioStartAttempt(
  urls: readonly string[],
  looping: boolean,
): void {
  // bgmusic.c BGM_PlayCDtrack closes the old stream whatever its state.
  // A paused player, or one that has ended, is still here: cdAudioResume
  // would start it instead of the new track.
  cdAudioReleasePlayer();

  const out = cdAudioOpenOutput();
  cdAudioApplyVolume();

  playLooping = looping;
  playing = true;
  gestureRetry = false;
  playAttempt++;
  cdAudioReleaseMusicBlob();
  cdAudioPlayURL(out, urls, 0, playAttempt);
}

/**
 * The current music stops first, as in QuakeSpasm, Ironwail and
 * Quakespasm-Spiked's BGM_PlayCDtrack, so a map without a CD track
 * (svc_cdtrack 0) or with a track that has no file is silent. id's cd_win.c
 * rejected those before stopping the CD and kept the old music. The same
 * track already playing continues, as in Ironwail. The track plays from a
 * music file unless bgm_extmusic is 0, and loops only while music_loop
 * allows. Any byte but 0 is a track, as BGM_PlayCDtrack looks a file up for
 * it (Arcane Dimensions has a track 180); no CD's 99-track limit applies.
 * @see Ironwail Quake/bgmusic.c BGM_PlayCDtrack
 * @see WinQuake/cd_win.c CDAudio_Play
 */
export function cdAudioPlay(track: number, looping: boolean): void {
  if (!initialized) {
    return;
  }

  track &= 0xff; // C takes the track as a byte

  if (playing && !(playTrack === track && playName === "")) {
    bgmStop();
  }

  if (track < 1) {
    conDPrintf("CDAudio_Play: Bad track number %d.\n", track);
    return;
  }

  const urls = getTrackURLs !== null ? getTrackURLs(track) : [];
  if (urls.length === 0) {
    conDPrintf("Couldn't find a cdrip for track %d\n", track);
    bgmStop(); // a paused track too, which cdAudioResume would bring back
    return;
  }

  if (playing) {
    return; // the same track, still playing
  }

  // bgmusic.c: no external music, and there is no CD to fall back on
  if (bgm_extmusic.value === 0) {
    return;
  }

  playTrack = track;
  playName = "";
  cdAudioStartAttempt(urls, looping && bgmloop);
}

/**
 * svc_setpause and music_pause, whichever command started the music
 * @see WinQuake/cd_win.c CDAudio_Pause
 */
export function cdAudioPause(): void {
  if (!playing) {
    return;
  }

  if (player !== null) {
    player.pause();
  }
  wasPlaying = true;
  playing = false;
}

/** @see WinQuake/cd_win.c CDAudio_Resume */
export function cdAudioResume(): void {
  if (!wasPlaying) {
    return;
  }

  playing = true;
  if (player !== null) {
    player.resume();
  }
}

/** @see WinQuake/cd_win.c CDAudio_Update */
export function cdAudioUpdate(): void {
  if (!initialized) {
    return;
  }

  if (audioPort.bgmvolume.value !== oldVolume) {
    cdAudioApplyVolume();
  }

  // bgmusic.c BGM_Update streams the music each frame; tracker music
  // renders ahead of the audio clock here
  if (player !== null) {
    player.pump();
  }
}

/**
 * bgmusic.c BGM_Stop: stops the music whatever its state, paused included
 * @see QuakeSpasm Quake/bgmusic.c BGM_Stop
 */
function bgmStop(): void {
  cdAudioReleasePlayer();

  // drop any pending candidate fallthrough or gesture retry
  playAttempt++;
  gestureRetry = false;

  wasPlaying = false;
  playing = false;
}

/**
 * bgmusic.c BGM_Play: the music command
 * @see QuakeSpasm Quake/bgmusic.c BGM_Play
 */
export function bgmPlay(filename: string): void {
  bgmStop();

  if (!initialized) {
    return;
  }

  if (filename === "") {
    conDPrintf("null music file name\n");
    return;
  }

  const urls = cdAudioMusicURLs(filename, cdAudioGameDirs());
  if (urls === null) {
    conPrintf("Unhandled extension for %s\n", filename);
    return;
  }

  if (urls.length === 0) {
    conPrintf("Couldn't handle music file %s\n", filename);
    return;
  }

  playTrack = 0;
  playName = filename;
  cdAudioStartAttempt(urls, bgmloop);
}

/** @see QuakeSpasm Quake/bgmusic.c BGM_Play_f */
function bgmPlayF(): void {
  if (cmdArgc() === 2) {
    bgmPlay(cmdArgv(1));
  } else {
    conPrintf("music <musicfile>\n");
  }
}

/** @see QuakeSpasm Quake/bgmusic.c BGM_Resume_f */
function bgmResumeF(): void {
  if (!playing) {
    cdAudioResume();
  }
}

/** @see QuakeSpasm Quake/bgmusic.c BGM_Loop_f */
function bgmLoopF(): void {
  if (cmdArgc() === 2) {
    const arg = cmdArgv(1).toLowerCase(); // q_strcasecmp
    if (arg === "0" || arg === "off") {
      bgmloop = false;
    } else if (arg === "1" || arg === "on") {
      bgmloop = true;
    } else if (arg === "toggle") {
      bgmloop = !bgmloop;
    }

    // bgmstream->loop = bgmloop
    if (playing || wasPlaying) {
      playLooping = bgmloop;
      if (player !== null) {
        player.setLoop(bgmloop);
      }
    }
  }

  if (bgmloop) {
    conPrintf("Music will be looped\n");
  } else {
    conPrintf("Music will not be looped\n");
  }
}

/** @see QuakeSpasm Quake/bgmusic.c BGM_Jump_f */
function bgmJumpF(): void {
  if (cmdArgc() !== 2) {
    conPrintf("music_jump <ordernum>\n");
  } else if (player !== null) {
    player.jump(parseInt(cmdArgv(1)) || 0);
  }
}

/** @see WinQuake/cd_win.c CDAudio_Init */
export function cdAudioInit(): void {
  initialized = true;

  // Web-only guard: cdAudioInit can run again after a shutdown
  if (audioPort.cvarFindVar(bgm_extmusic.name) !== bgm_extmusic) {
    audioPort.cvarRegisterVariable(bgm_extmusic);
  }

  // Deliberate deviation: there is no cd command or -nocdaudio. They drive a
  // CD drive in cd_win.c and QuakeSpasm's cd_sdl.c; Ironwail (cd_null.c) has
  // no cd command either.
  const commands: [string, () => void][] = [
    ["music", bgmPlayF],
    ["music_pause", cdAudioPause],
    ["music_resume", bgmResumeF],
    ["music_loop", bgmLoopF],
    ["music_stop", bgmStop],
    ["music_jump", bgmJumpF],
  ];
  for (const [name, fn] of commands) {
    if (!audioPort.cmdExists(name)) {
      audioPort.cmdAddCommand(name, fn);
    }
  }

  audioPort.setSoundCallbacks({
    onUnlockAudio: cdAudioGestureRetry,
    onBlockSound: cdAudioBlockSound,
    onUnblockSound: cdAudioUnblockSound,
  });
}

/**
 * Forgets the music, a paused track included, so cdAudioInit starts clean
 * @see WinQuake/cd_win.c CDAudio_Shutdown
 */
export function cdAudioShutdown(): void {
  if (!initialized) {
    return;
  }

  bgmStop();
  playName = "";
  cdAudioReleaseMusicBlob();
  pakFiles.clear();

  if (output !== null) {
    if (output.source !== null) output.source.disconnect();
    if (output.gain !== null) output.gain.disconnect();
    output = null;
  }

  hiddenPaused = false;
  missingURLs.clear();
  initialized = false;
}

/** The music driver, for a page's wiring. */
export const cdAudioDriver: AudioDriver = {
  play: cdAudioPlay,
  pause: cdAudioPause,
  resume: cdAudioResume,
  stop: bgmStop,
};
