// The netplay harness's delay line (tools/netplay/impair.ts). The socket it
// wraps is covered by tests/sockets/netplay_run_test.ts.
import { netplay_delay_line } from "../netplay/impair.ts";
import { assert, assertEqual } from "../../tests/support/assert.ts";

Deno.test("held deliveries keep their order, and each has a task of its own", async () => {
  const delays = [30, 5, 5];
  const line = netplay_delay_line(() => delays.shift() ?? 0);
  const seen: string[] = [];
  const last = Promise.withResolvers<void>();
  for (const name of ["a", "b", "c"]) {
    line.push(() => {
      seen.push(name);
      queueMicrotask(() => {
        seen.push(name + " handled");
        if (name === "c") last.resolve();
      });
    });
  }
  assertEqual(seen.length, 0, "held");
  await last.promise;
  assertEqual(seen.join(), "a,a handled,b,b handled,c,c handled");
});

Deno.test("no delay delivers at once, and flush delivers what is held", () => {
  let ms = 0;
  const line = netplay_delay_line(() => ms);
  const seen: number[] = [];
  line.push(() => seen.push(1));
  assertEqual(seen.length, 1, "at once");
  ms = 1000;
  line.push(() => seen.push(2));
  assert(seen.length === 1, "held");
  line.flush();
  assertEqual(seen.join(), "1,2");
});
