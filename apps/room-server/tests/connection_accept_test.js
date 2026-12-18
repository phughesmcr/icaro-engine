import { assert, assertEqual } from "../../../tests/support/assert.ts";

// connection_accept.ts: the sockets waiting for svCheckForNewClients

const { ServerAccept } = await import("../connection_accept.ts");

Deno.test("a second socket for a secret already waiting is refused", () => {
  const accept = new ServerAccept(() => {});
  accept.allocator = () => ({ resumeSecret: null });
  const secret = new Uint8Array(16).fill(7);
  const first = accept.newSocket(secret);
  assert(first !== null, "the first is allocated");
  first.resumeSecret = secret;
  accept.pending.push(first);

  assertEqual(accept.newSocket(secret), null, "same secret, same frame");
  assert(
    accept.newSocket(new Uint8Array(16).fill(8)) !== null,
    "another secret is not held back",
  );
  assert(accept.newSocket(null) !== null, "no secret is not held back");
  // one whose transport has died doesn't keep the place from a quick retry
  first.lost = true;
  assert(accept.newSocket(secret) !== null, "a dead one is skipped");
  first.lost = false;
  first.disconnected = true;
  assert(accept.newSocket(secret) !== null, "a closed one is skipped");
  first.disconnected = false;
  first.driverdata = { dead: true };
  assert(accept.newSocket(secret) !== null, "a dead connection is skipped");
  first.driverdata = null;
  accept.pending.length = 0;
  assert(
    accept.newSocket(secret) !== null,
    "once accepted, a return is let in",
  );
});
