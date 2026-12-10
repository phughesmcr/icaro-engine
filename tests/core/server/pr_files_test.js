// FRIK_FILE's file builtins: where QuakeC may read and write, and the lines
// fgets gives back.

import { assertEqual } from "../../support/assert.js";
import {
  PF_fclose,
  PF_fgets,
  PF_fopen,
  PF_fputs,
  PR_CloseFiles,
  PR_FixFileName,
} from "../../../src/core/server/pr_files.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_RETURN,
} from "../../../src/core/progs/pr_comp.ts";
import {
  PR_AppendString,
  PR_GetString,
  PR_SetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/core/progs/progs.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { USER_FILE_PREFIX } from "../../../src/core/console/console_host.ts";

const READ = 0, APPEND = 1, WRITE = 2;

function setup() {
  const saved = {
    pr_globals_float: qcvm.pr_globals_float,
    pr_globals_int: qcvm.pr_globals_int,
    pr_strings_data: qcvm.pr_strings_data,
    pr_string_temp_ofs: qcvm.pr_string_temp_ofs,
    pr_argc: qcvm.pr_argc,
  };
  const buffer = new ArrayBuffer(64 * 4);
  qcvm.pr_globals_float = new Float32Array(buffer);
  qcvm.pr_globals_int = new Int32Array(buffer);
  PR_SetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.pr_string_temp_ofs = 1;
  localStorage.clear();
  return () => {
    PR_CloseFiles();
    localStorage.clear();
    qcvm.pr_globals_float = saved.pr_globals_float;
    qcvm.pr_globals_int = saved.pr_globals_int;
    PR_SetStringsData(saved.pr_strings_data);
    qcvm.pr_string_temp_ofs = saved.pr_string_temp_ofs;
    qcvm.pr_argc = saved.pr_argc;
  };
}

function open(name, mode) {
  qcvm.pr_argc = 2;
  qcvm.pr_globals_int[OFS_PARM0] = PR_AppendString(name);
  qcvm.pr_globals_float[OFS_PARM1] = mode;
  PF_fopen();
  return qcvm.pr_globals_float[OFS_RETURN];
}

function puts(handle, text) {
  qcvm.pr_argc = 2;
  qcvm.pr_globals_float[OFS_PARM0] = handle;
  qcvm.pr_globals_int[OFS_PARM1] = PR_AppendString(text);
  PF_fputs();
}

// the next line, or null at the end
function gets(handle) {
  qcvm.pr_argc = 1;
  qcvm.pr_globals_float[OFS_PARM0] = handle;
  PF_fgets();
  const ofs = qcvm.pr_globals_int[OFS_RETURN];
  return ofs === 0 ? null : PR_GetString(ofs);
}

function close(handle) {
  qcvm.pr_argc = 1;
  qcvm.pr_globals_float[OFS_PARM0] = handle;
  PF_fclose();
}

function lines(name) {
  const handle = open(name, READ);
  if (handle < 0) return null;
  const out = [];
  for (let line = gets(handle); line !== null; line = gets(handle)) {
    out.push(line);
  }
  close(handle);
  return out;
}

Deno.test("a QuakeC path stays under data/, and a config has no fallback", () => {
  for (const name of ["", "/etc/passwd", "../a", "a/../b", "c:x", "a\\b"]) {
    assertEqual(PR_FixFileName(name), null, "refused: " + name);
  }
  assertEqual(PR_FixFileName("save.txt").path, "data/save.txt", "under data/");
  assertEqual(PR_FixFileName("save.txt").fallback, "save.txt", "may be read");
  assertEqual(PR_FixFileName("config.cfg").fallback, null, "a user's config");
  assertEqual(
    PR_FixFileName("models/x.cfg").fallback,
    "models/x.cfg",
    "a model's cfg",
  );
});

Deno.test("fputs writes a file that fgets reads line by line after fclose", () => {
  const restore = setup();

  try {
    assertEqual(open("log.txt", READ), -1, "no such file");

    const out = open("log.txt", WRITE);
    assertEqual(out > 0, true, "opened");
    puts(out, "one\r\n");
    puts(out, "\n");
    puts(out, "three");
    close(out);
    assertEqual(
      localStorage.getItem(USER_FILE_PREFIX + "data/log.txt"),
      "one\r\n\nthree",
      "stored",
    );
    assertEqual(lines("log.txt").join("|"), "one||three", "lines");

    const more = open("LOG.txt", APPEND);
    puts(more, "!\nfour\n");
    close(more);
    assertEqual(
      lines("log.txt").join("|"),
      "one||three!|four",
      "appended, names without case",
    );

    close(open("log.txt", WRITE));
    assertEqual(lines("log.txt").length, 0, "truncated");
  } finally {
    restore();
  }
});

Deno.test("a file left open is saved when the progs' files are closed", () => {
  const restore = setup();

  try {
    const first = open("a.txt", WRITE);
    const second = open("b.txt", WRITE);
    assertEqual(second !== first, true, "two handles");
    puts(first, "kept");
    PR_CloseFiles();
    assertEqual(lines("a.txt").join("|"), "kept", "saved");
    assertEqual(gets(second), null, "its handle is gone");
    assertEqual(open("x", 7), -1, "unsupported mode");
  } finally {
    restore();
  }
});
