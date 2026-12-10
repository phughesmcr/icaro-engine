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
  prAppendString,
  prGetString,
  prSetStringsData,
  STRINGTEMP_BUFFERS,
  STRINGTEMP_LENGTH,
} from "../../../src/core/progs/progs.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { USER_FILE_PREFIX } from "../../../src/core/console/console_host.ts";

const READ = 0, APPEND = 1, WRITE = 2;

function setup() {
  const saved = {
    prGlobalsFloat: qcvm.prGlobalsFloat,
    prGlobalsInt: qcvm.prGlobalsInt,
    prStringsData: qcvm.prStringsData,
    prStringTempOfs: qcvm.prStringTempOfs,
    prArgc: qcvm.prArgc,
  };
  const buffer = new ArrayBuffer(64 * 4);
  qcvm.prGlobalsFloat = new Float32Array(buffer);
  qcvm.prGlobalsInt = new Int32Array(buffer);
  prSetStringsData(new Uint8Array(1 + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH));
  qcvm.prStringTempOfs = 1;
  localStorage.clear();
  return () => {
    PR_CloseFiles();
    localStorage.clear();
    qcvm.prGlobalsFloat = saved.prGlobalsFloat;
    qcvm.prGlobalsInt = saved.prGlobalsInt;
    prSetStringsData(saved.prStringsData);
    qcvm.prStringTempOfs = saved.prStringTempOfs;
    qcvm.prArgc = saved.prArgc;
  };
}

function open(name, mode) {
  qcvm.prArgc = 2;
  qcvm.prGlobalsInt[OFS_PARM0] = prAppendString(name);
  qcvm.prGlobalsFloat[OFS_PARM1] = mode;
  PF_fopen();
  return qcvm.prGlobalsFloat[OFS_RETURN];
}

function puts(handle, text) {
  qcvm.prArgc = 2;
  qcvm.prGlobalsFloat[OFS_PARM0] = handle;
  qcvm.prGlobalsInt[OFS_PARM1] = prAppendString(text);
  PF_fputs();
}

// the next line, or null at the end
function gets(handle) {
  qcvm.prArgc = 1;
  qcvm.prGlobalsFloat[OFS_PARM0] = handle;
  PF_fgets();
  const ofs = qcvm.prGlobalsInt[OFS_RETURN];
  return ofs === 0 ? null : prGetString(ofs);
}

function close(handle) {
  qcvm.prArgc = 1;
  qcvm.prGlobalsFloat[OFS_PARM0] = handle;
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
