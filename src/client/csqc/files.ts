/**
 * CSQC's files: the builtins of `src/vm/builtins/files.ts` and `src/vm/builtins/search.ts`
 * in the client program's table (`fopen` and its family, Quakespasm-Spiked's
 * `fseek`, `buf_loadfile`, `buf_writefile`, `search_*`, `whichpack` and
 * `getgamedirinfo`, FTEQW's `fread`, `fwrite`, `fsize`, `fexists`, `fremove`,
 * `frename`, `fcopy` and `rmtree`), and the folder rule for a program the
 * player did not install.
 *
 * A program from the player's own files reads the search path and writes
 * under `data/`, as the server's progs do. A downloaded one (`clLoadCSProgsFrom` calls
 * `csqcFilesSetDownloaded` with the program's hash) writes only under
 * `data/csqc/<hash>/`, and what it keeps there is capped (`PR_FILES_QUOTA`).
 *
 * Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c
 *
 * @module
 */

import {
  pfBufLoadfile,
  pfBufWritefile,
  pfFclose,
  pfFcopy,
  pfFexists,
  pfFgets,
  pfFopen,
  pfFputs,
  pfFread,
  pfFremove,
  pfFrename,
  pfFseek,
  pfFseek64,
  pfFsize,
  pfFsize64,
  pfFwrite,
  pfRmtree,
  prCloseFiles,
  prFilesSetFolder,
} from "../../vm/builtins/files.ts";
import {
  pfGetgamedirinfo,
  pfSearchBegin,
  pfSearchEnd,
  pfSearchFopen,
  pfSearchGetfilemtime,
  pfSearchGetfilename,
  pfSearchGetfilesize,
  pfSearchGetpackagename,
  pfSearchGetsize,
  pfWhichpack,
  prSearchClear,
} from "../../vm/builtins/search.ts";
import { clQcvm } from "../../vm/progs_state.ts";

type Builtin = () => void;

/** The builtins this file adds: name, function and number (0: by name) */
export const csqcFileRows: [string, Builtin, number][] = [
  ["fopen", pfFopen, 110],
  ["fclose", pfFclose, 111],
  ["fgets", pfFgets, 112],
  ["fputs", pfFputs, 113],
  ["fseek", pfFseek, 0],
  ["fseek64", pfFseek64, 0],
  ["fsize", pfFsize, 0],
  ["fsize64", pfFsize64, 0],
  ["fread", pfFread, 0],
  ["fwrite", pfFwrite, 0],
  ["buf_loadfile", pfBufLoadfile, 535],
  ["buf_writefile", pfBufWritefile, 536],
  ["fcopy", pfFcopy, 650],
  ["frename", pfFrename, 651],
  ["fremove", pfFremove, 652],
  ["fexists", pfFexists, 653],
  ["rmtree", pfRmtree, 654],
  ["search_begin", pfSearchBegin, 444],
  ["search_packfile_begin", pfSearchBegin, 444],
  ["search_end", pfSearchEnd, 445],
  ["search_getsize", pfSearchGetsize, 446],
  ["search_getfilename", pfSearchGetfilename, 447],
  ["search_getfilesize", pfSearchGetfilesize, 0],
  ["search_getfilemtime", pfSearchGetfilemtime, 0],
  ["search_getpackagename", pfSearchGetpackagename, 0],
  ["search_fopen", pfSearchFopen, 0],
  ["whichpack", pfWhichpack, 503],
  ["getgamedirinfo", pfGetgamedirinfo, 626],
];

/**
 * Limits the loaded program to `data/csqc/<hash>/` for writing (and the
 * quota), as a downloaded one is; `null` lifts it. `hash` is the program's
 * hash in lower-case hex.
 */
export function csqcFilesSetDownloaded(hash: string | null): void {
  if (hash !== null && !/^[0-9a-f]{1,64}$/.test(hash)) {
    throw new Error("csqcFilesSetDownloaded: not a hash: " + hash);
  }
  prFilesSetFolder(clQcvm, hash === null ? null : "csqc/" + hash);
}

/** Closes the program's files and searches, and its folder rule: at unload. */
export function csqcFilesClear(): void {
  prCloseFiles(clQcvm);
  prSearchClear(clQcvm);
  prFilesSetFolder(clQcvm, null);
}
