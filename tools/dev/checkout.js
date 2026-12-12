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
// export's root. A commit with no package-lock.json installs through Deno.
// An older commit's installed packages are cloned when they match its
// package-lock.json, else npm installs that commit's own.
async function modules(dir) {
  const lock = await textOrNull(join(dir, "package-lock.json"));
  if (lock === null) {
    await run("deno", ["install"], dir);
    return;
  }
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
 * Whether an installed node_modules matches a package-lock.json. npm records
 * what it installed in node_modules/.package-lock.json; every package the lock
 * lists must be there at the same version, except optional ones (platform
 * builds npm skips on this machine).
 */
function modulesMatchLock(lockText, installedText) {
  if (lockText === null || installedText === null) return false;
  const want = JSON.parse(lockText).packages ?? {};
  const have = JSON.parse(installedText).packages ?? {};
  for (const [path, pkg] of Object.entries(want)) {
    if (path.startsWith("node_modules/") === false) continue;
    const got = have[path];
    if (got === undefined) {
      if (pkg.optional === true) continue;
      return false;
    }
    if (got.version !== pkg.version) return false;
  }
  return true;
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
