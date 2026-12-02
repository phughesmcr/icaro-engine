// Sets up a git worktree of this repository to run, test and browser-check it:
// `deno task worktree-setup`, from the worktree's root. Idempotent.
//
// - Links the main checkout's gitignored game data (`static/librequake`, id1,
//   mission packs, the rerelease, zips) and `server/*.pem` into the worktree.
//   Links, not copies: the data runs to gigabytes. Every link is checked
//   against this worktree's .gitignore and removed if git would track it.
// - Gives the worktree its own `node_modules`. When the main checkout's
//   installed packages match the worktree's package-lock.json, it is a copy of
//   them (`cp -c`, a copy-on-write clone on APFS, so it is fast and takes no
//   space); otherwise, or when the worktree's own copy no longer matches its
//   lock file, `npm ci`. Not a link: Vite and Deno resolve a linked
//   node_modules to the main checkout's path, outside this worktree's root.
//
// In the main checkout it does nothing.

import { dirname, join } from "node:path";

const decoder = new TextDecoder();

/** Runs a command and returns its trimmed stdout; throws on failure. */
async function run(cmd, args, cwd) {
  const out = await new Deno.Command(cmd, {
    args,
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (out.success === false) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed: ${decoder.decode(out.stderr).trim()}`,
    );
  }
  return decoder.decode(out.stdout).trim();
}

/** Runs a command with its output shown; returns whether it succeeded. */
async function runShown(cmd, args, cwd) {
  const out = await new Deno.Command(cmd, { args, cwd }).output();
  return out.success;
}

/** Whether a path exists, without following a link at the end of it. */
async function exists(path) {
  try {
    await Deno.lstat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

/**
 * Picks the entries to link from `git ls-files --others --ignored
 * --exclude-standard --directory -- static server` run in the main checkout:
 * each top-level entry of `static/` and each `server/*.pem`.
 */
export function selectLinkEntries(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw.trim().replace(/\/$/, "");
    if (line === "") continue;
    if (/^static\/[^/]+$/.test(line) || /^server\/[^/]+\.pem$/.test(line)) {
      out.push(line);
    }
  }
  return out;
}

async function main() {
  const here = await run("git", ["rev-parse", "--show-toplevel"]);
  const common = await run("git", [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const mainRoot = dirname(common);
  if (here === mainRoot) {
    console.log("This is the main checkout: nothing to set up.");
    return;
  }
  console.log(`worktree ${here}\nmain     ${mainRoot}`);

  const listed = await run("git", [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "--",
    "static",
    "server",
  ], mainRoot);
  let linked = 0;
  for (const entry of selectLinkEntries(listed.split("\n"))) {
    const dest = join(here, entry);
    if (await exists(dest) === true) continue;
    // ln, not Deno.symlink: that needs unscoped --allow-write.
    await run("ln", ["-s", join(mainRoot, entry), dest], here);
    const check = await new Deno.Command("git", {
      args: ["check-ignore", "-q", entry],
      cwd: here,
    }).output();
    if (check.code !== 0) {
      await Deno.remove(dest);
      console.log(
        `skipped ${entry}: this branch's .gitignore doesn't cover it`,
      );
      continue;
    }
    console.log(`linked  ${entry}`);
    linked++;
  }
  if (linked === 0) console.log("data and certificates already in place");

  const modules = join(here, "node_modules");
  const lock = await readText(join(here, "package-lock.json"));
  if (await exists(modules) === true) {
    if (modulesMatchLock(lock, await installedLock(here)) === true) {
      console.log("node_modules up to date");
      return;
    }
    console.log("node_modules doesn't match package-lock.json");
  } else if (
    modulesMatchLock(lock, await installedLock(mainRoot)) === true &&
    await copyModules(join(mainRoot, "node_modules"), modules) === true
  ) {
    return;
  }
  console.log("running npm ci");
  if (await runShown("npm", ["ci"], here) === false) {
    throw new Error("npm ci failed");
  }
}

/** Copies the main checkout's node_modules; a clone where APFS allows. */
async function copyModules(src, dest) {
  if (
    Deno.build.os === "darwin" &&
    await runShown("cp", ["-c", "-R", src, dest], ".") === true
  ) {
    console.log("node_modules cloned from the main checkout");
    return true;
  }
  if (await exists(dest) === true) await Deno.remove(dest, { recursive: true });
  if (await runShown("cp", ["-R", src, dest], ".") === true) {
    console.log("node_modules copied from the main checkout");
    return true;
  }
  return false;
}

/** A file's text, or null if it can't be read. */
async function readText(path) {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return null;
  }
}

/** What npm last installed in a checkout's node_modules, or null. */
function installedLock(root) {
  return readText(join(root, "node_modules", ".package-lock.json"));
}

/**
 * Whether an installed node_modules matches a package-lock.json. npm records
 * what it installed in node_modules/.package-lock.json; every package the lock
 * lists must be there at the same version, except optional ones (platform
 * builds npm skips on this machine). The main checkout's lock file alone isn't
 * enough: its node_modules may predate the lock's last change.
 */
export function modulesMatchLock(lockText, installedText) {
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

if (import.meta.main) {
  await main();
}
