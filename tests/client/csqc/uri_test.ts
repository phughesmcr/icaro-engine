// The client program's uri_get and uri_post (uri.ts): the origin
// rules, the request the port gets, the reply the program's URI_Get_Callback
// is called with, and the replies dropped with the program. The port is a
// fake; the program is built by synthetic_progs.ts and the builtin is called
// through the client VM's table, as the interpreter does.

import { assert, assertEqual, assertExists } from "../../support/assert.ts";
import {
  headlessInit,
  headlessMap,
  headlessServerWorker,
} from "../../../apps/headless/host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../support/test_data.ts";
import { ProgsWriter } from "../../support/synthetic_progs.ts";
import { required } from "../../support/required.ts";
import { callBuiltin, inVM } from "../../support/csqc_vm.ts";
import {
  clCsqcUriFrame,
  clLoadCSProgsFrom,
  clShutdownCSProgs,
} from "../../../src/client/csqc/program.ts";
import {
  csqcUri,
  csqcUriAllowF,
  csqcUriForget,
  pr_enable_uriget,
  URI_MAX_PENDING,
} from "../../../src/client/csqc/uri.ts";
import { cmdAddCommand, cmdExecuteString } from "../../../src/console/cmd.ts";
import { cmdExists } from "../../../src/console/cmd.ts";
import { srcCommand } from "../../../src/console/cmd_state.ts";
import { conSetAgentHook } from "../../../src/console/console.ts";
import { PROGHEADER_CRC } from "../../../src/vm/progdefs.ts";
import {
  uriPort,
  type UriReply,
} from "../../../src/platform/ports/uri_port.ts";
import {
  OFS_PARM0,
  OFS_RETURN,
  OP_DONE,
  OP_STORE_F,
} from "../../../src/vm/opcodes.ts";
import { clQcvm, prGlobalFloat, prGlobalInt } from "../../../src/vm/progs.ts";
import {
  pfBufCreate,
  prStrbufOf,
  prStrbufPush,
} from "../../../src/vm/string_buffer.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";

await TD_WithBasePak((pak: string) =>
  headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
);
const serverWorker = headlessServerWorker();
assertExists(serverWorker, "the server runs in its Worker");
globalThis.addEventListener("unload", () => serverWorker.stop());
await headlessMap(GD_BASE_MAPS.hub);

if (cmdExists("csqc_uri_allow") === false) {
  cmdAddCommand("csqc_uri_allow", csqcUriAllowF);
}

const URI_GET = 513;
const ORIGIN = "https://game.test";

/** Loads a program (with the callback, unless told not) and returns its globals */
function load({ downloaded = false, callback = true, tag = 0 } = {}) {
  const w = new ProgsWriter();
  const gotId = w.global("got_id", 2, 1);
  const gotCode = w.global("got_code", 2, 1);
  const gotLength = w.global("got_length", 2, 1);
  // a distinct file for each program, so each has its own hash
  w.string("program " + tag);
  w.builtin("uri_get", 0);
  w.builtin("uri_post", 0);
  w.function("CSQC_DrawHud", {}, () => [[OP_DONE]]);
  if (callback) {
    w.function("URI_Get_Callback", {}, () => [
      [OP_STORE_F, OFS_PARM0, gotId],
      [OP_STORE_F, OFS_PARM0 + 3, gotCode],
      [OP_STORE_F, OFS_PARM0 + 9, gotLength],
      [OP_DONE],
    ]);
  }
  const data = w.build({ crc: PROGHEADER_CRC });
  assert(
    clLoadCSProgsFrom((f) => f === "csprogs.dat" ? data : null, downloaded),
    "the program didn't load",
  );
  return {
    id: () => clQcvm.prGlobalsFloat[gotId],
    code: () => clQcvm.prGlobalsFloat[gotCode],
    length: () => clQcvm.prGlobalsFloat[gotLength],
  };
}

/** Calls uri_get (or uri_post's name) with strings and a float id; returns what it returned */
function call(
  url: string,
  id: number,
  ...rest: (number | string)[]
): number {
  const parms = rest.map((p) => typeof p === "number" ? p : { s: p });
  return callBuiltin(URI_GET, { s: url }, id, ...parms).f;
}

