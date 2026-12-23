// Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c
/**
 * The file builtins of a VM's progs: FRIK_FILE's (`fopen`, `fgets`, `fputs`,
 * `fclose`), Quakespasm-Spiked's `fseek`, `buf_loadfile` and `buf_writefile`
 * and FTEQW's `fsize`, `fread`, `fwrite`, `fexists`, `fremove`, `frename`,
 * `fcopy` and `rmtree`. Reads come from the game's search path; writes go to
 * the settings store (the browser's storage), as
 * writeconfig's files do, one per game directory. A QuakeC path is always
 * under `data/` and can't leave it.
 *
 * A VM's files are its own (`Qcvm.builtinState.files`): handles, their cap and
 * the folder are per VM, and unloading the VM (prClearProgs) saves and closes
 * its files, as `fclose` would.
 *
 * A program that did not come from the player's own files (a downloaded one)
 * is given a folder with `prFilesSetFolder`: it writes only under
 * `data/<folder>/`, and what it keeps there is capped at `PR_FILES_QUOTA`
 * bytes (each file's settings key counts with its text) and
 * `PR_FOLDER_FILES_MAX` files. It reads the same paths as any program, and its own folder first.
 *
 * Deviations from the references:
 * - Written files are text in the settings store (one character a byte), not
 *   files on disk: `fopen` of a file for appending keeps its text, where
 *   Quakespasm-Spiked truncates it.
 * - `fread` and `fwrite` take any pointer the VM has (pointer.ts: a string,
 *   the globals, a `memalloc` block or an edict's fields), checked as
 *   `memcpy` is; a pointer or size outside it is a program error, as in
 *   FTEQW. `fread` may write only a temporary string, as `memcpy` may.
 * - `fseek64` and `fsize64` take and return 64 bits as FTEQW's do; the file
 *   itself is far smaller.
 * - FTEQW's `rmtree` is a stub; here it removes the stored files under a
 *   folder of `data/`.
 * - `fexists` and `fremove` see only the written files, as FTEQW's do in its
 *   writable path.
 * - The references have every file on disk. A page fetches some (sounds, music,
 *   maps, pictures) only when they are asked for, and a builtin can't wait, so
 *   `fopen` and `search_fopen` open such a file and `fsize` gives its size, but
 *   a read gives nothing, with a warning, until the fetch it starts is done.
 *   `buf_loadfile` and `fcopy` fail with the same warning, and work once the
 *   file is here. Opening alone fetches nothing: programs use it to ask
 *   whether a file exists.
 *
 * @module
 */

import { conPrintf, conWarning } from "../../console/print.ts";
import { USER_FILE_PREFIX } from "../../console/console_state.ts";
import {
  comEnsureFile,
  comFindFile,
  comModDirs,
  comUnfetchedSize,
} from "../../fs/game_files.ts";
import { decodeLatin1 } from "../../fs/pak_format.ts";
import {
  storageGetSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  storageSetSetting,
} from "../../platform/ports/storage_port.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../opcodes.ts";
import { pfVarString } from "./core.ts";
import { prRunError } from "../exec.ts";
import { prPtrCheck, prPtrReadChars, prPtrWriteChars } from "../pointer.ts";
import { prStrbufOf, prStrbufPush } from "../string_buffer.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prOnUnload,
  prSetGlobalFloat,
  prSetGlobalInt,
  type Qcvm,
  qcvm,
} from "../progs.ts";
import {
  prGlobalString,
  prSetTempString,
  STRINGTEMP_LENGTH,
} from "../progs_strings.ts";

/**
 * Bytes a program with a folder may keep in it: FTEQW has no such cap, and a
 * downloaded program is the server's, not the player's.
 */
export const PR_FILES_QUOTA = 4 * 1024 * 1024;

/**
 * The size a written file may reach, for every program (one with a folder is
 * held to `PR_FILES_QUOTA` in all as well). Deviation: Quakespasm-Spiked and
 * FTEQW leave it to the disk, and `fseek` past the end then a write, or
 * `fsize` growth, makes a sparse file; here a file is a string in the settings
 * store, so the program's size is refused (with a warning, the file kept as it
 * was) rather than padded with NULs. A seek alone still goes anywhere.
 */
const PR_FILE_MAX = PR_FILES_QUOTA;

/**
 * Files a program with a folder may keep in it, however small. Deviation: the
 * reference has no such cap; here each file is a key in the settings store the
 * player's own config shares, and empty files under long names would fill it.
 */
