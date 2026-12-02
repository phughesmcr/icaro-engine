// Sets up a git worktree of this repository to run, test and browser-check it:
// `deno task worktree-setup`, from the worktree's root. Idempotent.
//
// - Links the main checkout's gitignored game data (`static/librequake`, id1,
//   mission packs, the rerelease, zips) and `server/*.pem` into the worktree.
//   Links, not copies: the data runs to gigabytes. Every link is checked
//   against this worktree's .gitignore and removed if git would track it.
// - Gives the worktree its own `node_modules`. When its package-lock.json
//   matches the main checkout's, it is a copy of the main checkout's (`cp -c`,
//   a copy-on-write clone on APFS, so it is fast and takes no space); otherwise
//   `npm ci`. Not a link: Vite and Deno resolve a linked node_modules to the
//   main checkout's path, outside this worktree's root.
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
  if (await exists(modules) === true) {
    console.log("node_modules already present");
    return;
  }
  const lock = async (root) => {
    try {
      return await Deno.readTextFile(join(root, "package-lock.json"));
    } catch {
      return null;
    }
  };
  const mainLock = await lock(mainRoot);
  const sameLock = mainLock !== null && mainLock === await lock(here);
  if (sameLock === true && await exists(join(mainRoot, "node_modules"))) {
    const src = join(mainRoot, "node_modules");
    if (
      Deno.build.os === "darwin" &&
      await runShown("cp", ["-c", "-R", src, modules], here) === true
    ) {
      console.log("node_modules cloned from the main checkout");
      return;
    }
    if (await exists(modules) === true) {
      await Deno.remove(modules, { recursive: true });
    }
    if (await runShown("cp", ["-R", src, modules], here) === true) {
      console.log("node_modules copied from the main checkout");
      return;
    }
  }
  console.log("running npm ci");
  if (await runShown("npm", ["ci"], here) === false) {
    throw new Error("npm ci failed");
  }
}

if (import.meta.main) {
  await main();
}
