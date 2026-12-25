/**
 * Target-neutral music port. The realm's wiring (src/wire/) installs the core's
 * sound, command, cvar and pak functions on audioPort and the browser's music
 * driver (cd_audio.ts), which calls them there, so parse/svc.ts never imports
 * browser code.
 * input/gamepad.ts reads the sound levels for gamepad rumble here too.
 *
 * Origin: Icaro
 * @module
 */

import { sysPrintf } from "../sys.ts";
import type { CvarDesc } from "../cvar_desc.ts";

/**
 * Web-only sound callbacks (output.ts sSetCallbacks): the CD/BGM driver
 * (cd_audio.ts) retries autoplay inside a user gesture and pauses the music
 * element the AudioContext doesn't carry while sound is blocked.
 */
export interface SoundCallbacks {
  /** sUnlockAudio, inside a user gesture */
  onUnlockAudio: () => void;
  /** sBlockSound */
  onBlockSound: () => void;
  /** sUnblockSound */
  onUnblockSound: () => void;
}

/**
 * snd_umx.c probe_umx's result: the music in a .umx file's bytes is
 * bytes.subarray(offset, offset + size), in the format type names ("it",
 * "s3m", "xm", "mod", "wav" or "mp2").
 */
export interface UMXMusic {
  type: string;
  offset: number;
  size: number;
}

/** Reads one pak entry into its own buffer */
export type PakFileRead = () => Promise<Uint8Array<ArrayBuffer>>;

export interface AudioPort {
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  conDPrintf: (fmt: string, ...args: unknown[]) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  cmdArgc: () => number;
  cmdArgv: (i: number) => string;
  cmdExists: (name: string) => boolean;
  cvarFindVar: (name: string) => unknown;
  cvarRegisterVariable: (v: CvarDesc) => void;
  cvarSetValue: (name: string, val: number) => void;
  getLooseFileBasePaths: () => readonly string[];
  /** game_files.ts comGameDirPakFile: a file in a game directory's paks, or null */
  gameDirPakFile: (gamedir: string, name: string) => PakFileRead | null;
  /**
   * game_files.ts comGameDirHasLoose: whether a game directory's loose file is
   * known to be there (listed by the web server, stored, or on disk)
   */
  gameDirHasLoose: (gamedir: string, name: string) => boolean;
  /**
   * game_files.ts comGameDirListed: whether the web server listed a game
   * directory's loose files, so another one needn't be asked for
   */
  gameDirListed: (gamedir: string) => boolean;
  bgmvolume: { value: number };
  setSoundCallbacks: (cbs: SoundCallbacks) => void;
  /** output.ts sUpdateLevels and the two levels it filters (gamepad rumble) */
  updateLevels: () => void;
  getHiFreqLevel: () => number;
  getLoFreqLevel: () => number;
  umxFindMusic: (bytes: Uint8Array) => UMXMusic | null;
}

/**
 * What the client asks of the music driver. Its start-up, update and shutdown
 * are the host's (ClientPlatform, wire/client_setup.ts).
 */
export interface AudioDriver {
  readonly play: (track: number, looping: boolean) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => void;
}

/** output.ts's part of the port: all but game_files.ts's three */
export type AudioSoundPort = Omit<
  AudioPort,
  "gameDirPakFile" | "gameDirHasLoose" | "gameDirListed"
>;

export const audioDefaults: Readonly<AudioPort> = Object.freeze({
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  conDPrintf: (_fmt: string, ..._args: unknown[]) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  cmdArgc: () => 0,
  cmdArgv: (_i: number) => "",
  cmdExists: (_name: string) => false,
  cvarFindVar: (_name: string) => null,
  cvarRegisterVariable: (_v: CvarDesc) => {},
  cvarSetValue: (_name: string, _val: number) => {},
  getLooseFileBasePaths: () => [],
  gameDirPakFile: (_gamedir: string, _name: string) => null,
  gameDirHasLoose: (_gamedir: string, _name: string) => false,
  gameDirListed: (_gamedir: string) => false,
  bgmvolume: Object.freeze({ value: 1 }),
  setSoundCallbacks: (_cbs: SoundCallbacks) => {},
  updateLevels: () => {},
  getHiFreqLevel: () => 0,
  getLoFreqLevel: () => 0,
  umxFindMusic: (_bytes: Uint8Array) => null,
});

export const audioPort: AudioPort = { ...audioDefaults };

/** Installs the whole port. */
export function audioInstall(port: AudioPort): void {
  Object.assign(audioPort, port);
}

/** null without a music driver (a headless client) */
let driver: AudioDriver | null = null;

/** The music driver installed. */
export function audioDriverRecord(): Readonly<AudioDriver> | null {
  return driver;
}

/** Installs the music driver, or null for none. */
export function audioDriverInstall(music: AudioDriver | null): void {
  driver = music;
}

export function cdAudioPlay(track: number, looping: boolean): void {
  if (driver !== null) driver.play(track, looping);
}

export function cdAudioPause(): void {
  if (driver !== null) driver.pause();
}

export function cdAudioResume(): void {
  if (driver !== null) driver.resume();
}

/** bgmusic.c BGM_Stop and cd_win.c CDAudio_Stop, which are one here */
export function cdAudioStop(): void {
  if (driver !== null) driver.stop();
}