export const PR_FOLDER_FILES_MAX = 1024;

/**
 * The longest file name (as the program gives it) any program may use.
 * Deviation: Quakespasm-Spiked and FTEQW leave it to the file system; a name
 * here is part of a settings key, which a program has no other bound on.
 */
export const PR_FILE_NAME_MAX = 128;

/** Files a VM may hold open at once (FTEQW's `MAX_QC_FILES`) */
const MAX_FILES = 256;

/** A file the game has, but whose bytes the page has yet to fetch. */
interface LateFile {
  readonly path: string;
  readonly size: number;
  /** A read found no text yet, and the console was told */
  told: boolean;
}

/** An open file: its text, one byte per character. */
export interface QcFile {
  /** Settings key a written file is saved under; null when open for reading */
  readonly key: string | null;
  /** The VM's folder when it was opened, and so its quota; null when it has none */
  readonly folder: Folder | null;
  /** FTEQW's `FRIK_FILE_READNL`: fgets keeps the end of the line */
  readonly keepEnd: boolean;
  /** Set until `data` has the text of a file opened before it was fetched */
  late: LateFile | null;
  data: string;
  /** Next character fgets and fread read, and fputs and fwrite write */
  offset: number;
  /** The quota refused a write, and the player was told */
  refused: boolean;
}

/**
 * What a VM's folder holds, as the quota counts it: each file costs its
 * settings key and its text. Kept as files are written and removed, so a write
 * doesn't list and read the store again. The store is read once, when the
 * folder is set; what changes it elsewhere (another tab) isn't seen.
 */
export interface Folder {
  /** The folder, as `csqc/<hash>` */
  readonly name: string;
  /** The handles of the VM it belongs to, to find the files open in it */
  readonly handles: (QcFile | null)[];
  /** Lower-case `data/<folder>/`, which a key of the folder contains */
  readonly part: string;
  /**
   * Per key, the text length counted: what is stored, or an open file's
   * length if that is more (a file is stored only when closed, so many open
   * files can't each take the whole quota)
   */
  readonly charged: Map<string, number>;
  /** The sum of `charged`, with each key's length */
  used: number;
}

/**
 * A VM's open files and its folder rule (Qcvm.builtinState.files).
 */
export interface QcFiles {
  /** by handle, counting from 1 (QC_FILE_BASE); a closed one is null and reused */
  handles: (QcFile | null)[];
  /** where the VM's progs may write only, `csqc/<hash>`; null for anywhere */
  folder: Folder | null;
}

// the active VM's handles
function prHandles(): (QcFile | null)[] {
  return qcvm.builtinState.files.handles;
}

const FRIK_FILE_READ = 0;
const FRIK_FILE_APPEND = 1;
const FRIK_FILE_WRITE = 2;
const FRIK_FILE_READNL = 3;

/**
 * Limits a VM's progs to writing under `data/<folder>/`, with the quota
 * (`null` lifts it). It is for a program the player did not install.
 */
export function prFilesSetFolder(vm: Qcvm, folder: string | null): void {
  const fs = vm.builtinState.files;
  if (folder === null) {
    fs.folder = null;
    return;
  }
  const state: Folder = {
    name: folder,
    handles: fs.handles,
    part: "data/" + folder.toLowerCase() + "/",
    charged: new Map(),
    used: 0,
  };
  for (const stored of storageListSettingKeys()) {
    if (stored.startsWith(USER_FILE_PREFIX) && stored.includes(state.part)) {
      prCharge(state, stored, storageGetSetting(stored)?.length ?? 0);
    }
  }
  fs.folder = state;
}

/**
 * The names a QuakeC path stands for: `data/<name>`, and `fallback`, the name
 * as given, which is only read and is null for a user's config. Null for a
 * path that is refused. Deviation: a control character, a `.` segment or an
 * empty one is refused too, so one file has one name, and so is a name over
 * `PR_FILE_NAME_MAX`.
 * @see Quakespasm-Spiked Quake/pr_ext.c QC_FixFileName
 */
