// Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
// Command buffer: queues, inserts, tags, and executes console command lines.

import { Con_Printf } from "../com_args.ts";
import { cmd_state } from "./cmd_state.ts";

// Space for commands and script files. id's 8192; QuakeSpasm/Ironwail (Spike)
// raise it for large configs full of comments.
const CBUF_SIZE = 1 << 18;

// Chunk size for String.fromCharCode.apply so 100KB lines never blow the call
// stack while preserving 1-to-1 byte-to-UTF16 mapping (0x80..0x9F intact).
const DECODE_CHUNK = 4096;

// Deviation (web-only, no C equivalent): text a remote server stuffs into the
// client (svc_stufftext) is untrusted. In id's C it went straight to
// Cbuf_AddText and could run anything: bind keys, write the config, connect
// elsewhere. Cbuf_AddServerText marks each of its commands with CMD_MARK_SERVER,
// Cbuf_Execute carries the mark to every ';'-separated command of the line,
// and Cmd_ExecuteString runs a marked command only if Cmd_ServerMayRun allows
// it (the SERVER_OK flag). Text from the player's own local server is not
// marked and runs as in C (cl_parse.ts CL_ParseStuffText decides). Both mark
// bytes are whitespace to COM_Parse, so a stray one changes no tokens.
export const CMD_MARK_NONE = 0 as const;
export const CMD_MARK_SERVER = 1 as const;
// The same for a CSQC program's localcmd on a server that isn't the player's
// own (cl_csqc.ts), whose text may use "cmd" too: it reaches only that server.
export const CMD_MARK_CSQC = 2 as const;

export type CbufMark =
  | typeof CMD_MARK_NONE
  | typeof CMD_MARK_SERVER
  | typeof CMD_MARK_CSQC;

export type CbufRunLine = (
  line: string,
  source: string,
  mark: CbufMark,
) => void;

function decodeBytes(data: Uint8Array, start: number, end: number): string {
  const len = end - start;
  if (len <= 0) return "";
  if (len === 1) return String.fromCharCode(data[start]);
  if (len <= DECODE_CHUNK) {
    return String.fromCharCode.apply(
      null,
      data.subarray(start, end) as unknown as number[],
    );
  }
  let out = "";
  for (let pos = start; pos < end; pos += DECODE_CHUNK) {
    const chunkEnd = pos + DECODE_CHUNK < end ? pos + DECODE_CHUNK : end;
    out += String.fromCharCode.apply(
      null,
      data.subarray(pos, chunkEnd) as unknown as number[],
    );
  }
  return out;
}

/**
 * Windowed byte command buffer (WinQuake cmd.c Cbuf_*). Maintains active bytes
 * in `[head, tail)` over preallocated `Uint8Array` storage so executing lines
 * advances `head` in O(1), `insertText` writes into headroom when available,
 * and compaction runs lazily only when appending reaches capacity.
 * Instantiable for isolated testing; `cbuf.ts` owns the default instance.
 */
export class CommandBuffer {
  readonly #data: Uint8Array;
  // Web-only: where each byte of #data came from, as an index into #sources,
  // moved along with the text. It is how a cvar's source names the config that
  // set it (cvar.ts). The table holds each name once, so running a line
  // allocates nothing for it.
  readonly #tags: Uint8Array;
  readonly #maxsize: number;
  #head = 0;
  #tail = 0;
  #wait = false;
  readonly #sources: string[] = ["console"];
  readonly #sourceIds = new Map<string, number>([["console", 0]]);

  constructor(maxsize = CBUF_SIZE) {
    this.#maxsize = maxsize;
    this.#data = new Uint8Array(maxsize);
    this.#tags = new Uint8Array(maxsize);
  }

  get maxsize(): number {
    return this.#maxsize;
  }

  get length(): number {
    return this.#tail - this.#head;
  }

  isEmpty(): boolean {
    return this.#head === this.#tail;
  }

  /** Resets the buffer window, wait state, and source table. */
  init(): void {
    this.#head = 0;
    this.#tail = 0;
    this.#wait = false;
    this.#sources.length = 1;
    this.#sourceIds.clear();
    this.#sourceIds.set("console", 0);
  }

  /** Defers remaining buffered commands until the next execute call. */
  wait(): void {
    this.#wait = true;
  }

