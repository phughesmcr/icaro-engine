/**
 * A commit of this repository exported into a folder of its own, so that a
 * browser session can serve it beside the working tree (browser_backend.js,
 * open's ref). git archive only: no worktree is added and the checkout it runs
 * from is left as it is. Runs under Node and Deno. Web-only: no C counterpart.
 */

import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { modulesMatchLock } from "../worktree_setup.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const exec = promisify(execFile);

async function run(command, args, cwd) {
  const { stdout } = await exec(command, args, {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

async function textOrNull(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** The full commit id a ref names in this repository; throws if none */
export async function Dev_ResolveRef(ref) {
  if (typeof ref !== "string" || ref === "" || ref.startsWith("-") === true) {
    throw new Error("bad ref " + JSON.stringify(ref));
  }
  try {
    return await run("git", [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      ref + "^{commit}",
    ], ROOT);
  } catch {
    throw new Error("no commit " + JSON.stringify(ref));
  }
}

// A real node_modules: Vite resolves a linked one to its target, outside the
// export's root. This checkout's installed packages are cloned when they match
// the commit's lock file, else npm installs the commit's own.
async function modules(dir) {
  const lock = await textOrNull(join(dir, "package-lock.json"));
  const installed = await textOrNull(
    join(ROOT, "node_modules", ".package-lock.json"),
  );
  if (modulesMatchLock(lock, installed) !== true) {
    // no install scripts: Vite needs none, and electron's downloads a binary
    await run(
      "npm",
      ["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
      dir,
    );
    return;
  }
  const from = join(ROOT, "node_modules");
  const to = join(dir, "node_modules");
  if (process.platform === "darwin") {
    try {
      await run("cp", ["-c", "-R", from, to], dir); // an APFS clone
      return;
    } catch {
      await rm(to, { recursive: true, force: true });
    }
  }
  await cp(from, to, { recursive: true, verbatimSymlinks: true });
}

/**
 * Exports the commit ref names into dir, which must not exist yet, with a
 * node_modules for it. Resolves with the commit id. The caller removes dir.
 */
export async function Dev_Checkout(ref, dir) {
  const sha = await Dev_ResolveRef(ref);
  await mkdir(dir);
  const tar = dir + ".tar";
  await run("git", ["archive", "--format=tar", "--output=" + tar, sha], ROOT);
  // relative names: GNU tar reads "C:" in a path as a remote host
  await run("tar", ["-xf", join("..", tar.split(/[\\/]/).pop())], dir);
  await rm(tar);
  await modules(dir);
  return sha;
}
