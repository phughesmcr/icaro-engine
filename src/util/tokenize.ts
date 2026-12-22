/**
 * Quake lexical helpers (`qIsSpace`, `qSkipSpace`, `qAtoi`, `qAtof`) and
 * the `comParse` / `ComParser` / `scanComToken` tokenizer.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

// Parser token state (`comToken`) shared by `comParse`. New code should prefer
// `ComParser` or an isolated state from `createParseState` over the ambient
// `parseState`.

/** Token state container for `COM_Parse` (WinQuake `common.c` `com_token`). */
export interface ParseState {
  /**
   * The token `comParse` read last, or `""` at end of input.
   * @see WinQuake/common.c com_token
   */
  comToken: string;
}

/** Creates a fresh, isolated `ParseState` instance. */
export function createParseState(): ParseState {
  return { comToken: "" };
}

/** The ambient parser state (WinQuake `common.c` `com_token`). */
export const parseState: ParseState = createParseState();

/**
 * Returns true if character code `c` is ASCII whitespace (`' '` or `0x09..0x0D`).
 * @see QuakeSpasm Quake/q_ctype.h q_isspace
 */
export function qIsSpace(c: number): boolean {
  return c === 0x20 || (c >= 0x09 && c <= 0x0D);
}

/** Returns the index of the first non-whitespace character in `str`, or `str.length`. */
function qSkipSpace(str: string): number {
  let pos = 0;
  while (pos < str.length && qIsSpace(str.charCodeAt(pos))) {
    pos++;
  }
  return pos;
}

function isHexPrefix(str: string, pos: number): boolean {
  if (pos + 1 >= str.length || str.charCodeAt(pos) !== 0x30) { // '0'
    return false;
  }
  const next = str.charCodeAt(pos + 1);
  return next === 0x78 || next === 0x58; // 'x' / 'X'
}

function hexDigitValue(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 48; // '0'..'9'
  if (c >= 0x61 && c <= 0x66) return c - 87; // 'a'..'f'
  if (c >= 0x41 && c <= 0x46) return c - 55; // 'A'..'F'
  return -1;
}

/**
 * Parses an integer using Quake's `Q_atoi` rules: leading whitespace, optional
 * leading `-`, `0x`/`0X` hex (with 32-bit `<< 4` wrap), single-quoted
 * character literal (`'A'`), or base-10 digits.
 * @see WinQuake/common.c Q_atoi
 */
export function qAtoi(str: string): number {
  let pos = qSkipSpace(str);
  let sign = 1;
  let val = 0;

  if (pos < str.length && str.charCodeAt(pos) === 0x2D) { // '-'
    sign = -1;
    pos++;
  }

  // check for hex
  if (isHexPrefix(str, pos)) {
    pos += 2;
    while (pos < str.length) {
      const digit = hexDigitValue(str.charCodeAt(pos++));
      if (digit === -1) return val * sign;
      val = (val << 4) + digit;
    }

    return val * sign;
  }

  // check for character
  if (pos < str.length && str.charCodeAt(pos) === 0x27) { // '\''
    // C reads the terminating NUL after a lone quote: 0, not NaN
    if (pos + 1 >= str.length) return 0;
    return sign * str.charCodeAt(pos + 1);
  }

  // assume decimal
  while (pos < str.length) {
    const c = str.charCodeAt(pos++);
    if (c < 0x30 || c > 0x39) {
      return val * sign;
    }
    val = val * 10 + c - 48;
  }

  return val * sign;
}

/**
 * Parses a floating-point number using Quake's `Q_atof` rules: leading
 * whitespace, optional leading `-`, `0x`/`0X` hex, single-quoted character
 * literal (`'A'`), or decimal digits with optional `.`.
 * @see WinQuake/common.c Q_atof
 */
export function qAtof(str: string): number {
  let pos = qSkipSpace(str);
  let sign = 1;
  let val = 0;

  if (pos < str.length && str.charCodeAt(pos) === 0x2D) { // '-'
    sign = -1;
    pos++;
  }

  // check for hex
  if (isHexPrefix(str, pos)) {
    pos += 2;
    while (pos < str.length) {
      const digit = hexDigitValue(str.charCodeAt(pos++));
      if (digit === -1) return val * sign;
      val = (val * 16) + digit;
    }

    return val * sign;
  }

  // check for character
  if (pos < str.length && str.charCodeAt(pos) === 0x27) { // '\''
    // C reads the terminating NUL after a lone quote: 0, not NaN
    if (pos + 1 >= str.length) return 0;
    return sign * str.charCodeAt(pos + 1);
  }

  // assume decimal
  let decimal = -1;
  let total = 0;
  while (pos < str.length) {
    const c = str.charCodeAt(pos++);
    if (c === 0x2E) { // '.'
      decimal = total;
      continue;
    }

    if (c < 0x30 || c > 0x39) {
      break;
    }
    val = val * 10 + c - 48;
    total++;
  }

  if (decimal === -1) {
    return val * sign;
  }
  while (total > decimal) {
    val /= 10;
    total--;
  }

  return val * sign;
}

/** Scratch result populated and returned by `scanComToken` (Golden Rule #4). */
export interface ComTokenScan {
  /** The scanned token string, or `""` at EOF. */
  token: string;
  /** Character offset immediately after the token, or `-1` at EOF. */
  nextPos: number;
}

const comTokenScan: ComTokenScan = { token: "", nextPos: -1 };

