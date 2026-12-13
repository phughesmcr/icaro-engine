// The Deno version is pinned twice: .tool-versions (CI and local tools) and
// the game-room image's base in apps/room-server/Dockerfile. Dependabot bumps neither,
// so a bump that misses one copy would test on one Deno and ship another.
// The same file checks the workspace: server files take apps/room-server/deno.json's
// lib, and the suite, lobby and game tasks take named permission sets.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertJson } from "./support/assert.ts";

const root = new URL("../", import.meta.url);

Deno.test("apps/room-server/Dockerfile uses the Deno version in .tool-versions", () => {
  const tool_versions = Deno.readTextFileSync(new URL(".tool-versions", root));
  const pin = tool_versions.match(/^deno\s+(\S+)\s*$/m);
  if (pin === null) throw new Error(".tool-versions has no deno line");

  const dockerfile = Deno.readTextFileSync(
    new URL("apps/room-server/Dockerfile", root),
  );
  const from = [
    ...dockerfile.matchAll(
      /^FROM\s+denoland\/deno:(?:[a-z0-9]+-)?([0-9][^@\s]*)/gm,
    ),
  ];
  if (from.length === 0) {
    throw new Error(
      "apps/room-server/Dockerfile has no denoland/deno FROM line",
    );
  }

  for (const m of from) {
    if (m[1] !== pin[1]) {
      throw new Error(
        `apps/room-server/Dockerfile uses Deno ${m[1]}, .tool-versions pins ${
          pin[1]
        }: bump both together`,
      );
    }
  }
});

Deno.test("server is a workspace member and the suite skips a second type-check", () => {
  const denoJson = JSON.parse(
    Deno.readTextFileSync(new URL("deno.json", root)),
  );
  const serverJson = JSON.parse(
    Deno.readTextFileSync(new URL("apps/room-server/deno.json", root)),
  );
  assertJson(
    denoJson.workspace,
    ["./apps/room-server"],
    "server is a workspace member",
  );
  assertJson(
    serverJson.compilerOptions.lib,
    ["deno.window"],
    "server files are checked without the DOM",
  );
  assertEqualTask(denoJson.tasks.test.command, [
    "--quiet",
    "--reporter=dot",
    "-P=suite",
    "--no-check",
  ]);
  assertEqualTask(denoJson.tasks["test-changed"].command, [
    "--quiet",
    "--reporter=dot",
    "-P=suite",
    "--no-check",
    "--changed=origin/dev",
  ]);
  assertEqualTask(denoJson.tasks.game.command, [
    "--quiet",
    "-P=game",
    "--unstable-net",
  ]);
  assertEqualTask(denoJson.tasks.lobby.command, [
    "--quiet",
    "-P=lobby",
    "--unstable-net",
  ]);
  assertEqualTask(denoJson.tasks.lint.command, ["--quiet"]);
  assertEqualTask(denoJson.tasks.check.command, ["--quiet"]);
  assert(
    denoJson.tasks["fmt-check"].command.split(" ").includes("--quiet") ===
      false,
    "fmt --check keeps its diff",
  );
  assertJson(
    denoJson.tasks.ci.dependencies,
    ["fmt-check", "test", "lint", "check"],
    "ci runs the four checks",
  );
  assert(denoJson.minimumDependencyAge === "P7D", "npm installs wait 7 days");
  assert(
    denoJson.tasks["client-build"].output[0] === "apps/web/dist",
    "client-build restores its dist on a cache hit",
  );
  let lockGone = false;
  try {
    Deno.statSync(new URL("apps/room-server/deno.lock", root));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) lockGone = true;
    else throw e;
  }
  assert(lockGone, "one lockfile, deno.lock at the root");
});

/** Throws unless every flag is its own argument of the task command. */
function assertEqualTask(command, flags) {
  const args = command.split(" ");
  for (const flag of flags) {
    assert(args.includes(flag), command + " passes " + flag);
  }
}
