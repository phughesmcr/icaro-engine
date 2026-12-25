/**
 * Command buffer (`Cbuf_*`): queues, inserts, trust-tags, and executes console
 * command lines, including web-only trust marks for remote `svc_stufftext` and
 * untrusted CSQC `localcmd` chunks.
 *
 * Origin: WinQuake/cmd.c; QuakeSpasm Quake/cmd.c; Ironwail Quake/cmd.c
 *
 * @module
 */

import { conPrintf } from "./print.ts";

// Space for commands and script files. id's 8192; QuakeSpasm/Ironwail (Spike)
// raise it for large configs full of comments.
const CBUF_SIZE = 1 << 18;

// Initial ring capacity (power of two) for the chunk deque.
const INITIAL_RING_CAPACITY = 16;

// Deviation (web-only, no C equivalent): text a remote server stuffs into the
// client (svc_stufftext) is untrusted. In id's C it went straight to
// cbufAddText and could run anything: bind keys, write the config, connect
// elsewhere. cbufAddServerText marks each of its commands with CMD_MARK_SERVER,
// cbufExecute carries the mark to every ';'-separated command of the line,
// and cmdExecuteString runs a marked command only if cmdServerMayRun allows
// it (the SERVER_OK flag). Text the player's own local server stuffs is not
// marked and runs as in C (stufftext.ts clParseStuffText decides); a localcmd
// line that server hands to the page is marked (server_worker_link.ts).

/** Web-only trust mark for local player, config, and local-server commands. */
export const CMD_MARK_NONE = 0 as const;

/** Web-only trust mark for remote `svc_stufftext` commands (restricted to `SERVER_OK`). */
export const CMD_MARK_SERVER = 1 as const;

/**
 * Web-only trust mark for an untrusted CSQC program's `localcmd` on a remote
 * server (`program.ts`), which allows `SERVER_OK` commands plus `cmd`.
 */
export const CMD_MARK_CSQC = 2 as const;

/** Trust tag carried on each queued command buffer chunk. */
export type CbufMark =
  | typeof CMD_MARK_NONE
  | typeof CMD_MARK_SERVER
  | typeof CMD_MARK_CSQC;

/** Callback invoked by `CommandBuffer.execute` for each extracted command line. */
export type CbufRunLine = (
  line: string,
  source: string,
  mark: CbufMark,
) => void;

interface CbufChunk {
  text: string;
  offset: number;
  source: string;
  mark: CbufMark;
}

/**
 * String-chunk deque command buffer (WinQuake `cmd.c` `Cbuf_*`). Stores pending
 * chunks in a circular ring so `addText` (back), `insertText` (front), and
 * `execute` (front) are all amortized O(1) while preserving each chunk's exec
 * source and trust mark without in-band control bytes or a 256-source cap.
 * Instantiable for isolated testing; `cmdState` holds the live instance.
 */
export class CommandBuffer {
  #ring: (CbufChunk | undefined)[] = new Array(INITIAL_RING_CAPACITY);
  #head = 0;
  #count = 0;
  #size = 0;
  #wait = false;
  readonly #maxsize: number;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;

  /** Creates a command buffer capped at `maxsize` characters (defaults to 256 KiB). */
  constructor(
    maxsize = CBUF_SIZE,
    printf: (fmt: string, ...args: unknown[]) => void = conPrintf,
  ) {
    this.#maxsize = maxsize;
    this.#printf = printf;
  }

  /** Maximum total character length accepted before reporting overflow. */
  get maxsize(): number {
    return this.#maxsize;
  }

  /** Total number of queued characters currently buffered. */
  get length(): number {
    return this.#size;
  }

  /** Returns true when no command text is currently queued. */
  isEmpty(): boolean {
    return this.#size === 0;
  }

  /** Resets the buffer queue and wait state. */
  init(): void {
    this.#ring.fill(undefined);
    this.#head = 0;
    this.#count = 0;
    this.#size = 0;
    this.#wait = false;
  }

  /** Web-only: drops the text `source` queued that hasn't run yet. */
  dropSource(source: string): void {
    for (let left = this.#count; left > 0; left--) {
      const chunk = this.#peekFront();
      this.#shiftFront();
      if (chunk.source === source) {
        this.#size -= chunk.text.length - chunk.offset;
      } else {
        this.#pushBack(chunk);
      }
    }
  }

  /** Defers remaining buffered commands until the next execute call. */
  wait(): void {
    this.#wait = true;
  }