/**
 * Scans one Quake token starting at `start` in `data` using `COM_Parse`'s exact
 * grammar (`//` and block comments, quoted strings, and single-character
 * punctuation `{ } ( ) ' :`).
 *
 * Writes into `out` (defaulting to a shared module-level `ComTokenScan` scratch
 * object to avoid per-token allocations, Golden Rule #4). When using the
 * default scratch, callers must read `.token` and `.nextPos` before the next
 * `scanComToken` call.
 *
 * With `cEscapes`, a token that starts with `\"` is a C string up to the next
 * unescaped `"`, with the escapes `\n \r \t` (any other escaped character is
 * itself), the form QuakeC's `argescape` writes. Deviation: Quakespasm-Spiked
 * has neither; FTEQW's tokenizer reads it (COM_ParseCString). Only QuakeC's
 * tokenizers and the console's command line pass it; map text does not.
 */
export function scanComToken(
  data: string,
  start: number,
  out: ComTokenScan = comTokenScan,
  cEscapes = false,
): Readonly<ComTokenScan> {
  let pos = start;
  out.token = "";
  out.nextPos = -1;

  const len = data.length;
  let ch = 0;

  while (true) {
    while (pos < len && data.charCodeAt(pos) <= 32) {
      pos++;
    }
    if (pos >= len) {
      return out;
    }

    ch = data.charCodeAt(pos);

    // '//' line comment
    if (ch === 47 && pos + 1 < len && data.charCodeAt(pos + 1) === 47) {
      while (pos < len && data.charCodeAt(pos) !== 10) {
        pos++;
      }
      continue;
    }

    // '/*' block comment
    if (ch === 47 && pos + 1 < len && data.charCodeAt(pos + 1) === 42) {
      pos += 2;
      while (
        pos < len &&
        !(data.charCodeAt(pos) === 42 && pos + 1 < len &&
          data.charCodeAt(pos + 1) === 47)
      ) {
        pos++;
      }
      if (pos < len) {
        pos += 2;
      }
      continue;
    }

    break;
  }

  if (
    cEscapes && ch === 92 && pos + 1 < len && data.charCodeAt(pos + 1) === 34
  ) {
    pos += 2;
    let text = "";
    let from = pos;
    while (pos < len && data.charCodeAt(pos) !== 34) {
      if (data.charCodeAt(pos) === 92 && pos + 1 < len) {
        text += data.substring(from, pos);
        const e = data[pos + 1];
        text += e === "n" ? "\n" : e === "r" ? "\r" : e === "t" ? "\t" : e;
        pos += 2;
        from = pos;
      } else {
        pos++;
      }
    }
    out.token = text + data.substring(from, pos);
    out.nextPos = pos < len ? pos + 1 : pos;
    return out;
  }

  if (ch === 34) { // '"'
    pos++;
    const tokenStart = pos;
    while (pos < len && data.charCodeAt(pos) !== 34) {
      pos++;
    }
    out.token = data.substring(tokenStart, pos);
    out.nextPos = pos < len ? pos + 1 : pos;
    return out;
  }

  if (
    ch === 123 || // '{'
    ch === 125 || // '}'
    ch === 41 || // ')'
    ch === 40 || // '('
    ch === 39 || // "'"
    ch === 58 // ':'
  ) {
    out.token = data.substring(pos, pos + 1);
    out.nextPos = pos + 1;
    return out;
  }

  const tokenStart = pos;
  while (pos < len) {
    const c = data.charCodeAt(pos);
    if (
      c <= 32 ||
      c === 123 || // '{'
      c === 125 || // '}'
      c === 41 || // ')'
      c === 40 || // '('
      c === 39 // "'"
    ) {
      break;
    }
    pos++;
  }

  out.token = data.substring(tokenStart, pos);
  out.nextPos = pos;
  return out;
}

/**
 * Cursor-based Quake token parser (`common.c` `COM_Parse` rules). Instantiable
 * for isolated parsing without touching ambient `parseState.comToken` or
 * slicing the input string on every token.
 */
export class ComParser {
  /** Input string being tokenized. */
  readonly text: string;
  /** Current character offset into `text`. */
  pos = 0;
  #token = "";
  readonly #scan: ComTokenScan = { token: "", nextPos: -1 };

  /** Creates a new parser positioned at the start of `text`. */
  constructor(text: string, cEscapes = false) {
    this.text = text;
    this.#cEscapes = cEscapes;
  }
  readonly #cEscapes: boolean;

  /** Most recently scanned token, or `""` before the first token or at EOF. */
  get token(): string {
    return this.#token;
  }

  /** Advances to the next token, returning `false` (and clearing `token`) at EOF. */
  next(): boolean {
    const scan = scanComToken(
      this.text,
      this.pos,
      this.#scan,
      this.#cEscapes,
    );
    this.#token = scan.token;
    if (scan.nextPos === -1) {
      this.pos = this.text.length;
      return false;
    }
    this.pos = scan.nextPos;
    return true;
  }
}

/**
 * Parses one token out of `data` into `state.comToken` and returns the
 * remaining unparsed tail, or `null` at EOF. `state` defaults to the ambient
 * `parseState`.
 * @see WinQuake/common.c COM_Parse
 */
export function comParse(
  data: string | null | undefined,
  state: ParseState = parseState,
): string | null {
  state.comToken = "";

  if (data === null || data === undefined) {
    return null;
  }

  const scan = scanComToken(data, 0);
  state.comToken = scan.token;
  return scan.nextPos === -1 ? null : data.substring(scan.nextPos);
}
