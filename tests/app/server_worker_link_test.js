// ServerWorker_Wanted (src/app/server_worker_link.ts): whether a page load
// runs its server in a Worker. tests/app/server_worker_test.js runs one.

import { assertEqual } from "../support/assert.js";
import {
  host_serverworker,
  ServerWorker_Wanted,
} from "../../src/app/server_worker_link.ts";

function withFlag(value, fn) {
  const saved = [host_serverworker.string, host_serverworker.value];
  host_serverworker.string = value;
  host_serverworker.value = Number(value);
  try {
    fn();
  } finally {
    host_serverworker.string = saved[0];
    host_serverworker.value = saved[1];
  }
}

Deno.test("host_serverworker decides, and ?serverworker= overrides it", () => {
  const none = { url: null, agent: false, argv: [] };
  withFlag("0", () => {
    assertEqual(ServerWorker_Wanted(none).use, false, "off");
    assertEqual(ServerWorker_Wanted({ ...none, url: true }).use, true, "?=1");
  });
  withFlag("1", () => {
    assertEqual(ServerWorker_Wanted(none).use, true, "on");
    assertEqual(ServerWorker_Wanted({ ...none, url: false }).use, false, "?=0");
    assertEqual(ServerWorker_Wanted(none).why, null, "nothing to say");
  });
});

Deno.test("the agent API and -listen keep the server on the page, saying why", () => {
  withFlag("1", () => {
    const agent = ServerWorker_Wanted({ url: null, agent: true, argv: [] });
    assertEqual(agent.use, false, "agent");
    assertEqual(agent.why !== null, true, "agent says why");
    const listen = ServerWorker_Wanted({
      url: true,
      agent: false,
      argv: ["-listen", "4"],
    });
    assertEqual(listen.use, false, "-listen");
    assertEqual(listen.why !== null, true, "-listen says why");
  });
  withFlag("0", () => {
    const off = ServerWorker_Wanted({ url: null, agent: true, argv: [] });
    assertEqual(off.why, null, "not asked for, nothing to say");
  });
});
