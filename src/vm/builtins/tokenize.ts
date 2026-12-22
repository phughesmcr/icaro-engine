/**
 * The QuakeC builtins that split a string into tokens (tokenize, argv,
 * tokenizebyseparator), which the active VM keeps (qctoken).
 *
 * Origin: Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
 *
 * @module
 */

import { ComParser } from "../../util/tokenize.ts";
import { OFS_PARM0, OFS_RETURN } from "../opcodes.ts";
import {
  prGlobalFloat,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../progs.ts";
import { prGlobalString, prSetTempString } from "../progs_strings.ts";
import { qFloatToInt } from "../qc_sprintf.ts";

// string tokenizing (gah)
const MAXQCTOKENS = 64;

// The tokens are qcvm.qctoken.

/** @see Ironwail Quake/pr_cmds.c PF_ArgC */
export function pfArgC(): void {
  prSetGlobalFloat(OFS_RETURN, qcvm.qctoken.length);
}

function tokenizeqc(str: string): number {
  const qctoken = qcvm.qctoken;
  qctoken.length = 0;
  qcvm.qctokenStart.length = 0;
  qcvm.qctokenEnd.length = 0;
  const parser = new ComParser(str, true);
  for (;;) {
    if (qctoken.length >= MAXQCTOKENS) break;
    // tokenizeqc skips the characters up to a space before it parses
    let start = parser.pos;
    while (start < str.length && str.charCodeAt(start) <= 32) start++;
    if (!parser.next()) break;
    qctoken.push(parser.token);
    qcvm.qctokenStart.push(start);
    qcvm.qctokenEnd.push(parser.pos);
  }

  return qctoken.length;
}

// KRIMZON_SV_PARSECLIENTCOMMAND added these two - note that for
// compatibility with DP, this tokenize builtin is veeery vauge and doesn't
// match the console
/** @see Ironwail Quake/pr_cmds.c PF_Tokenize */
export function pfTokenize(): void {
  prSetGlobalFloat(OFS_RETURN, tokenizeqc(prGlobalString(OFS_PARM0)));
}

// Ironwail passes tokenizeqc a flag for DP's punctuation rules, but ignores
// it, so this is the same tokenizer as pfTokenize.
/** @see Ironwail Quake/pr_cmds.c PF_tokenize_console */
export function pfTokenizeConsole(): void {
  prSetGlobalFloat(OFS_RETURN, tokenizeqc(prGlobalString(OFS_PARM0)));
}

/** @see Ironwail Quake/pr_cmds.c PF_ArgV */
export function pfArgV(): void {
  const qctoken = qcvm.qctoken;
  let idx = qFloatToInt(prGlobalFloat(OFS_PARM0));

  // negative indexes are relative to the end
  if (idx < 0) {
    idx += qctoken.length;
  }

  if (idx < 0 || idx >= qctoken.length) {
    prSetGlobalInt(OFS_RETURN, 0);
  } else {
    prSetGlobalInt(OFS_RETURN, prSetTempString(qctoken[idx]));
  }
}

/**
 * float(string s, string separator1, ...) tokenizebyseparator = #479: up to
 * seven separators, tokens read with argv. The character after a separator
 * always starts the next token.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_tokenizebyseparator
 */
export function pfTokenizebyseparator(): void {
  const str = prGlobalString(OFS_PARM0);
  const separators: string[] = [];
  for (let i = 1; i < qcvm.prArgc && i <= 7; i++) {
    separators.push(prGlobalString(OFS_PARM0 + i * 3));
  }

  const qctoken = qcvm.qctoken;
  qctoken.length = 0;
  qcvm.qctokenStart.length = 0;
  qcvm.qctokenEnd.length = 0;
  let start = 0;
  for (let i = 0; str.length > 0; i++) {
    const separator = separators.find((s) => str.startsWith(s, i));
    if (i < str.length && separator === undefined) continue;
    qctoken.push(str.substring(start, i));
    qcvm.qctokenStart.push(start);
    qcvm.qctokenEnd.push(i);
    if (i < str.length) i += separator!.length;
    if (i >= str.length || qctoken.length >= MAXQCTOKENS) break;
    start = i;
  }
  prSetGlobalFloat(OFS_RETURN, qctoken.length);
}
