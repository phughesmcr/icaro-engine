// The netplay harness (tools/netplay/) end to end: a room and headless
// clients on Icaro's base, each in a child process. Network test: run by
// `deno task test-net`. Deno's sanitizers fail a test that leaves a child
// process running. The tolerances between two runs are the README's.

import type {
  netplay_client_result_t,
  netplay_move_command_t,
} from "../../tools/netplay/client_child.ts";
import { netplay_run } from "../../tools/netplay/run.ts";
import { assert, assertEqual, assertExists } from "../support/assert.ts";
import { TD_WithBasePak } from "../support/test_data.ts";

const tap = (
  from: number,
  to: number,
  cmd: string,
): netplay_move_command_t[] => [
  { at: from, cmd: "+" + cmd },
  { at: to, cmd: "-" + cmd },
];

// Coop, so each client gets the same spawn point in every run: (96, 256),
// (96, 64) and (192, 64), facing east. All three pace north and south in step,
// which keeps them apart.
const pace = [
  ...tap(0, 0.7, "moveleft"),
  ...tap(0.8, 1.5, "moveright"),
  ...tap(1.6, 2.3, "moveleft"),
  ...tap(2.4, 3, "moveright"),
];

const SCRIPT = {
  coop: true,
  seconds: 3,
  seed: 3,
  runs: 2,
  clients: [
    { moves: pace },
    { moves: pace },
    { moves: pace, profile: { lag: 100, loss: 5 } },
  ],
};

/** Throws unless a and b differ by no more than tolerance */
function within(a: number, b: number, tolerance: number, what: string) {
  assert(
    Math.abs(a - b) <= tolerance,
    what + ": " + a + " against " + b + ", more than " + tolerance + " apart",
  );
}

Deno.test("three clients, one lagged and lossy, sign on and measure, and a rerun agrees", async () => {
  await TD_WithBasePak(async (pak: string) => {
    const result = await netplay_run(SCRIPT, { pak });
    assertEqual(result.seed, 3);
    assertEqual(result.results.length, 2, "runs");

    for (const run of result.results) {
      // The room has gone: its port is free again
      Deno.listen({ hostname: "127.0.0.1", port: run.port }).close();

      assertEqual(run.clients.length, 3);
      for (const [i, client] of run.clients.entries()) {
        const lossy = i === 2;
        const { predictionError, remoteSteps, bytes, loss } = client;
        assertEqual(client.seed, 3 + i, "seed");
        assertEqual(client.profile.lag, lossy ? 100 : 0, "profile");
        assert(client.health > 0, "alive: " + client.health);
        assert(client.travelled > 300, "moved: " + client.travelled);
        assert(predictionError.count > 30, "acks: " + predictionError.count);
        assert(predictionError.max >= predictionError.mean, "errors");
        assert(remoteSteps.count > 60, "others: " + remoteSteps.count);
        assert(bytes.up > 3000 && bytes.down > 3000, "bytes");
        assertEqual(loss.sentDropped > 0, lossy, "loss up");
        assertEqual(loss.receivedDropped > 0, lossy, "loss down");
      }
    }

    const [first, second] = result.results;
    for (const [i, a] of first.clients.entries()) {
      const b = second.clients[i];
      const near = (
        pick: (client: netplay_client_result_t) => number,
        tolerance: number,
        what: string,
      ) => within(pick(a), pick(b), tolerance, "client " + i + " " + what);
      near((c) => c.predictionError.mean, 2, "mean prediction error");
      near((c) => c.remoteSteps.mean, 2, "mean remote step");
      near((c) => c.travelled, 150, "travelled");
      near((c) => c.bytes.up, 0.1 * a.bytes.up, "bytes up");
      near((c) => c.bytes.down, 0.1 * a.bytes.down, "bytes down");
      near((c) => c.loss.sentDropped, 5, "dropped up");
      near((c) => c.loss.receivedDropped, 4, "dropped down");
    }
  });
});

Deno.test("a client that fails stops the room and every client", async () => {
  await TD_WithBasePak(async (pak: string) => {
    const error = await netplay_run({
      seconds: 1,
      settle: 0,
      clients: [{}, { moves: [{ at: 0.2, cmd: "disconnect" }] }],
    }, { pak }).then(() => null, (e) => e);
    assert(
      error !== null && error.message.includes("client netplay1"),
      "reports the client: " + error,
    );
  });
});

// LibreQuake: Icaro's base has neither weapons to switch nor deathmatch spawns
Deno.test("a 72 Hz room reports its frames, a socket-lagged client its true ping, and inputs take effect", async () => {
  const client = { profile: { lag: 100 }, probe: { every: 1 } };
  const result = await netplay_run({
    map: "lqdm7",
    ticrate: 0.0139,
    impair: "socket",
    seconds: 4,
    clients: [client, client],
  });
  assertEqual(result.impair, "socket");
  const [{ room, clients }] = result.results;
  assert(room.ticks > 200 && room.cpuMs > 0, "room: " + room.ticks);
  assert(room.tickP95Ms >= room.tickMeanMs / 2, "tick times");
  for (const { health, ping, inputs, errors, frames, loss } of clients) {
    assert(health > 0, "alive on a spawn of its own: " + health);
    assert(ping >= 200 && ping < 300, "the round trip it measures: " + ping);
    assertExists(inputs, "the probe's inputs");
    assertEqual(inputs.impulse.arrived, inputs.impulse.sent, "impulses");
    assertEqual(inputs.tap.arrived + inputs.hold.arrived, 2, "jumps");
    assert(errors.length > 100 && frames > 200, "samples");
    assert(loss.sent > 0 && loss.received > 0, "socket counts");
  }
});