  #at(index: number): CbufChunk {
    const chunk = this.#ring[(this.#head + index) & (this.#ring.length - 1)];
    if (chunk === undefined) {
      throw new Error("CommandBuffer: missing ring chunk");
    }
    return chunk;
  }

  #peekFront(): CbufChunk {
    const chunk = this.#ring[this.#head];
    if (chunk === undefined) {
      throw new Error("CommandBuffer: ring is empty");
    }
    return chunk;
  }

  #peekBack(): CbufChunk {
    const chunk = this.#ring[
      (this.#head + this.#count - 1) & (this.#ring.length - 1)
    ];
    if (chunk === undefined) {
      throw new Error("CommandBuffer: ring is empty");
    }
    return chunk;
  }

  #grow(): void {
    const oldCap = this.#ring.length;
    const oldMask = oldCap - 1;
    const next: (CbufChunk | undefined)[] = new Array(oldCap * 2);
    for (let i = 0; i < this.#count; i++) {
      next[i] = this.#ring[(this.#head + i) & oldMask];
    }
    this.#ring = next;
    this.#head = 0;
  }

  #pushBack(chunk: CbufChunk): void {
    if (this.#count === this.#ring.length) {
      this.#grow();
    }
    const idx = (this.#head + this.#count) & (this.#ring.length - 1);
    this.#ring[idx] = chunk;
    this.#count++;
  }

  #pushFront(chunk: CbufChunk): void {
    if (this.#count === this.#ring.length) {
      this.#grow();
    }
    this.#head = (this.#head - 1) & (this.#ring.length - 1);
    this.#ring[this.#head] = chunk;
    this.#count++;
  }

  #shiftFront(): void {
    this.#ring[this.#head] = undefined;
    this.#head = (this.#head + 1) & (this.#ring.length - 1);
    this.#count--;
  }

  /**
   * Adds command text at the end of the buffer. A `mark` other than
   * `CMD_MARK_NONE` is for text queued while an untrusted line runs: it goes
   * through `addMarkedText`, so it keeps that line's trust.
   */
  addText(
    text: string,
    source = "console",
    mark: CbufMark = CMD_MARK_NONE,
  ): void {
    if (mark !== CMD_MARK_NONE) {
      this.addMarkedText(text, mark, source);
      return;
    }
    if (this.#size + text.length >= this.#maxsize) {
      this.#printf("Cbuf_AddText: overflow\n");
      return;
    }

    if (text.length === 0) return;

    this.#pushBack({ text, offset: 0, source, mark: CMD_MARK_NONE });
    this.#size += text.length;
  }

  /**
   * Web-only: appends untrusted lines from a remote server or CSQC program,
   * tagged with `mark`. Inserts a separating `\n` if prior buffered text did
   * not end with one so an unterminated local command cannot swallow server
   * text as arguments.
   */
  addMarkedText(text: string, mark: CbufMark, source = "console"): void {
    let needLeadingNl = false;
    if (this.#count > 0) {
      const last = this.#peekBack();
      needLeadingNl = last.text.charCodeAt(last.text.length - 1) !== 0x0A;
    }

    const totalLen = (needLeadingNl ? 1 : 0) + text.length;
    if (this.#size + totalLen >= this.#maxsize) {
      this.#printf("Cbuf_AddText: overflow\n");
      return;
    }

    if (totalLen === 0) return;

    if (needLeadingNl) {
      this.#pushBack({
        text: "\n",
        offset: 0,
        source: "console",
        mark: CMD_MARK_NONE,
      });
      this.#size += 1;
    }

    if (text.length > 0) {
      this.#pushBack({ text, offset: 0, source, mark });
      this.#size += text.length;
    }
  }

  /**
   * Adds command text immediately after the current command and appends a `\n`
   * (QuakeSpasm) so a script without a trailing newline cannot merge into the
   * next queued command. `mark` is the trust of the running line when it is
   * untrusted, so the inserted text keeps it.
   */
  insertText(
    text: string,
    source = "console",
    mark: CbufMark = CMD_MARK_NONE,
  ): void {
    const needed = text.length + 1;
    if (this.#size + needed >= this.#maxsize) {
      this.#printf("Cbuf_InsertText: overflow\n");
      return;
    }

    this.#pushFront({
      text: `${text}\n`,
      offset: 0,
      source,
      mark,
    });
    this.#size += needed;
  }

  /** Executes queued command lines until empty or `wait()` is called. */
  execute(runLine: CbufRunLine): void {
    while (this.#count > 0) {
      // Find a \n or ; line break across chunk boundaries.
      // Ironwail: a ; after a // comment doesn't end the line. Deviation:
      // Ironwail takes any //; here it must be outside quotes and start a
      // token, where comParse sees a comment, so an unquoted
      // "connect wts://host/x; cmd" still splits.
      const first = this.#peekFront();
      const source = first.source;
      const mark = first.mark;

      let quotes = 0;
      let comment = false;
      let prevCh = -1;
      // inside a \"..." token (argescape's form), opened by a \" anywhere
      // outside quotes and comments, as FTEQW's Cbuf_ExecuteLevel does, so
      // strings joined without a space stay one command: a \ escapes the next
      // character, and only a plain " ends it
      let cstr = false;
      let cstrSkip = false;
      let breakChar = 0; // 0 = end of buffer, 0x0A = '\n', 0x3B = ';'
      let endChunkIdx = this.#count - 1;
      let endOffset = this.#at(endChunkIdx).text.length;

      scan: for (let chunkIdx = 0; chunkIdx < this.#count; chunkIdx++) {
        const chunk = this.#at(chunkIdx);
        const text = chunk.text;
        const len = text.length;
        for (let i = chunk.offset; i < len; i++) {
          const ch = text.charCodeAt(i);
          if (cstr && ch !== 0x0A) {
            if (cstrSkip) cstrSkip = false;
            else if (ch === 0x5C) cstrSkip = true;
            else if (ch === 0x22) cstr = false;
            prevCh = ch;
            continue;
          }
          if (
            ch === 0x5C && (quotes & 1) === 0 && comment === false &&
            (i + 1 < len ?
                text.charCodeAt(i + 1) :
                chunkIdx + 1 < this.#count ?
                this.#at(chunkIdx + 1).text.charCodeAt(
                  this.#at(chunkIdx + 1).offset,
                ) :
                -1) === 0x22
          ) {
            cstr = true;
            cstrSkip = true; // the " that follows opens it, and isn't counted
            prevCh = ch;
            continue;
          }
          if (ch === 0x22) { // '"'
            quotes++;
          }
          if (
            (quotes & 1) === 0 && ch === 0x2F && // '/'
            (prevCh === -1 || prevCh <= 32)
          ) {
            const nextCh = i + 1 < len ?
              text.charCodeAt(i + 1) :
              chunkIdx + 1 < this.#count ?
              this.#at(chunkIdx + 1).text.charCodeAt(
                this.#at(chunkIdx + 1).offset,
              ) :
              -1;
            if (nextCh === 0x2F) {
              comment = true;
            }
          }
          if ((quotes & 1) === 0 && comment === false && ch === 0x3B) { // ';'
            breakChar = 0x3B;
            endChunkIdx = chunkIdx;
            endOffset = i;
            break scan;
          }
          if (ch === 0x0A) { // '\n'
            breakChar = 0x0A;
            endChunkIdx = chunkIdx;
            endOffset = i;
            break scan;
          }
          prevCh = ch;
        }
      }

      // Extract the logical line and advance the deque before running it
      let line: string;
      if (endChunkIdx === 0) {
        line = first.text.slice(first.offset, endOffset);
        const nextOffset = breakChar !== 0 ? endOffset + 1 : endOffset;
        this.#size -= nextOffset - first.offset;
        if (nextOffset >= first.text.length) {
          this.#shiftFront();
        } else {
          first.offset = nextOffset;
        }
      } else {
        const parts: string[] = [];
        for (let c = 0; c < endChunkIdx; c++) {
          const chunk = this.#peekFront();
          parts.push(
            chunk.offset === 0 ? chunk.text : chunk.text.slice(chunk.offset),
          );
          this.#size -= chunk.text.length - chunk.offset;
          this.#shiftFront();
        }
        const last = this.#peekFront();
        parts.push(last.text.slice(last.offset, endOffset));
        const nextOffset = breakChar !== 0 ? endOffset + 1 : endOffset;
        this.#size -= nextOffset - last.offset;
        if (nextOffset >= last.text.length) {
          this.#shiftFront();
        } else {
          last.offset = nextOffset;
        }
        line = parts.join("");
      }

      // If a marked line split on ';', carry the mark to the remainder of the
      // same logical line (up to '\n') even if the ';' landed in an unmarked chunk
      if (mark !== CMD_MARK_NONE && breakChar === 0x3B && this.#count > 0) {
        const next = this.#peekFront();
        if (next.mark !== mark) {
          const nl = next.text.indexOf("\n", next.offset);
          if (nl === -1 || nl + 1 === next.text.length) {
            next.mark = mark;
          } else {
            const prefix = next.text.slice(next.offset, nl + 1);
            next.offset = nl + 1;
            this.#pushFront({
              text: prefix,
              offset: 0,
              source: next.source,
              mark,
            });
          }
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