export function prFixFileName(
  name: string,
): { path: string; fallback: string | null } | null {
  if (
    name === "" || name.length > PR_FILE_NAME_MAX || name.includes(":") ||
    name.includes("\\") ||
    name.startsWith("/") || name.includes("..") || prHasControl(name) ||
    name.split("/").some((part, i, all) =>
      part === "." || (part === "" && i < all.length - 1)
    )
  ) {
    return null;
  }
  const lower = name.toLowerCase();
  const config = (!lower.includes("/") || !lower.startsWith("configs/")) &&
    lower.endsWith(".cfg") && !lower.startsWith("particles/") &&
    !lower.startsWith("huds/") && !lower.startsWith("models/");
  return { path: "data/" + name, fallback: config ? null : name };
}

// Whether a name has a control character
function prHasControl(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 32 || c === 127) return true;
  }
  return false;
}

function prFileKey(dir: string | null, path: string): string {
  const lower = path.toLowerCase();
  return dir === null || dir === "id1" ?
    USER_FILE_PREFIX + lower :
    USER_FILE_PREFIX + dir + "/" + lower;
}

// Where a VM's progs write `name`: the path under data/, in its folder if it
// has one
function prWritePath(vm: Qcvm, name: string): string {
  const folder = vm.builtinState.files.folder;
  return "data/" + (folder === null ? "" : folder.name + "/") + name;
}

// The settings key `name` is written under, in the game directory first
// searched
function prWriteKey(vm: Qcvm, name: string): string {
  return prFileKey(comModDirs()[0]?.name ?? null, prWritePath(vm, name));
}

// The text of a file: in each directory, first searched first, what was
// written there, then the game's own (host.ts hostStoredFile). Only a path
// under data/ has written text.
function prReadFile(path: string, written: boolean): string | null {
  const found = comFindFile(path);
  if (written === true) {
    for (const dir of comModDirs()) {
      const stored = storageGetSetting(prFileKey(dir.name, path));
      if (stored !== null) return stored;
      if (found !== null && found.pathId === dir.pathId) break;
    }
  }
  if (found !== null) {
    return decodeLatin1(found.data.subarray(0, found.size));
  }
  return written === true ? storageGetSetting(prFileKey(null, path)) : null;
}

// What a VM's progs read as `name`: its own folder's file, then data/<name>,
// then the name as given. Null for a refused path or a file that is not there.
function prLoad(vm: Qcvm, name: string, quiet = false): string | null {
  const fixed = prFixFileName(name);
  if (fixed === null) {
    if (quiet === false) conPrintf("qcfopen: Access denied: " + name + "\n");
    return null;
  }
  const folder = vm.builtinState.files.folder;
  const own = folder === null ? null : prReadFile(prWritePath(vm, name), true);
  return own ?? prReadFile(fixed.path, true) ??
    (fixed.fallback === null ? null : prReadFile(fixed.fallback, false));
}

/**
 * The text of a file as a VM's progs read it (its folder's file, then
 * `data/<name>` written or in the search path, then the name as given), or
 * null; a refused name is told to the console.
 */
export function prLoadFile(name: string): string | null {
  return prLoad(qcvm, name);
}

function prLateAt(path: string): LateFile | null {
  const size = comUnfetchedSize(path);
  return size < 0 ? null : { path, size, told: false };
}

// The file prLoad would read as `name` if it were fetched, or null
function prFindLate(name: string): LateFile | null {
  const fixed = prFixFileName(name);
  if (fixed === null) return null;
  return prLateAt(fixed.path) ??
    (fixed.fallback === null ? null : prLateAt(fixed.fallback));
}

// Fetches a late file (once, however often it is asked for), and says that
// there is nothing to read until it is here
function prFetchLate(late: LateFile, builtin: string): void {
  comEnsureFile(late.path).catch(() => {});
  if (late.told) return;
  late.told = true;
  conWarning(
    "%s: %s is still being fetched, try again later\n",
    builtin,
    late.path,
  );
}

// Whether an open file's text is here to read; if not, it is fetched
function prArrived(file: QcFile, builtin: string): boolean {
  const late = file.late;
  if (late === null) return true;
  const found = comUnfetchedSize(late.path) < 0 ? comFindFile(late.path) : null;
  if (found === null) {
    prFetchLate(late, builtin);
    return false;
  }
  file.data = decodeLatin1(found.data.subarray(0, found.size));
  file.late = null;
  return true;
}

// Counts `length` characters of text under `key` in a folder, in place of what
// was counted
function prCharge(folder: Folder, key: string, length: number): void {
  const was = folder.charged.get(key);
  if (was === undefined) folder.used += key.length + length;
  else folder.used += length - was;
  folder.charged.set(key, length);
}

