// Origin: Quakespasm-Spiked Quake/common.c
// QuakeWorld-style info strings: `\key\value\key\value`, as the server's
// serverinfo holds them. Deviation: C works on a char buffer of a fixed size
// and returns through it; these take the string and return the new one, and
// count UTF-16 code units where C counts bytes.

import { conPrintf, conWarning } from "./print.ts";

/**
 * Where the pair for key starts in info, or -1. A string that stops being
 * pairs ends the search, as in C.
 */
function infoFindKey(info: string, key: string): number {
  let pos = 0;
  while (pos < info.length) {
    const start = pos;
    if (info[pos++] !== "\\") break; // error / end-of-string
    if (info.startsWith(key, pos) && info[pos + key.length] === "\\") {
      return start;
    }
    // skip the key
    while (pos < info.length && info[pos] !== "\\") pos++;
    // validate that it's a value now
    if (info[pos++] !== "\\") break;
    // skip the value
    while (pos < info.length && info[pos] !== "\\") pos++;
  }
  return -1;
}

/**
 * info without key's pair
 * @see Quakespasm-Spiked Quake/common.c Info_RemoveKey
 */
export function infoRemoveKey(info: string, key: string): string {
  const start = infoFindKey(info, key);
  if (start === -1) return info;
  let end = start + 2 + key.length;
  while (end < info.length && info[end] !== "\\") end++;
  return info.substring(0, start) + info.substring(end);
}

/**
 * info with key set to val, at the end: an empty val only removes it. A key
 * or value with a backslash, or a string that would reach infosize, is
 * refused with a warning, and then the key is gone.
 * @see Quakespasm-Spiked Quake/common.c Info_SetKey
 */
export function infoSetKey(
  info: string,
  infosize: number,
  key: string,
  val: string,
): string {
  info = infoRemoveKey(info, key);
  if (val.length === 0) return info;
  if (key.length === 0 || key.includes("\\") || val.includes("\\")) {
    conWarning("Info_SetKey(%s): invalid key/value\n", key);
  } else if (info.length + 2 + key.length + val.length >= infosize - 1) {
    conWarning("Info_SetKey(%s): length exceeds max\n", key);
  } else {
    info += "\\" + key + "\\" + val;
  }
  return info;
}

/**
 * key's value in info, or "" where it has none
 * @see Quakespasm-Spiked Quake/common.c Info_GetKey
 */
export function infoGetKey(info: string, key: string): string {
  const start = infoFindKey(info, key);
  if (start === -1) return "";
  const from = start + 2 + key.length;
  let end = from;
  while (end < info.length && info[end] !== "\\") end++;
  return info.substring(from, end);
}

/**
 * Calls cb with each key and value of info, in order.
 * @see Quakespasm-Spiked Quake/common.c Info_Enumerate
 */
export function infoEnumerate(
  info: string,
  cb: (key: string, value: string) => void,
): void {
  let pos = 0;
  while (pos < info.length) {
    if (info[pos++] !== "\\") break; // error / end-of-string
    const keyStart = pos;
    while (pos < info.length && info[pos] !== "\\") pos++;
    const key = info.substring(keyStart, pos);
    if (info[pos++] !== "\\") break; // error
    const valueStart = pos;
    while (pos < info.length && info[pos] !== "\\") pos++;
    cb(key, info.substring(valueStart, pos));
  }
}

function infoPrintPair(key: string, value: string): void {
  conPrintf("%20s: %s\n", key, value);
}

/**
 * Prints each key and value of info to the console
 * @see Quakespasm-Spiked Quake/common.c Info_Print
 */
export function infoPrint(info: string): void {
  infoEnumerate(info, infoPrintPair);
}
