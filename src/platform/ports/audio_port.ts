/// <reference lib="dom" />
/**
 * Target-neutral music port. The core's sound, command, cvar and pak functions
 * register into audio_port; the browser's music driver (cd_audio.ts) calls them
 * there and registers itself, so cl_parse.ts never imports browser code.
 * in_web.ts reads the sound levels for gamepad rumble here too.
 *
 * Origin: Icaro
 * @module
 */

import { Sys_Printf } from "../sys.ts";
import type { CvarDesc } from "../vid_state.ts";

/**
 * Web-only sound callbacks (snd_dma.ts S_SetCallbacks): the CD/BGM driver
 * (cd_audio.ts) retries autoplay inside a user gesture and pauses the music
 * element the AudioContext doesn't carry while sound is blocked.
 */
export interface SoundCallbacks {
  /** S_UnlockAudio, inside a user gesture */
  onUnlockAudio: () => void;
  /** S_BlockSound */
  onBlockSound: () => void;
  /** S_UnblockSound */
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
  /** pak.ts COM_GameDirPakFile: a file in a game directory's paks, or null */
  gameDirPakFile: (gamedir: string, name: string) => PakFileRead | null;
  /**
   * pak.ts COM_GameDirHasLoose: whether a game directory's loose file is
   * known to be there (listed by the web server, stored, or on disk)
   */
  gameDirHasLoose: (gamedir: string, name: string) => boolean;
  bgmvolume: { value: number };
  getAudioContext: () => AudioContext | null;
  setSoundCallbacks: (cbs: SoundCallbacks) => void;
  /** snd_dma.ts S_UpdateLevels and the two levels it filters (gamepad rumble) */
  updateLevels: () => void;
  getHiFreqLevel: () => number;
  getLoFreqLevel: () => number;
  umxFindMusic: (bytes: Uint8Array) => UMXMusic | null;
}

/**
 * What the client asks of the music driver. Its start-up, update and shutdown
 * are the host's (ClientPlatform, cl_host.ts).
 */
export interface AudioDriver {
  readonly play: (track: number, looping: boolean) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => void;
}

/** pak.ts's part of the port */
type AudioPakHooks = Pick<AudioPort, "gameDirPakFile" | "gameDirHasLoose">;
/** snd_dma.ts's part: all the rest */
type AudioSoundHooks = Omit<AudioPort, "gameDirPakFile" | "gameDirHasLoose">;

export const audio_port: AudioPort = {
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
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
  bgmvolume: { value: 1 },
  getAudioContext: () => null,
  setSoundCallbacks: (_cbs: SoundCallbacks) => {},
  updateLevels: () => {},
  getHiFreqLevel: () => 0,
  getLoFreqLevel: () => 0,
  umxFindMusic: (_bytes: Uint8Array) => null,
};

/** Fills in one module's part of the port, as that module loads */
export function AUDIO_RegisterPort(
  hooks: AudioSoundHooks | AudioPakHooks,
): void {
  Object.assign(audio_port, hooks);
}

/** null without a music driver (a headless client) */
let driver: AudioDriver | null = null;

export function AUDIO_RegisterDriver(music: AudioDriver): void {
  driver = music;
}

export function CDAudio_Play(track: number, looping: boolean): void {
  if (driver !== null) driver.play(track, looping);
}

export function CDAudio_Pause(): void {
  if (driver !== null) driver.pause();
}

export function CDAudio_Resume(): void {
  if (driver !== null) driver.resume();
}

/** bgmusic.c BGM_Stop and cd_win.c CDAudio_Stop, which are one here */
export function CDAudio_Stop(): void {
  if (driver !== null) driver.stop();
}