  #sourceTag(source: string): number {
    const existing = this.#sourceIds.get(source);
    if (existing !== undefined) return existing;
    if (this.#sources.length > 255) return 0;
    const id = this.#sources.length;
    this.#sources.push(source);
    this.#sourceIds.set(source, id);
    return id;
  }

  #compact(): void {
    const active = this.#tail - this.#head;
    if (active > 0 && this.#head > 0) {
      this.#data.copyWithin(0, this.#head, this.#tail);
      this.#tags.copyWithin(0, this.#head, this.#tail);
    }
    this.#head = 0;
    this.#tail = active;
  }

  /** Adds command text at the end of the buffer. */
  addText(text: string, source = "console"): void {
    const len = text.length;
    const active = this.#tail - this.#head;

    if (active + len >= this.#maxsize) {
      Con_Printf("Cbuf_AddText: overflow\n");
      return;
    }

    if (len === 0) return;

    if (this.#tail + len > this.#maxsize) {
      this.#compact();
    }

    const start = this.#tail;
    const data = this.#data;
    for (let i = 0; i < len; i++) {
      data[start + i] = text.charCodeAt(i);
    }
    this.#tags.fill(this.#sourceTag(source), start, start + len);
    this.#tail = start + len;
  }

  /**
   * Web-only: appends untrusted lines from a remote server or CSQC program,
   * prefixing each line with `mark` directly into the buffer.
   */
  addMarkedText(text: string, mark: CbufMark): void {
    const active = this.#tail - this.#head;
    // a command left without its newline would take the server's text as
    // arguments
    const needLeadingNl = active > 0 && this.#data[this.#tail - 1] !== 0x0A;

    // Cbuf_Execute always ends a command at '\n', even inside quotes, so each
    // line starts a command
    let lineCount = 0;
    let scan = 0;
    while (scan < text.length) {
      lineCount++;
      const nl = text.indexOf("\n", scan);
      if (nl === -1) break;
      scan = nl + 1;
    }

    const totalLen = (needLeadingNl ? 1 : 0) + text.length + lineCount;
    if (active + totalLen >= this.#maxsize) {
      Con_Printf("Cbuf_AddText: overflow\n");
      return;
    }

    if (totalLen === 0) return;

    if (this.#tail + totalLen > this.#maxsize) {
      this.#compact();
    }

    const data = this.#data;
    const startDst = this.#tail;
    let dst = startDst;

    if (needLeadingNl) {
      data[dst++] = 0x0A;
    }

    let start = 0;
    while (start < text.length) {
      data[dst++] = mark;
      const nl = text.indexOf("\n", start);
      const end = nl === -1 ? text.length : nl + 1;
      for (let i = start; i < end; i++) {
        data[dst++] = text.charCodeAt(i);
      }
      start = end;
    }

    this.#tags.fill(0, startDst, dst);
    this.#tail = dst;
  }

  /**
   * Adds command text immediately after the current command and appends a `\n`
   * (QuakeSpasm) so a script without a trailing newline cannot merge into the
   * next queued command.
   */
  insertText(text: string, source = "console"): void {
    const len = text.length;
    const needed = len + 1;
    const active = this.#tail - this.#head;

    if (active + needed >= this.#maxsize) {
      Con_Printf("Cbuf_InsertText: overflow\n");
      return;
    }

    const data = this.#data;
    const tag = this.#sourceTag(source);

    if (this.#head >= needed) {
      // Fast path: write directly into reclaimed headroom in O(needed)
      const start = this.#head - needed;
      for (let i = 0; i < len; i++) {
        data[start + i] = text.charCodeAt(i);
      }
      data[start + len] = 0x0A;
      this.#tags.fill(tag, start, this.#head);
      this.#head = start;
      return;
    }

    // Shift active bytes right in place without allocating
    if (active > 0) {
      data.copyWithin(needed, this.#head, this.#tail);
      this.#tags.copyWithin(needed, this.#head, this.#tail);
    }

    for (let i = 0; i < len; i++) {
      data[i] = text.charCodeAt(i);
    }
    data[len] = 0x0A;
    this.#tags.fill(tag, 0, needed);
    this.#head = 0;
    this.#tail = needed + active;
  }

  /** Executes queued command lines until empty or `wait()` is called. */
  execute(runLine: CbufRunLine): void {
    while (this.#head < this.#tail) {
      // find a \n or ; line break
      // Ironwail: a ; after a // comment doesn't end the line. Deviation:
      // Ironwail takes any //; here it must be outside quotes and start a
      // token, where COM_Parse sees a comment, so an unquoted
      // "connect wts://host/x; cmd" still splits.
      const data = this.#data;
      const head = this.#head;
      const tail = this.#tail;
      let quotes = 0;
      let comment = false;
      let i: number;
      for (i = head; i < tail; i++) {
        const ch = data[i];
        if (ch === 0x22) { // '"'
          quotes++;
        }
        if (
          (quotes & 1) === 0 && ch === 0x2F && i + 1 < tail &&
          data[i + 1] === 0x2F && // '//'
          (i === head || data[i - 1] <= 32)
        ) {
          comment = true;
        }
        if ((quotes & 1) === 0 && comment === false && ch === 0x3B) { // ';'
          break; // don't break if inside a quoted string
        }
        if (ch === 0x0A) { // '\n'
          break;
        }
      }

      // the line's source, before the buffer moves
      const source = this.#sources[this.#tags[head]] ?? "console";

      // extract the line as a string
      const rawMark = i > head ? data[head] : CMD_MARK_NONE;
      const mark: CbufMark = rawMark === CMD_MARK_SERVER ?
        CMD_MARK_SERVER :
        rawMark === CMD_MARK_CSQC ?
        CMD_MARK_CSQC :
        CMD_MARK_NONE;
      const server = mark !== CMD_MARK_NONE;
      const lineStart = server ? head + 1 : head;
      const line = decodeBytes(data, lineStart, i);

      // advance window past the consumed line
      if (i === tail) {
        this.#head = 0;
        this.#tail = 0;
      } else {
        const semicolon = data[i] === 0x3B;
        const nextHead = i + 1;
        if (server && semicolon) {
          // the rest of a server's line is the server's too: write mark into
          // the consumed ';' slot in O(1) with zero copy
          data[nextHead - 1] = mark;
          if (nextHead < tail) {
            this.#tags[nextHead - 1] = this.#tags[nextHead];
          }
          this.#head = nextHead - 1;
        } else if (nextHead === tail) {
          this.#head = 0;
          this.#tail = 0;
        } else {
          this.#head = nextHead;
        }
      }

      runLine(line, source, mark);

      if (this.#wait === true) {
        // skip out while text still remains in buffer, leaving it
        // for next frame
        this.#wait = false;
        break;
      }
    }
  }
}

