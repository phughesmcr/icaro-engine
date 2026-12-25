import { assert, assertEqual, assertExists } from "../../../support/assert.ts";
import { stubGlobal } from "../../../support/stub_global.ts";

const { rtcForgetRoomCertificatesForTest, rtcRoomCertificate } = await import(
  "../../../../src/platform/browser/net/room_certificate.ts"
);

/** The certificates of fakeIndexedDB's store, by room */
type Records = Map<string, { id: number; expires: number }>;

/** What the driver sets of a request, and reads of its result */
interface FakeRequest {
  result?: unknown;
  onsuccess?: () => void;
}

// The one store, with requests answered in order, then the transaction's end
function fakeIndexedDB(records: Records) {
  const later = (fn: () => void) => setTimeout(fn, 0);
  const transaction = () => {
    const store = {
      put: (value: { id: number; expires: number }, key: string) =>
        records.set(key, value),
      openCursor: () => {
        const request: FakeRequest = {};
        const keys = [...records.keys()];
        const step = () => {
          const key = keys.shift();
          request.result = key === undefined ? null : {
            key,
            value: records.get(key),
            delete: () => records.delete(key),
            continue: () => later(step),
          };
          request.onsuccess?.();
          if (key === undefined) later(() => tx.oncomplete?.());
        };
        later(step);
        return request;
      },
    };
    const tx: { objectStore: () => typeof store; oncomplete?: () => void } = {
      objectStore: () => store,
    };
    return tx;
  };
  return {
    open: () => {
      const request: FakeRequest = { result: { transaction, close() {} } };
      later(() => request.onsuccess?.());
      return request;
    },
  };
}

function setup(records: Records | null) {
  let made = 0;
  const database = stubGlobal(
    "indexedDB",
    records === null ? undefined : fakeIndexedDB(records),
  );
  const connection = stubGlobal("RTCPeerConnection", {
    generateCertificate: ({ expires }: { expires: number }) =>
      Promise.resolve({ id: ++made, expires: Date.now() + expires }),
  });
  rtcForgetRoomCertificatesForTest();
  return () => {
    rtcForgetRoomCertificatesForTest();
    connection[Symbol.dispose]();
    database[Symbol.dispose]();
  };
}

/** The room's certificate, with the id that setup's fake gave it */
async function roomCertificate(code: string) {
  const certificate = await rtcRoomCertificate(code);
  assertExists(certificate, "a certificate");
  if (!("id" in certificate)) throw new Error("not setup's certificate");
  return certificate;
}

Deno.test("a room keeps its certificate across a reload, and no other room gets it", async () => {
  const records: Records = new Map();
  const restore = setup(records);
  try {
    const first = await roomCertificate("ABCD");
    assertEqual((await roomCertificate("abcd")).id, first.id, "either case");
    rtcForgetRoomCertificatesForTest(); // a reload
    assertEqual((await roomCertificate("ABCD")).id, first.id, "stored");
    assert((await roomCertificate("WXYZ")).id !== first.id, "its own");
    assertEqual(records.size, 2, "one for each room");
  } finally {
    restore();
  }
});

Deno.test("an expired certificate is replaced and deleted", async () => {
  const records: Records = new Map([
    ["OLD1", { id: 90, expires: Date.now() - 1 }],
    ["ABCD", { id: 91, expires: Date.now() + 1000 }], // about to expire
  ]);
  const restore = setup(records);
  try {
    const certificate = await roomCertificate("ABCD");
    assertEqual(certificate.id, 1, "a new one");
    assertEqual([...records.keys()].join(), "ABCD", "the others are gone");
    assertEqual(records.get("ABCD"), certificate, "stored");
  } finally {
    restore();
  }
});

Deno.test("without storage the page keeps the certificate", async () => {
  const restore = setup(null);
  try {
    const first = await roomCertificate("ABCD");
    assertEqual((await roomCertificate("ABCD")).id, first.id, "kept");
  } finally {
    restore();
  }
});