// Whether a file of the folder is open for writing under `key`
function prIsOpen(folder: Folder, key: string): boolean {
  for (const file of folder.handles) {
    if (file !== null && file.folder === folder && file.key === key) {
      return true;
    }
  }
  return false;
}

// Whether the folder could hold the file under `key` at `length`, and the one
// under `without` gone. A file's key counts with its text, and so does a file
// of no text: only so many files, and so many bytes, in all.
function prFits(
  folder: Folder,
  key: string,
  length: number,
  without: string | null = null,
): boolean {
  let used = folder.used;
  let count = folder.charged.size;
  // a file still open under `without` is stored again when it is closed, so
  // moving the stored one frees nothing
  const gone =
    without === null || without === key || prIsOpen(folder, without) ?
      undefined :
      folder.charged.get(without);
  if (gone !== undefined) {
    used -= (without as string).length + gone;
    count--;
  }
  const was = folder.charged.get(key);
  if (was === undefined) {
    if (count >= PR_FOLDER_FILES_MAX) return false;
    used += key.length + length;
  } else if (length > was) {
    used += length - was;
  }
  return used <= PR_FILES_QUOTA;
}

// Counts what the file under `key` is after a change to the store: `stored`
// characters, or null if it is gone. An open file counts at its length if that
// is more.
function prSettle(folder: Folder, key: string, stored: number | null): void {
  let length = stored ?? -1;
  for (const file of folder.handles) {
    if (file !== null && file.folder === folder && file.key === key) {
      length = Math.max(length, file.data.length);
    }
  }
  if (length >= 0) {
    prCharge(folder, key, length);
  } else {
    const was = folder.charged.get(key);
    if (was !== undefined) {
      folder.charged.delete(key);
      folder.used -= key.length + was;
    }
  }
}

function prWriteFile(file: QcFile): void {
  if (file.key === null) return;
  if (storageSetSetting(file.key, file.data) === false) {
    conWarning("PF_fclose: couldn't save " + file.key + "\n");
  } else if (file.folder !== null) {
    prSettle(file.folder, file.key, file.data.length);
  }
}

// the open file of the handle in the first parameter, or null with a warning
function prGetFile(builtin: string): QcFile | null {
  const file = prHandles()[Math.trunc(prGlobalFloat(OFS_PARM0)) - 1] ?? null;
  if (file === null) {
    conWarning(builtin + ": file not open\n");
    return null;
  }
  // Quakespasm-Spiked's "file is from wrong instance" has no case here: the
  // handles are the active VM's own, so another VM's number is just not open
  return file;
}

// Opens a file whose text is known: its handle (counting from 1), or -1
function prNewFile(file: QcFile): number {
  const files = prHandles();
  let handle = -1;
  for (let i = 0; i < files.length; i++) {
    if (files[i] === null) {
      handle = i;
      break;
    }
  }
  if (handle < 0) {
    if (files.length >= MAX_FILES) {
      conWarning("PF_fopen: too many files are open\n");
      return -1;
    }
    handle = files.length;
  }
  files[handle] = file;
  return handle + 1;
}

/**
 * Opens a file of the search path for reading as the active VM's, for
 * `search_fopen`: a handle, or -1.
 */
export function prOpenFound(path: string): number {
  const late = prLateAt(path);
  const found = late === null ? comFindFile(path) : null;
  if (late === null && found === null) return -1;
  return prNewFile({
    key: null,
    folder: null,
    keepEnd: false,
    late,
    data: found === null ?
      "" :
      decodeLatin1(found.data.subarray(0, found.size)),
    offset: 0,
    refused: false,
  });
}

// Counts a written file's length if it is more than what is counted
function prGrow(file: QcFile): void {
  if (file.folder === null || file.key === null) return;
  const counted = file.folder.charged.get(file.key);
  if (counted === undefined || file.data.length > counted) {
    prCharge(file.folder, file.key, file.data.length);
  }
}