/** A request of the program's, which `resolve` answers */
interface PortRequest {
  method: "GET" | "POST";
  url: string;
  mimetype: string;
  body: Uint8Array | null;
  maxBytes: number;
  resolve: (reply: UriReply) => void;
}

/** A port whose requests wait until the test answers them */
async function withPort(fn: (requests: PortRequest[]) => void | Promise<void>) {
  const saved = { ...uriPort };
  const requests: PortRequest[] = [];
  uriPort.origin = () => ORIGIN;
  uriPort.request = (method, url, mimetype, body, maxBytes) =>
    new Promise((resolve) => {
      requests.push({ method, url, mimetype, body, maxBytes, resolve });
    });
  const savedUri = pr_enable_uriget.string;
  try {
    csqcUriForget();
    return await fn(requests);
  } finally {
    Object.assign(uriPort, saved);
    pr_enable_uriget.string = savedUri;
    pr_enable_uriget.value = Number(savedUri);
    clShutdownCSProgs();
    csqcUriForget();
  }
}

function captured(fn: () => void): string {
  const lines: string[] = [];
  conSetAgentHook((txt) => lines.push(txt));
  try {
    fn();
  } finally {
    conSetAgentHook(null);
  }
  return lines.join("");
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const bytes = (s: string) =>
  Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

/** Records what URI_Get_Callback is called with, instead of running it */
function recording() {
  const calls: {
    fnum: number;
    id: number;
    code: number;
    body: string | null;
    length: number;
  }[] = [];
  const real = csqcUri.execute;
  csqcUri.execute = (fnum) => {
    calls.push({
      fnum,
      id: prGlobalFloat(OFS_PARM0),
      code: prGlobalFloat(OFS_PARM0 + 3),
      body: prGlobalInt(OFS_PARM0 + 6) === 0 ?
        null :
        prGetString(prGlobalInt(OFS_PARM0 + 6)),
      length: prGlobalFloat(OFS_PARM0 + 9),
    });
  };
  return { calls, restore: () => (csqcUri.execute = real) };
}

Deno.test("uri_get asks the program's own origin without approval", async () => {
  await withPort(async (requests) => {
    load();
    assertEqual(call(ORIGIN + "/scores.json?x=1", 7), 1);
    assertEqual(requests.length, 1);
    assertEqual(requests[0].method, "GET");
    assertEqual(requests[0].url, ORIGIN + "/scores.json?x=1");
    assertEqual(requests[0].mimetype, "");
    assertEqual(requests[0].body, null);
    assertEqual(requests[0].maxBytes, 1024 * 1024);
    requests[0].resolve({ status: 200, body: null });
    await tick();
  });
});

Deno.test("uri_get calls URI_Get_Callback with 0 for 200 and the body", async () => {
  await withPort(async (requests) => {
    const program = load();
    call(ORIGIN + "/a", 3);
    call(ORIGIN + "/b", 4);
    call(ORIGIN + "/c", 5);
    requests[0].resolve({ status: 200, body: bytes("hello\xe9") });
    requests[1].resolve({ status: 404, body: bytes("nope") });
    requests[2].resolve({ status: -1, body: null });
    await tick();

    const rec = recording();
    try {
      clCsqcUriFrame();
    } finally {
      rec.restore();
    }
    assertEqual(rec.calls.length, 3);
    assertEqual(rec.calls[0].id, 3);
    assertEqual(rec.calls[0].code, 0);
    assertEqual(rec.calls[0].body, "hello\xe9");
    assertEqual(rec.calls[0].length, 6);
    assertEqual(rec.calls[1].code, 404);
    assertEqual(rec.calls[1].body, "nope");
    assertEqual(rec.calls[2].code, -1);
    assertEqual(rec.calls[2].body, null);
    assertEqual(rec.calls[2].length, 0);
    assert(rec.calls[0].fnum !== 0, "no callback function");

    // and the program's own function runs, with the same parms
    call(ORIGIN + "/d", 9);
    requests[3].resolve({ status: 200, body: bytes("abc") });
    await tick();
    clCsqcUriFrame();
    assertEqual(program.id(), 9);
    assertEqual(program.code(), 0);
    assertEqual(program.length(), 3);
  });
});

Deno.test("uri_post sends the type and the data, and uri_get's name does the same", async () => {
  await withPort(async (requests) => {
    load();
    assertEqual(call(ORIGIN + "/p", 1, "text/plain", "a=1&b=\xe9"), 1);
    assertEqual(requests[0].method, "POST");
    assertEqual(requests[0].mimetype, "text/plain");
    assertEqual(
      Array.from(required(requests[0].body)).join(),
      "97,61,49,38,98,61,233",
    );
    requests[0].resolve({ status: 200, body: null });
    await tick();
  });
});

Deno.test("uri_get refuses another origin until the player approves it", async () => {
  await withPort((requests) => {
    load();
    const out = captured(() => {
      assertEqual(call("https://api.test/v1/x", 1), 0);
    });
    assertEqual(requests.length, 0);
    assert(out.includes("csqc_uri_allow https://api.test"), out);

    captured(() =>
      cmdExecuteString("csqc_uri_allow https://api.test/", srcCommand)
    );
    assertEqual(call("https://api.test/v1/x", 1), 1);
    assertEqual(requests.length, 1);
    // that origin only, with its port and scheme
    captured(() => {
      assertEqual(call("http://api.test/v1/x", 1), 0);
      assertEqual(call("https://api.test:8443/", 1), 0);
      assertEqual(call("https://sub.api.test/", 1), 0);
    });
    assertEqual(requests.length, 1);
  });
});

Deno.test("an approval is for one program: another with the same origin asks again", async () => {
  await withPort((requests) => {
    load({ tag: 1 });
    captured(() =>
      cmdExecuteString("csqc_uri_allow https://api.test", srcCommand)
    );
    assertEqual(call("https://api.test/", 1), 1);

    clShutdownCSProgs();
    load({ tag: 2 });
    captured(() => assertEqual(call("https://api.test/", 1), 0));

    // and the first, loaded again, is still approved
    clShutdownCSProgs();
    load({ tag: 1 });
    assertEqual(call("https://api.test/", 1), 1);
    assertEqual(requests.length, 2);
  });
});

Deno.test("a downloaded program needs approval for the site's own origin", async () => {
  await withPort((requests) => {
    load({ downloaded: true });
    captured(() => assertEqual(call(ORIGIN + "/api/me", 1), 0));
    assertEqual(requests.length, 0);

    captured(() => cmdExecuteString("csqc_uri_allow " + ORIGIN, srcCommand));
    assertEqual(call(ORIGIN + "/api/me", 1), 1);
    assertEqual(requests.length, 1);
  });
});

Deno.test("uri_get refuses anything but an http(s) URL without a login", async () => {
  await withPort((requests) => {
    load();
    captured(() => {
      for (
        const url of [
          "",
          "not a url",
          "file:///etc/passwd",
          "javascript:alert(1)",
          "ftp://game.test/",
          "https://user:pw@game.test/",
          "data:text/plain,hi",
        ]
      ) {
        assertEqual(call(url, 1), 0, url);
      }
    });
    assertEqual(requests.length, 0);
  });
});

Deno.test("pr_enable_uriget 0 blocks every request", async () => {
  await withPort((requests) => {
    load();
    pr_enable_uriget.string = "0";
    pr_enable_uriget.value = 0;
    const out = captured(() => assertEqual(call(ORIGIN + "/", 1), 0));
    assert(out.includes("pr_enable_uriget: blocking"), out);
    assertEqual(requests.length, 0);
  });
});

Deno.test("uri_get allows 32 requests in flight and not a 33rd", async () => {
  await withPort(async (requests) => {
    load();
    for (let i = 0; i < URI_MAX_PENDING; i++) {
      assertEqual(call(ORIGIN + "/" + i, i), 1);
    }
    captured(() => assertEqual(call(ORIGIN + "/more", 99), 0));
    assertEqual(requests.length, URI_MAX_PENDING);

    // one answer frees a place
    requests[0].resolve({ status: 200, body: null });
    await tick();
    assertEqual(call(ORIGIN + "/more", 99), 1);
  });
});

Deno.test("uri_post sends a string buffer's strings joined, and refuses a buffer that isn't there", async () => {
  await withPort((requests) => {
    load();
    const handle = inVM(() => {
      clQcvm.prArgc = 0;
      pfBufCreate();
      const h = prGlobalFloat(OFS_RETURN);
      const buf = required(prStrbufOf(h));
      prStrbufPush(buf, "a=1");
      buf.push(null);
      prStrbufPush(buf, "b=2");
      return h;
    });
    assertEqual(call(ORIGIN + "/", 1, "text/plain", "&", handle), 1);
    assertEqual(requests[0].method, "POST");
    assertEqual(
      new TextDecoder().decode(required(requests[0].body)),
      "a=1&b=2",
    );
    captured(() => {
      assertEqual(call(ORIGIN + "/", 2, "text/plain", "&", 99), 0);
    });
    assertEqual(requests.length, 1);

    // a buffer that joins to more than the cap is refused before it is built,
    // for an origin that isn't approved too
    const big = inVM(() => {
      clQcvm.prArgc = 0;
      pfBufCreate();
      const h = prGlobalFloat(OFS_RETURN);
      const buf = required(prStrbufOf(h));
      for (let i = 0; i < 65536; i++) prStrbufPush(buf, "ab");
      return h;
    });
    const sep = "x".repeat(16000);
    captured(() =>
      assertEqual(call(ORIGIN + "/", 3, "text/plain", sep, big), 0)
    );
    captured(() =>
      assertEqual(call("https://api.test/", 4, "text/plain", sep, big), 0)
    );
    assertEqual(requests.length, 1);
    // a GET sends no body, so the buffer isn't joined
    assertEqual(call(ORIGIN + "/", 5, "", sep, big), 1);
    assertEqual(requests[1].body, null);
  });
});

Deno.test("a reply that comes after the program is gone is dropped", async () => {
  await withPort(async (requests) => {
    load();
    call(ORIGIN + "/a", 1);
    clShutdownCSProgs();
    requests[0].resolve({ status: 200, body: bytes("late") });
    await tick();

    // the next program's request is not answered with the last one's reply
    load();
    call(ORIGIN + "/b", 2);
    const rec = recording();
    try {
      clCsqcUriFrame();
      assertEqual(rec.calls.length, 0);
      requests[1].resolve({ status: 200, body: bytes("on time") });
      await tick();
      clCsqcUriFrame();
    } finally {
      rec.restore();
    }
    assertEqual(rec.calls.length, 1);
    assertEqual(rec.calls[0].id, 2);
    assertEqual(rec.calls[0].body, "on time");
  });
});

Deno.test("a program with no URI_Get_Callback is told so, and the request still goes", async () => {
  await withPort(async (requests) => {
    load({ callback: false });
    assertEqual(call(ORIGIN + "/a", 1), 1);
    requests[0].resolve({ status: 200, body: null });
    await tick();
    const out = captured(() => clCsqcUriFrame());
    assert(out.includes("URI_Get_Callback missing"), out);
  });
});

Deno.test("csqc_uri_allow lists what is approved and what was refused last", async () => {
  await withPort(() => {
    load();
    captured(() => call("https://api.test/", 1));
    const out = captured(() => cmdExecuteString("csqc_uri_allow", srcCommand));
    assert(out.includes("no origin is approved"), out);
    assert(out.includes("last refused: https://api.test"), out);

    captured(() =>
      cmdExecuteString("csqc_uri_allow https://api.test", srcCommand)
    );
    const after = captured(() =>
      cmdExecuteString("csqc_uri_allow", srcCommand)
    );
    assert(after.includes("https://api.test\n"), after);

    const bad = captured(() =>
      cmdExecuteString("csqc_uri_allow nonsense", srcCommand)
    );
    assert(bad.includes("is not a URL"), bad);
  });
});

Deno.test("csqc_uri_allow needs a loaded program", async () => {
  await withPort(() => {
    clShutdownCSProgs();
    const out = captured(() =>
      cmdExecuteString("csqc_uri_allow https://api.test", srcCommand)
    );
    assert(out.includes("no client program is loaded"), out);
  });
});
