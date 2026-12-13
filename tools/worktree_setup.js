// Sets up a git worktree of this repository to run, test and browser-check it:
// `deno task worktree-setup`, from the worktree's root. Idempotent.
//
// - Links the main checkout's gitignored `apps/room-server/*.pem` into the worktree.
//   Every link is checked against this worktree's .gitignore and removed if git
//   would track it. Game data is not linked: it lives outside the repository,
//   in the data folder every checkout reads ($ICARO_DATA, else ~/.quake;
//   src/platform/deno/data_dir.ts), so a worktree needs nothing copied for it.
// - Runs `deno install` so Vite and Playwright land in this worktree's
//   node_modules. Not a link and not a copy of the main checkout: Deno
//   resolves a linked node_modules to the main checkout's path, outside this
//   worktree's root, and that checkout may still have npm's tree.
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
 * --exclude-standard --directory -- apps/room-server` run in the main checkout: each
 * `apps/room-server/*.pem`.
 */
export function selectLinkEntries(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw.trim().replace(/\/$/, "");
    if (line === "") continue;
    if (/^apps\/room-server\/[^/]+\.pem$/.test(line)) out.push(line);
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
    "apps/room-server",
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
  if (linked === 0) console.log("certificates already in place");

  console.log("running deno install");
  if (await runShown("deno", ["install"], here) === false) {
    throw new Error("deno install failed");
  }
}

if (import.meta.main) {
  await main();
}