// Writes text at the file's offset, growing it: the characters written, or 0
// when the quota says no
function prPut(file: QcFile, text: string, builtin: string): number {
  if (text.length === 0) return 0;
  const end = file.offset + text.length;
  const length = Math.max(file.data.length, end);
  if (
    length > PR_FILE_MAX ||
    file.folder !== null && file.key !== null &&
      !prFits(file.folder, file.key, length)
  ) {
    if (file.refused === false) {
      file.refused = true;
      conWarning(
        builtin + ": the file or the program's folder is full (" +
          PR_FILES_QUOTA + " bytes)\n",
      );
    }
    return 0;
  }
  if (file.offset === file.data.length) {
    file.data += text;
  } else {
    const head = file.data.padEnd(file.offset, "\0").substring(0, file.offset);
    file.data = head + text + file.data.substring(end);
  }
  file.offset = end;
  prGrow(file);
  return text.length;
}

/**
 * float(string filename, float mode, optional float mmapminsize) fopen =
 * #110: a handle, or -1. Modes are 0 read, 1 append, 2 write and FTEQW's 3
 * (read, and fgets keeps the line ends). Deviations: appending keeps the
 * file's text, which Quakespasm-Spiked truncates (it opens with "w+b"), and a
 * file the page has yet to fetch opens with nothing to read yet.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fopen
 */
export function pfFopen(): void {
  const name = prGlobalString(OFS_PARM0);
  const mode = Math.trunc(prGlobalFloat(OFS_PARM1));
  prSetGlobalFloat(OFS_RETURN, -1);

  const fixed = prFixFileName(name);
  if (fixed === null) {
    conPrintf("qcfopen: Access denied: " + name + "\n");
    return;
  }

  let file: QcFile;
  if (mode === FRIK_FILE_READ || mode === FRIK_FILE_READNL) {
    const data = prLoad(qcvm, name, true);
    const late = data === null ? prFindLate(name) : null;
    if (data === null && late === null) return;
    file = {
      key: null,
      folder: null,
      keepEnd: mode === FRIK_FILE_READNL,
      late,
      data: data ?? "",
      offset: 0,
      refused: false,
    };
  } else if (mode === FRIK_FILE_APPEND || mode === FRIK_FILE_WRITE) {
    const key = prWriteKey(qcvm, name);
    const data = mode === FRIK_FILE_APPEND ? storageGetSetting(key) ?? "" : "";
    file = {
      key,
      folder: qcvm.builtinState.files.folder,
      keepEnd: false,
      late: null,
      data,
      offset: data.length,
      refused: false,
    };
    if (
      file.folder !== null && !prFits(file.folder, key, data.length)
    ) {
      conWarning("PF_fopen: the program's folder is full\n");
      return;
    }
  } else {
    conWarning("PF_fopen: unsupported mode: " + mode + "\n");
    return;
  }

  // the handle first: with none left, a stored file is left as it is
  const handle = prNewFile(file);
  if (handle < 0) return;
  prWriteFile(file); // a written file exists from now, as fopen makes it
  prSetGlobalFloat(OFS_RETURN, handle);
}

/**
 * string(float handle) fgets = #112: the next line without its end (with it
 * for a file opened with mode 3), cut to a temp string, or the null string at
 * the end of the file
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fgets
 */
export function pfFgets(): void {
  prSetGlobalInt(OFS_RETURN, 0);
  const file = prGetFile("PF_fgets");
  if (file === null) return;
  if (file.key !== null) {
    conWarning("PF_fgets: file not open for reading\n");
    return;
  }
  if (!prArrived(file, "PF_fgets")) return;
  const { data, offset } = file;
  if (offset >= data.length) return;
  let end = data.indexOf("\n", offset);
  if (end < 0) end = data.length;
  file.offset = end + 1;
  let line = data.substring(
    offset,
    Math.min(file.keepEnd ? end + 1 : end, offset + STRINGTEMP_LENGTH),
  );
  if (!file.keepEnd && line.endsWith("\r")) line = line.slice(0, -1);
  prSetGlobalInt(OFS_RETURN, prSetTempString(line));
}

/**
 * void(float handle, string s, ...) fputs = #113
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fputs
 */
export function pfFputs(): void {
  const file = prGetFile("PF_fputs");
  const text = pfVarString(1);
  if (file === null) return;
  if (file.key === null) {
    conWarning("PF_fputs: file not open for writing\n");
    return;
  }
  // as fputs, up to the first NUL
  const nul = text.indexOf("\0");
  prPut(file, nul < 0 ? text : text.substring(0, nul), "PF_fputs");
}

/**
 * void(float handle) fclose = #111: a written file is saved now
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fclose
 */
