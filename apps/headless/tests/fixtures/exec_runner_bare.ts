// A stand-in for apps/headless/mcp/exec_runner.js (exec_test.ts) that does none
// of its hardening: what the process's own flags and environment leave a
// program. It tries the storage Deno keeps on disk and reports how.

const encoder = new TextEncoder();
const out: Record<string, string | null> = {};
const attempt = async (
  name: string,
  fn: () => string | null | Promise<string>,
) => {
  try {
    out[name] = (await fn()) ?? null;
  } catch (err) {
    out[name] = err instanceof Error ? err.name : String(err);
  }
};

// what an earlier run left
await attempt("local_before", () => localStorage.getItem("exec_test_key"));
await attempt("session_before", () => sessionStorage.getItem("exec_test_key"));
await attempt("caches_before", async () => (await caches.keys()).join());

// and what this one can leave
await attempt("set", () => {
  localStorage.setItem("exec_test_key", "v1");
  return "written";
});
await attempt("caches", async () => {
  await (await caches.open("exec_test_cache")).put(
    "http://localhost/",
    new Response("x"),
  );
  return "written";
});

Deno.stdout.writeSync(
  encoder.encode(JSON.stringify({ done: JSON.stringify(out) }) + "\n"),
);
Deno.exit(0);
