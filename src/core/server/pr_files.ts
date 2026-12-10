// Origin: Quakespasm-Spiked Quake/pr_ext.c
/**
 * FRIK_FILE's file builtins for the server's progs. Reads come from the game's
 * search path; writes go to the settings store (the browser's storage or the
 * desktop's data folder), as writeconfig's files do, one per game directory.
 * A QuakeC path is always under `data/` and can't leave it.
 *
 * @module
 */

import { Con_Printf, Con_Warning } from "../common/common.ts";
import { USER_FILE_PREFIX } from "../console/console_host.ts";
import { COM_FindFile, COM_ModDirs } from "../pak/pak.ts";
import {
  Storage_GetSetting,
  Storage_SetSetting,
} from "../../platform/ports/storage_port.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../progs/pr_comp.ts";
import { PF_VarString } from "../progs/pr_builtins.ts";
import {
  G_FLOAT,
  G_FLOAT_SET,
  G_INT_SET,
  G_STRING,
  PR_SetTempString,
  STRINGTEMP_LENGTH,
} from "../progs/progs.ts";

/** An open file: its text, one byte per character. */
interface qc_file_t {
  /** Settings key a written file is saved under; null when open for reading */
  readonly key: string | null;
  data: string;
  /** Next character fgets reads */
  offset: number;
}

// handles count from 1 (QC_FILE_BASE); a closed one is null and reused
const files: (qc_file_t | null)[] = [];

const FRIK_FILE_READ = 0;
const FRIK_FILE_APPEND = 1;
const FRIK_FILE_WRITE = 2;

/**
 * The names a QuakeC path stands for: `data/<name>`, and `fallback`, the name
 * as given, which is only read and is null for a user's config. Null for a
 * path that is refused.
 * @see Quakespasm-Spiked Quake/pr_ext.c QC_FixFileName
 */
export function PR_FixFileName(
  name: string,
): { path: string; fallback: string | null } | null {
  if (
    name === "" || name.includes(":") || name.includes("\\") ||
    name.startsWith("/") || name.includes("..")
  ) {
    return null;
  }
  const lower = name.toLowerCase();
  const config = (!lower.includes("/") || !lower.startsWith("configs/")) &&
    lower.endsWith(".cfg") && !lower.startsWith("particles/") &&
    !lower.startsWith("huds/") && !lower.startsWith("models/");
  return { path: "data/" + name, fallback: config ? null : name };
}

function PR_FileKey(dir: string | null, path: string): string {
  const lower = path.toLowerCase();
  return dir === null || dir === "id1" ?
    USER_FILE_PREFIX + lower :
    USER_FILE_PREFIX + dir + "/" + lower;
}

// The text of a file: in each directory, first searched first, what was
// written there, then the game's own (host.ts Host_StoredFile). Only a path
// under data/ has written text.
function PR_ReadFile(path: string, written: boolean): string | null {
  const found = COM_FindFile(path);
  if (written === true) {
    for (const dir of COM_ModDirs()) {
      const stored = Storage_GetSetting(PR_FileKey(dir.name, path));
      if (stored !== null) return stored;
      if (found !== null && found.path_id === dir.path_id) break;
    }
  }
  if (found !== null) {
    let text = "";
    for (let i = 0; i < found.size; i++) {
      text += String.fromCharCode(found.data[i]);
    }
    return text;
  }
  return written === true ? Storage_GetSetting(PR_FileKey(null, path)) : null;
}

function PR_WriteFile(file: qc_file_t): void {
  if (file.key === null) return;
  if (Storage_SetSetting(file.key, file.data) === false) {
    Con_Warning("PF_fclose: couldn't save " + file.key + "\n");
  }
}

// the open file of the handle in the first parameter, or null with a warning
function PR_GetFile(builtin: string): qc_file_t | null {
  const file = files[Math.trunc(G_FLOAT(OFS_PARM0)) - 1] ?? null;
  if (file === null) Con_Warning(builtin + ": file not open\n");
  return file;
}

/**
 * float(string filename, float mode) fopen = #110: a handle, or -1. Modes are
 * 0 read, 1 append and 2 write. Deviation: appending keeps the file's text,
 * which Quakespasm-Spiked truncates (it opens with "w+b").
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fopen
 */
export function PF_fopen(): void {
  const name = G_STRING(OFS_PARM0);
  const mode = Math.trunc(G_FLOAT(OFS_PARM1));
  G_FLOAT_SET(OFS_RETURN, -1);

  const fixed = PR_FixFileName(name);
  if (fixed === null) {
    Con_Printf("qcfopen: Access denied: " + name + "\n");
    return;
  }

  let file: qc_file_t;
  if (mode === FRIK_FILE_READ) {
    const data = PR_ReadFile(fixed.path, true) ??
      (fixed.fallback === null ? null : PR_ReadFile(fixed.fallback, false));
    if (data === null) return;
    file = { key: null, data, offset: 0 };
  } else if (mode === FRIK_FILE_APPEND || mode === FRIK_FILE_WRITE) {
    const key = PR_FileKey(COM_ModDirs()[0]?.name ?? null, fixed.path);
    const data = mode === FRIK_FILE_APPEND ? Storage_GetSetting(key) ?? "" : "";
    file = { key, data, offset: 0 };
    PR_WriteFile(file); // the file exists from now, as fopen makes it
  } else {
    Con_Warning("PF_fopen: unsupported mode: " + mode + "\n");
    return;
  }

  let handle = files.indexOf(null);
  if (handle < 0) handle = files.length;
  files[handle] = file;
  G_FLOAT_SET(OFS_RETURN, handle + 1);
}

/**
 * string(float handle) fgets = #112: the next line without its end, cut to a
 * temp string, or the null string at the end of the file
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fgets
 */
export function PF_fgets(): void {
  G_INT_SET(OFS_RETURN, 0);
  const file = PR_GetFile("PF_fgets");
  if (file === null) return;
  if (file.key !== null) {
    Con_Warning("PF_fgets: file not open for reading\n");
    return;
  }
  const { data, offset } = file;
  if (offset >= data.length) return;
  let end = data.indexOf("\n", offset);
  if (end < 0) end = data.length;
  file.offset = end + 1;
  let line = data.substring(offset, Math.min(end, offset + STRINGTEMP_LENGTH));
  if (line.endsWith("\r")) line = line.slice(0, -1);
  G_INT_SET(OFS_RETURN, PR_SetTempString(line));
}

/**
 * void(float handle, string s, ...) fputs = #113
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fputs
 */
export function PF_fputs(): void {
  const file = PR_GetFile("PF_fputs");
  const text = PF_VarString(1);
  if (file === null) return;
  if (file.key === null) {
    Con_Warning("PF_fputs: file not open for writing\n");
    return;
  }
  // as fputs, up to the first NUL
  const nul = text.indexOf("\0");
  file.data += nul < 0 ? text : text.substring(0, nul);
}

/**
 * void(float handle) fclose = #111: a written file is saved now
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_fclose
 */
export function PF_fclose(): void {
  const file = PR_GetFile("PF_fclose");
  if (file === null) return;
  PR_WriteFile(file);
  files[Math.trunc(G_FLOAT(OFS_PARM0)) - 1] = null;
}

/**
 * Closes what the progs left open, saving written files: for a new progs and
 * a server shutting down.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_frikfile_shutdown
 */
export function PR_CloseFiles(): void {
  for (const file of files) {
    if (file !== null) PR_WriteFile(file);
  }
  files.length = 0;
}