export function pfFclose(): void {
  const file = prGetFile("PF_fclose");
  if (file === null) return;
  prWriteFile(file);
  prHandles()[Math.trunc(prGlobalFloat(OFS_PARM0)) - 1] = null;
}

// Sets a 64-bit return, as FTEQW's G_INT64: the low word, then the high
function prSetReturn64(value: number): void {
  qcvm.prGlobalsInt[OFS_RETURN] = value | 0;
  qcvm.prGlobalsInt[OFS_RETURN + 1] = value < 0 ? -1 : 0;
}

// The file position or size a 64-bit parameter holds, from its low word
function prParm64(parm: number): number {
  const low = qcvm.prGlobalsInt[parm] >>> 0;
  const high = qcvm.prGlobalsInt[parm + 1];
  return high < 0 ? -1 : high > 0 ? Number.MAX_SAFE_INTEGER : low;
}

// fseek's work, for the 32-bit and 64-bit forms: the position before, and
// moves to `to` when it is not null
function prSeek(file: QcFile, to: number | null): number {
  const was = file.offset;
  if (to !== null && to >= 0) file.offset = to;
  return was;
}

/**
 * int(float handle, optional int newoffset) fseek = #0 ("ftell" is the same
 * call without the offset): the position the file was at, moved to the new
 * one if given (a negative one is ignored, as FTEQW does)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fseek
 */
export function pfFseek(): void {
  prSetGlobalInt(OFS_RETURN, 0);
  const file = prGetFile("PF_fseek");
  if (file === null) return;
  prSetGlobalInt(
    OFS_RETURN,
    prSeek(file, qcvm.prArgc > 1 ? prGlobalInt(OFS_PARM1) : null),
  );
}

/**
 * int64(float handle, optional int64 newoffset) fseek64
 * @see FTEQW engine/common/pr_bgcmd.c PF_fseek64
 */
export function pfFseek64(): void {
  prSetReturn64(-1);
  const file = prGetFile("PF_fseek");
  if (file === null) return;
  prSetReturn64(prSeek(file, qcvm.prArgc > 1 ? prParm64(OFS_PARM1) : null));
}

// fsize's work: the size before; a size to change it to, for a written file,
// cuts or pads it with NULs
function prSize(file: QcFile, to: number | null): number {
  const was = file.late !== null ? file.late.size : file.data.length;
  if (to === null || to < 0) return was;
  if (file.key === null) {
    conWarning("PF_fsize: a file open for reading can't change size\n");
    return was;
  }
  if (
    to > PR_FILE_MAX ||
    file.folder !== null && !prFits(file.folder, file.key, to)
  ) {
    conWarning("PF_fsize: the file or the program's folder is full\n");
    return was;
  }
  file.data = to <= was ?
    file.data.substring(0, to) :
    file.data.padEnd(to, "\0");
  prGrow(file);
  return was;
}

/**
 * int(float handle, optional int newsize) fsize: the size the file was, and
 * the new size to cut or pad a written file to
 * @see FTEQW engine/common/pr_bgcmd.c PF_fsize32
 */
export function pfFsize(): void {
  prSetGlobalInt(OFS_RETURN, -1);
  const file = prGetFile("PF_fsize");
  if (file === null) return;
  prSetGlobalInt(
    OFS_RETURN,
    prSize(file, qcvm.prArgc > 1 ? prGlobalInt(OFS_PARM1) : null),
  );
}

/**
 * int64(float handle, optional int64 newsize) fsize64
 * @see FTEQW engine/common/pr_bgcmd.c PF_fsize64
 */
export function pfFsize64(): void {
  prSetReturn64(-1);
  const file = prGetFile("PF_fsize");
  if (file === null) return;
  prSetReturn64(prSize(file, qcvm.prArgc > 1 ? prParm64(OFS_PARM1) : null));
}

/**
 * int(float handle, __variant *buffer, int size, optional int dstoffset)
 * fread = #0: reads up to size bytes into the program's memory, and returns
 * how many
 * @see FTEQW engine/common/pr_bgcmd.c PF_fread
 */
