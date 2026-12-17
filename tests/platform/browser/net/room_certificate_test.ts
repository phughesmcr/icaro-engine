// @ts-nocheck: a fake indexedDB and RTCPeerConnection

import { assert, assertEqual } from "../../../support/assert.ts";

const { rtcForgetRoomCertificatesForTest, rtcRoomCertificate } = await import(
  "../../../../src/platform/browser/net/room_certificate.ts"
);

// The one store, with requests answered in order, then the transaction's end
function fakeIndexedDB(records) {
  const later = (fn) => setTimeout(fn, 0);
  const transaction = () => {
    const tx = {};
    tx.objectStore = () => ({
      put: (value, key) => records.set(key, value),
      openCursor: () => {
        const request = {};
        const keys = [...records.keys()];
        const step = () => {
          const key = keys.shift();
          request.result = key === undefined ? null : {
            key,
            value: records.get(key),
            delete: () => records.delete(key),
            continue: () => later(step),
          };
          request.onsuccess();
          if (key === undefined) later(() => tx.oncomplete());
        };
        later(step);
        return request;
      },
    });
    return tx;
  };
  return {
    open: () => {
      const request = { result: { transaction, close() {} } };
      later(() => request.onsuccess());
      return request;
    },
  };
}

function setup(records, lifetime) {
  let made = 0;
  const saved = ["indexedDB", "RTCPeerConnection"].map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]);
  const stub = (name, value) =>
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    });
  stub("indexedDB", records === null ? undefined : fakeIndexedDB(records));
  stub("RTCPeerConnection", {
    generateCertificate: ({ expires }) =>
      Promise.resolve({
        id: ++made,
        expires: Date.now() + (lifetime ?? expires),
      }),
  });
  rtcForgetRoomCertificatesForTest();
  return () => {
    rtcForgetRoomCertificatesForTest();
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, descriptor);
    }
  };
}

Deno.test("a room keeps its certificate across a reload, and no other room gets it", async () => {
  const records = new Map();
  const restore = setup(records);
  try {
    const first = await rtcRoomCertificate("ABCD");
    assertEqual((await rtcRoomCertificate("abcd")).id, first.id, "either case");
    rtcForgetRoomCertificatesForTest(); // a reload
    assertEqual((await rtcRoomCertificate("ABCD")).id, first.id, "stored");
    assert((await rtcRoomCertificate("WXYZ")).id !== first.id, "its own");
    assertEqual(records.size, 2, "one for each room");
  } finally {
    restore();
  }
});

Deno.test("an expired certificate is replaced and deleted", async () => {
  const records = new Map([
    ["OLD1", { id: 90, expires: Date.now() - 1 }],
    ["ABCD", { id: 91, expires: Date.now() + 1000 }], // about to expire
  ]);
  const restore = setup(records);
  try {
    const certificate = await rtcRoomCertificate("ABCD");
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
    const first = await rtcRoomCertificate("ABCD");
    assertEqual((await rtcRoomCertificate("ABCD")).id, first.id, "kept");
  } finally {
    restore();
  }
});
