// Origin: WinQuake/host_cmd.c; QW/server/sv_user.c
// What `name`, `color` and `rate` ask for, read from the command line by the
// page's command and the server's alike.

import { qAtoi } from "../util/tokenize.ts";
import { SV_RATE_MAX, SV_RATE_MIN } from "../net/protocol/protocol_defs.ts";
import { cmdArgc, cmdArgs, cmdArgv } from "./cmd.ts";

/** The name `name` asks for, as it is kept. */
export function nameArg(): string {
  let newName;

  if (cmdArgc() === 2) {
    newName = cmdArgv(1);
  } else {
    // Three or more tokens, so there are args; empty if a caller breaks that.
    const args = cmdArgs();
    newName = args !== null ? args : "";
  }

  // Max 15 chars. Bytes 128 to 255 are Quake's gold and red glyphs, which C
  // keeps; control characters and anything wider than a byte are removed.
  newName = newName.replace(/[^\x20-\x7E\x80-\xFF]/g, "");
  if (newName.length > 15) {
    newName = newName.substring(0, 15);
  }
  if (newName.length === 0) {
    newName = "player"; // Fallback for empty names
  }
  return newName;
}

// Words for playerNameRandom: a pair and its space fit name's 15 characters
const NAME_ADJECTIVES = (
  "Bold Brave Bright Calm Clever Dapper Eager Fuzzy Gentle Happy Jolly " +
  "Keen Lively Lucky Mighty Nimble Plucky Quick Quiet Sunny Swift Witty"
).split(" ");
const NAME_NOUNS = (
  "Badger Beaver Bison Falcon Ferret Gecko Heron Koala Lemur Lynx Marmot " +
  "Moose Newt Otter Panda Puffin Rabbit Raven Robin Seal Tiger Walrus"
).split(" ");

/**
 * Web-only: a name for a player who has not chosen one, so that two friends in
 * a room are not both "player". `random` is Math.random or a test's.
 */
export function playerNameRandom(random: () => number = Math.random): string {
  const pick = (words: string[]) => words[Math.floor(random() * words.length)];
  return pick(NAME_ADJECTIVES) + " " + pick(NAME_NOUNS);
}

/** The rate `rate` asks for, clamped. */
export function rateArg(): number {
  return Math.min(SV_RATE_MAX, Math.max(SV_RATE_MIN, qAtoi(cmdArgv(1))));
}

/**
 * C `atoi` as `Host_Color_f` calls it: decimal only (`0x1F` is 0, not 31), and
 * 0 when there are no digits.
 * @see WinQuake/host_cmd.c Host_Color_f
 */
export function colorValue(text: string): number {
  const value = parseInt(text, 10);
  return Number.isNaN(value) ? 0 : value;
}

/**
 * A `topcolor` or `bottomcolor` value as one of the 16 colour rows; "" is 0.
 * Deviation: decimal only, as is the signon's `color` (clSignonReply). QSS's
 * `0xRRGGBB` colours aren't ported.
 * @see Quakespasm-Spiked Quake/cl_main.c CL_PLColours_Parse
 */
export function colorCvarValue(text: string): number {
  return colorValue(text) & 15;
}

/** The colours `color` asks for, as top * 16 + bottom. */
export function colorArg(): number {
  let top, bottom;

  if (cmdArgc() === 2) {
    top = bottom = colorValue(cmdArgv(1));
  } else {
    top = colorValue(cmdArgv(1));
    bottom = colorValue(cmdArgv(2));
  }

  top &= 15;
  if (top > 13) top = 13;
  bottom &= 15;
  if (bottom > 13) bottom = 13;

  return top * 16 + bottom;
}
