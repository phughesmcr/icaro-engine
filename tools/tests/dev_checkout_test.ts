import { modulesMatchLock } from "../dev/checkout.ts";

Deno.test("checkout reuses node_modules only when it matches the lock file", () => {
  const lock = JSON.stringify({
    packages: {
      "": { name: "icaro" },
      "node_modules/vite": { version: "8.4.0" },
      "node_modules/playwright": { version: "1.65.1" },
      "node_modules/fsevents": { version: "2.3.3", optional: true },
    },
  });
  const installed = (packages: Record<string, { version: string }>) =>
    JSON.stringify({ packages });
  const cases: [name: string, installed: string | null, want: boolean][] = [
    [
      "all there, optional one skipped",
      installed({
        "node_modules/vite": { version: "8.4.0" },
        "node_modules/playwright": { version: "1.65.1" },
      }),
      true,
    ],
    [
      "a package added to the lock since the install",
      installed({ "node_modules/vite": { version: "8.4.0" } }),
      false,
    ],
    [
      "a different version",
      installed({
        "node_modules/vite": { version: "8.3.0" },
        "node_modules/playwright": { version: "1.65.1" },
      }),
      false,
    ],
    ["never installed", null, false],
  ];
  for (const [name, have, want] of cases) {
    if (modulesMatchLock(lock, have) !== want) {
      throw new Error(`${name}: expected ${want}`);
    }
  }
  if (modulesMatchLock(null, installed({})) !== false) {
    throw new Error("no lock file: expected false");
  }
});