const cmdBuf = new CommandBuffer();
let _runLine: CbufRunLine | null = null;

/** Registers the default line executor called by `Cbuf_Execute()`. */
export function Cbuf_SetExecutor(fn: CbufRunLine | null): void {
  _runLine = fn;
}

export function Cbuf_Init(): void {
  cmdBuf.init();
}

/**
 * Adds command text at the end of the buffer. source is Icaro's addition: the
 * file the text is from, if any.
 */
export function Cbuf_AddText(text: string, source = "console"): void {
  cmdBuf.addText(text, source);
}

/**
 * Web-only: adds whole lines of text from a remote server (svc_stufftext),
 * each marked so that only SERVER_OK commands and cvars run (Cmd_ServerMayRun).
 */
export function Cbuf_AddServerText(text: string): void {
  cmdBuf.addMarkedText(text, CMD_MARK_SERVER);
}

/**
 * Web-only: Cbuf_AddServerText for a CSQC program's localcmd where the server
 * isn't the player's own: "cmd" runs too (docs/design/csqc-design-2026-12.md).
 */
export function Cbuf_AddUntrustedQCText(text: string): void {
  cmdBuf.addMarkedText(text, CMD_MARK_CSQC);
}

/**
 * Adds command text immediately after the current command and appends a `\n`.
 * source is Icaro's addition, as in Cbuf_AddText. Without one the text is the
 * running command's (an alias's expansion).
 */
export function Cbuf_InsertText(
  text: string,
  source = cmd_state.cmd_text_source,
): void {
  cmdBuf.insertText(text, source);
}

/** Web-only: true when no command text is waiting (host.ts, startup configs) */
export function Cbuf_IsEmpty(): boolean {
  return cmdBuf.isEmpty();
}

/** Causes execution of the remainder of the command buffer to wait a frame. */
export function Cbuf_Wait(): void {
  cmdBuf.wait();
}

export function Cbuf_Execute(runLine: CbufRunLine | null = _runLine): void {
  if (runLine !== null) {
    cmdBuf.execute(runLine);
  }
}
