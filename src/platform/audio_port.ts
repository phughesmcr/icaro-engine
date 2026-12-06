/// <reference lib="dom" />
// Origin: Icaro
// Target-neutral CD/BGM music port (docs/archive/architecture-plan-2026-11.md
// step 11, P3). Core sound/cmd/cvar/pak/umx hooks register into audio_port;
// browser cd_audio.ts registers its playback driver here so cl_parse.ts and
// other game/core code never import browser cd_audio.ts directly. in_web.ts
// reads the sound levels for gamepad rumble here too.

import { Sys_Printf } from "./sys.ts";
import type { CvarDesc } from "./vid_state.ts";

/**
 * Web-only sound callbacks (snd_dma.ts S_SetCallbacks): the CD/BGM driver
 * (cd_audio.ts) retries autoplay inside a user gesture and pauses the music
 * element the AudioContext doesn't carry while sound is blocked. A missing
 * member leaves that callback as it was.
 */
export interface SoundCallbacks {
  /** S_UnlockAudio, inside a user gesture */
  onUnlockAudio?: () => void;
  /** S_BlockSound */
  onBlockSound?: () => void;
  /** S_UnblockSound */
  onUnblockSound?: () => void;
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
  comCheckParm: (parm: string) => number;
  getLooseFileBasePaths: () => readonly string[];
  /** pak.ts COM_GameDirPakFile: a file in a game directory's paks, or null */
  gameDirPakFile: (gamedir: string, name: string) => PakFileRead | null;
  bgmvolume: { value: number };
  getAudioContext: () => AudioContext | null;
  getMasterGain: () => GainNode | null;
  setSoundCallbacks: (cbs: SoundCallbacks) => void;
  /** snd_dma.ts S_UpdateLevels and the two levels it filters (gamepad rumble) */
  updateLevels: () => void;
  getHiFreqLevel: () => number;
  getLoFreqLevel: () => number;
  umxFindMusic: (bytes: Uint8Array) => UMXMusic | null;
}

export interface AudioDriver {
  play: (track: number, looping: boolean) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  update: () => void;
  init: () => number;
  shutdown: () => void;
}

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
  comCheckParm: (_parm: string) => 0,
  getLooseFileBasePaths: () => [],
  gameDirPakFile: (_gamedir: string, _name: string) => null,
  bgmvolume: { value: 1 },
  getAudioContext: () => null,
  getMasterGain: () => null,
  setSoundCallbacks: (_cbs: SoundCallbacks) => {},
  updateLevels: () => {},
  getHiFreqLevel: () => 0,
  getLoFreqLevel: () => 0,
  umxFindMusic: (_bytes: Uint8Array) => null,
};

export function AUDIO_RegisterPort(hooks: Partial<AudioPort>): void {
  const target = audio_port as unknown as Record<string, unknown>;
  for (const key of Object.keys(hooks)) {
    const val = (hooks as Record<string, unknown>)[key];
    if (Object.hasOwn(audio_port, key) && val !== undefined) {
      target[key] = val;
    }
  }
}

const _driver: AudioDriver = {
  play: (_track: number, _looping: boolean) => {},
  pause: () => {},
  resume: () => {},
  stop: () => {},
  update: () => {},
  init: () => 0,
  shutdown: () => {},
};

export function AUDIO_RegisterDriver(driver: Partial<AudioDriver>): void {
  if (driver.play !== undefined) _driver.play = driver.play;
  if (driver.pause !== undefined) _driver.pause = driver.pause;
  if (driver.resume !== undefined) _driver.resume = driver.resume;
  if (driver.stop !== undefined) _driver.stop = driver.stop;
  if (driver.update !== undefined) _driver.update = driver.update;
  if (driver.init !== undefined) _driver.init = driver.init;
  if (driver.shutdown !== undefined) _driver.shutdown = driver.shutdown;
}

export function CDAudio_Play(track: number, looping: boolean): void {
  _driver.play(track, looping);
}

export function CDAudio_Pause(): void {
  _driver.pause();
}

export function CDAudio_Resume(): void {
  _driver.resume();
}

export function CDAudio_Stop(): void {
  _driver.stop();
}

export function CDAudio_Update(): void {
  _driver.update();
}

export function CDAudio_Init(): number {
  return _driver.init();
}

export function CDAudio_Shutdown(): void {
  _driver.shutdown();
}