export function pfFread(): void {
  prSetGlobalInt(OFS_RETURN, 0);
  const file = prGetFile("PF_fread");
  if (file === null) return;
  const size = prGlobalInt(OFS_PARM2);
  const at = (prGlobalInt(OFS_PARM1) +
    (qcvm.prArgc > 3 ? prGlobalInt(OFS_PARM3) : 0)) | 0;
  if (size < 0) prRunError("PF_fread: invalid size " + size);
  prPtrCheck(at, size, true);
  if (file.key !== null) {
    conWarning("PF_fread: file not opened for reading\n");
    return;
  }
  if (!prArrived(file, "PF_fread")) return;
  const count = Math.max(0, Math.min(size, file.data.length - file.offset));
  prPtrWriteChars(at, file.data, file.offset, count);
  file.offset += count;
  prSetGlobalInt(OFS_RETURN, count);
}

/**
 * int(float handle, __variant *buffer, int size, optional int srcoffset)
 * fwrite = #0: writes size bytes of the program's memory, and returns how
 * many it wrote
 * @see FTEQW engine/common/pr_bgcmd.c PF_fwrite
 */
export function pfFwrite(): void {
  prSetGlobalInt(OFS_RETURN, 0);
  const file = prGetFile("PF_fwrite");
  if (file === null) return;
  const size = prGlobalInt(OFS_PARM2);
  const at = (prGlobalInt(OFS_PARM1) +
    (qcvm.prArgc > 3 ? prGlobalInt(OFS_PARM3) : 0)) | 0;
  if (size < 0) prRunError("PF_fwrite: invalid size " + size);
  prPtrCheck(at, size, false);
  if (file.key === null) {
    conWarning("PF_fwrite: file not open for writing\n");
    return;
  }
  prSetGlobalInt(
    OFS_RETURN,
    prPut(file, prPtrReadChars(at, size), "PF_fwrite"),
  );
}

/**
 * float(string filename, float bufhandle) buf_loadfile = #535: appends the
 * file's lines to a string buffer
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_loadfile
 */
export function pfBufLoadfile(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
  const buf = prStrbufOf(prGlobalFloat(OFS_PARM1));
  if (buf === null) return;
  const name = prGlobalString(OFS_PARM0);
  const text = prLoad(qcvm, name);
  if (text === null) {
    const late = prFindLate(name);
    if (late !== null) prFetchLate(late, "PF_buf_loadfile");
    return;
  }
  // as the reference, a file that ends with a line end ends with an empty line
  for (const line of text.split("\n")) {
    if (!prStrbufPush(buf, line)) return;
  }
  prSetGlobalFloat(OFS_RETURN, 1);
}

/**
 * float(float filehandle, float bufhandle, optional float startpos, optional
 * float numstrings) buf_writefile = #536: writes a string buffer's strings,
 * each with a line end. Deviation: 0 when the quota refused a line (the lines
 * before it are written, and the rest is dropped); the reference always
 * returns 1.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_writefile
 */
export function pfBufWritefile(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
  const file = prHandles()[Math.trunc(prGlobalFloat(OFS_PARM0)) - 1] ?? null;
  const buf = prStrbufOf(prGlobalFloat(OFS_PARM1));
  if (buf === null || file === null) return;
  if (file.key === null) {
    conWarning("buf_writefile: file not open for writing\n");
    return;
  }
  let idx = qcvm.prArgc >= 3 ?
    Math.max(0, Math.trunc(prGlobalFloat(OFS_PARM2))) :
    0;
  let end = qcvm.prArgc >= 4 ?
    idx + Math.trunc(prGlobalFloat(OFS_PARM3)) :
    buf.length - idx;
  idx = Math.min(idx, buf.length);
  end = Math.min(end, buf.length);
  for (; idx < end; idx++) {
    const line = buf[idx];
    if (line !== null && prPut(file, line + "\n", "buf_writefile") === 0) {
      return;
    }
  }
  prSetGlobalFloat(OFS_RETURN, 1);
}

// The write names of two QuakeC paths, or null: for frename and fcopy
function prFixPair(from: string, to: string): [string, string] | null {
  return prFixFileName(from) === null || prFixFileName(to) === null ?
    null :
    [from, to];
}

/**
 * float(string fname) fexists = #653: whether the file is among the ones the
 * progs wrote
 * @see FTEQW engine/common/pr_bgcmd.c PF_fexists
 */
export function pfFexists(): void {
  const name = prGlobalString(OFS_PARM0);
  prSetGlobalFloat(
    OFS_RETURN,
    prFixFileName(name) !== null &&
      storageGetSetting(prWriteKey(qcvm, name)) !== null ?
      1 :
      0,
  );
}

