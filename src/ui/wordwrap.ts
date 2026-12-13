/**
 * Word wrapping helpers for 2021 rerelease strings (`comWordLength`,
 * `comAdvanceLineWrapped`, `comWordWrap`).
 *
 * Origin: Ironwail Quake/common.c
 *
 * @module
 */

import { qIsSpace } from "../util/tokenize.ts";

/** Scratch result reused by `advanceLineWrapped` to avoid per-line allocations. */
const lineWrapStep = { len: 0, next: 0 };

/**
 * Returns the length of the non-whitespace word starting at `text[start]`.
 * @see QuakeSpasm Quake/common.c COM_WordLength
 */
function comWordLength(text: string, start: number): number {
  let i = start;
  while (i < text.length && qIsSpace(text.charCodeAt(i)) === false) {
    i++;
  }
  return i - start;
}

function advanceLineWrapped(
  text: string,
  start: number,
  maxchars: number,
): { len: number; next: number } {
  let i = 0;
  while (i < maxchars && start + i < text.length) {
    const c = text.charCodeAt(start + i);
    if (c === 0x0A) {
      lineWrapStep.len = i;
      lineWrapStep.next = start + i + 1;
      return lineWrapStep;
    }

    if (
      qIsSpace(c) === false &&
      (i === 0 || qIsSpace(text.charCodeAt(start + i - 1)))
    ) {
      const len = comWordLength(text, start + i);
      if (len > maxchars) {
        lineWrapStep.len = maxchars;
        lineWrapStep.next = start + maxchars;
        return lineWrapStep;
      }
      if (i + len > maxchars) {
        lineWrapStep.len = i;
        lineWrapStep.next = start + i;
        return lineWrapStep;
      }
      i += len;
    } else {
      i++;
    }
  }

  const next = start + i +
    (start + i < text.length && qIsSpace(text.charCodeAt(start + i)) ? 1 : 0);

  lineWrapStep.len = i;
  lineWrapStep.next = next;
  return lineWrapStep;
}

/**
 * Advances `text` from `start` by as many characters as fit within `maxchars`,
 * avoiding splitting words when possible.
 * @see QuakeSpasm Quake/common.c COM_AdvanceLineWrapped
 */
export function comAdvanceLineWrapped(
  text: string,
  start: number,
  maxchars: number,
): number {
  return advanceLineWrapped(text, start, maxchars).len;
}

/**
 * Returns `src` word-wrapped at `maxcols`, preserving existing linefeeds, cut
 * to `dstsize - 1` characters as the C buffer is.
 * @see QuakeSpasm Quake/common.c COM_WordWrap
 */
export function comWordWrap(
  src: string,
  dstsize: number,
  maxcols: number,
): string {
  if (maxcols <= 0) {
    return src.substring(0, Math.max(0, dstsize - 1));
  }

  if (dstsize <= 0) {
    return "";
  }
  dstsize--;

  let dst = "";
  let pos = 0;
  while (pos < src.length) {
    const start = pos;
    const step = advanceLineWrapped(src, pos, maxcols);
    pos = step.next;
    const remaining = dstsize - dst.length;
    const len = Math.min(step.len, remaining);
    dst += src.substring(start, start + len);
    if (dst.length + 1 < dstsize && pos < src.length) {
      dst += "\n";
    }
  }

  return dst;
}