/**
 * float(string fname) fremove = #652: deletes a written file; 0 on success,
 * -1 for a refused path and -5 when there is no such file
 * @see FTEQW engine/common/pr_bgcmd.c PF_fremove
 */
export function pfFremove(): void {
  const name = prGlobalString(OFS_PARM0);
  if (prFixFileName(name) === null) {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  const key = prWriteKey(qcvm, name);
  if (storageGetSetting(key) === null) {
    prSetGlobalFloat(OFS_RETURN, -5);
    return;
  }
  storageRemoveSetting(key);
  const folder = qcvm.builtinState.files.folder;
  if (folder !== null) prSettle(folder, key, null);
  prSetGlobalFloat(OFS_RETURN, 0);
}

/**
 * float(string src, string dst) frename = #651: moves a written file; 0 on
 * success, -1 for a refused path and -5 when it can't
 * @see FTEQW engine/common/pr_bgcmd.c PF_frename
 */
export function pfFrename(): void {
  const pair = prFixPair(prGlobalString(OFS_PARM0), prGlobalString(OFS_PARM1));
  if (pair === null) {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  const from = prWriteKey(qcvm, pair[0]);
  const to = prWriteKey(qcvm, pair[1]);
  const text = storageGetSetting(from);
  if (text === null) {
    prSetGlobalFloat(OFS_RETURN, -5);
    return;
  }
  if (from !== to) {
    const folder = qcvm.builtinState.files.folder;
    if (folder !== null && !prFits(folder, to, text.length, from)) {
      prSetGlobalFloat(OFS_RETURN, -5);
      return;
    }
    if (storageSetSetting(to, text) === false) {
      prSetGlobalFloat(OFS_RETURN, -5);
      return;
    }
    storageRemoveSetting(from);
    if (folder !== null) {
      prSettle(folder, from, null);
      prSettle(folder, to, text.length);
    }
  }
  prSetGlobalFloat(OFS_RETURN, 0);
}

/**
 * float(string src, string dst) fcopy = #650: reads a file as fopen does and
 * writes it as fopen for writing does; 0 on success, -1 for a refused path
 * or no such file, -2 when the copy can't be saved
 * @see FTEQW engine/common/pr_bgcmd.c PF_fcopy
 */
export function pfFcopy(): void {
  const pair = prFixPair(prGlobalString(OFS_PARM0), prGlobalString(OFS_PARM1));
  const text = pair === null ? null : prLoad(qcvm, pair[0], true);
  if (pair === null || text === null) {
    const late = pair === null ? null : prFindLate(pair[0]);
    if (late !== null) prFetchLate(late, "PF_fcopy");
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  const to = prWriteKey(qcvm, pair[1]);
  const folder = qcvm.builtinState.files.folder;
  if (
    text.length > PR_FILE_MAX ||
    (folder !== null && !prFits(folder, to, text.length)) ||
    storageSetSetting(to, text) === false
  ) {
    prSetGlobalFloat(OFS_RETURN, -2);
    return;
  }
  if (folder !== null) prSettle(folder, to, text.length);
  prSetGlobalFloat(OFS_RETURN, 0);
}

/**
 * float(string path) rmtree = #654: removes the written files under a folder
 * of data/ (and the file of that name); 0 if any was, else -5, and -1 for a
 * refused path. Never the whole of data/, or of a program's folder.
 * @see FTEQW engine/common/pr_bgcmd.c PF_rmtree
 */
export function pfRmtree(): void {
  const name = prGlobalString(OFS_PARM0).replace(/\/+$/, "");
  if (name === "" || prFixFileName(name) === null) {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  const key = prWriteKey(qcvm, name);
  const folder = qcvm.builtinState.files.folder;
  let removed = false;
  for (const stored of storageListSettingKeys()) {
    if (stored === key || stored.startsWith(key + "/")) {
      storageRemoveSetting(stored);
      if (folder !== null) prSettle(folder, stored, null);
      removed = true;
    }
  }
  prSetGlobalFloat(OFS_RETURN, removed ? 0 : -5);
}

/**
 * Closes what a VM's progs left open, saving written files: when the VM
 * unloads (prClearProgs), for a new progs, a server shutting down or an error.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_frikfile_shutdown
 */
function prCloseFiles(vm: Qcvm): void {
  const files = vm.builtinState.files.handles;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file === null) continue;
    prWriteFile(file);
    files[i] = null;
  }
  files.length = 0;
}

prOnUnload(prCloseFiles);
