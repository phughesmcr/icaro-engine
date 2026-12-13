// Tests for off-thread AudioWorklet tracker decoding (bgm_tracker_worklet.ts
// + bgm_tracker.ts).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual } from "../../../support/assert.ts";
import {
  bgmCreateTrackerPlayer,
  bgmSetTrackerLoader,
  bgmSetWorkletEnabled,
  BGMTrackerPlayer,
  bgmWorkletSupported,
  BGMWorkletTrackerPlayer,
} from "../../../../src/platform/browser/audio/bgm_tracker.ts";
import { bgmCreateTrackerProcessorClass } from "../../../../src/platform/browser/audio/bgm_tracker_worklet.ts";

function makeFakeLib(lengthFrames) {
  const memory = new ArrayBuffer(1 << 18);
  let top = 16;
  const lib = {
    HEAPU8: new Uint8Array(memory),
    HEAPF32: new Float32Array(memory),
    modules: 0,
    destroyed: 0,
    freed: 0,
    repeat: null,
    played: 0,
    jumps: [],
    _malloc(n) {
      const p = top;
      top += (n + 7) & ~7;
      return p;
    },
    _free() {
      lib.freed++;
    },
    _openmpt_module_create_from_memory2(ptr) {
      if (lib.HEAPU8[ptr] === 0) return 0;
      lib.modules++;
      return 42;
    },
    _openmpt_module_destroy() {
      lib.destroyed++;
    },
    _openmpt_module_set_repeat_count(_mod, n) {
      lib.repeat = n;
    },
    _openmpt_module_get_position_seconds() {
      return lib.played / 48000;
    },
    _openmpt_module_set_position_seconds(_mod, s) {
      lib.played = Math.round(s * 48000);
    },
    _openmpt_module_set_position_order_row(_mod, order, row) {
      lib.jumps.push([order, row]);
      lib.played = 0;
    },
    _openmpt_module_read_float_stereo(_mod, _rate, count, leftPtr, rightPtr) {
      const n = lib.repeat === -1 ?
        count :
        Math.max(0, Math.min(count, lengthFrames - lib.played));
      const l = lib.HEAPF32.subarray(leftPtr >> 2, (leftPtr >> 2) + n);
      const r = lib.HEAPF32.subarray(rightPtr >> 2, (rightPtr >> 2) + n);
      for (let i = 0; i < n; i++) {
        l[i] = 0.25;
        r[i] = -0.5;
      }
      lib.played += n;
      return n;
    },
  };
  return lib;
}

function makePortPair() {
  const mk = () => ({
    onmessage: null,
    peer: null,
    postMessage(data) {
      const target = this.peer;
      queueMicrotask(() => {
        target?.onmessage?.({ data });
      });
    },
  });
  const a = mk();
  const b = mk();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

const flush = () => new Promise((r) => setTimeout(r, 10));

Deno.test("AudioWorklet tracker processor decodes PCM off-thread, pauses, jumps, ends, and frees memory", async () => {
  const lib = makeFakeLib(200);
  const [mainPort, workletPort] = makePortPair();
  const received = [];
  mainPort.onmessage = (e) => received.push(e.data);

  class MockBase {
    constructor() {
      this.port = workletPort;
    }
  }

  const Processor = bgmCreateTrackerProcessorClass(
    MockBase,
    () => Promise.resolve(lib),
    () => 48000,
  );
  const proc = new Processor({});

  // Load module
  mainPort.postMessage({
    type: "load",
    bytes: new Uint8Array([1, 2, 3, 4]).buffer,
    loop: false,
  });
  await flush();
  assertEqual(received.length, 1, "loaded reply received");
  assertEqual(received[0].type, "loaded", "loaded type");
  assertEqual(received[0].ok, true, "loaded ok");
  assertEqual(lib.repeat, 0, "no loop");

  // While paused, outputs are zeroed
  const left = new Float32Array(128).fill(9);
  const right = new Float32Array(128).fill(9);
  assertEqual(proc.process([], [[left, right]]), true, "stays alive");
  assertEqual(left[0], 0, "paused left zeroed");
  assertEqual(right[0], 0, "paused right zeroed");

  // Resume renders first 128 frames
  mainPort.postMessage({ type: "resume" });
  await flush();
  assertEqual(proc.process([], [[left, right]]), true, "renders quantum 1");
  assertEqual(left[0], 0.25, "decoded left sample");
  assertEqual(right[0], -0.5, "decoded right sample");

  // Second quantum renders remaining 72 frames, zeroes tail, posts ended
  assertEqual(proc.process([], [[left, right]]), true, "renders quantum 2");
  assertEqual(left[71], 0.25, "last rendered sample");
  assertEqual(left[72], 0, "tail zeroed");
  await flush();
  assert(
    received.some((m) => m.type === "ended"),
    "posted ended message",
  );

  // Jump resets playback; loop updates repeat count; destroy frees WASM memory
  mainPort.postMessage({ type: "loop", loop: true });
  mainPort.postMessage({ type: "jump", order: 2 });
  await flush();
  assertEqual(lib.repeat, -1, "repeat set to -1");
  assertEqual(lib.jumps[0].join(","), "2,0", "jump to order 2 row 0");

  mainPort.postMessage({ type: "destroy" });
  await flush();
  assertEqual(
    proc.process([], [[left, right]]),
    false,
    "stopped after destroy",
  );
  assertEqual(lib.destroyed, 1, "module destroyed");
  assert(lib.freed >= 2, "WASM sample buffers freed");
});

Deno.test("BGM_CreateTrackerPlayer uses AudioWorklet when available and falls back cleanly when unavailable or failing", async () => {
  const lib = makeFakeLib(48000);
  const savedWorkletNode = globalThis.AudioWorkletNode;
  const Processor = bgmCreateTrackerProcessorClass(
    class {
      constructor(opts) {
        this.port = opts._port;
      }
    },
    () => Promise.resolve(lib),
    () => 48000,
  );

  const addedUrls = [];
  let connectedTo = null;
  let disconnected = false;
  let activeProcessor = null;

  class FakeAudioWorkletNode {
    constructor(_ctx, name) {
      const [nodePort, procPort] = makePortPair();
      this.name = name;
      this.port = nodePort;
      activeProcessor = new Processor({ _port: procPort });
    }
    connect(target) {
      connectedTo = target;
    }
    disconnect() {
      disconnected = true;
    }
  }

  try {
    globalThis.AudioWorkletNode = FakeAudioWorkletNode;
    bgmSetWorkletEnabled(true);
    bgmSetTrackerLoader(() => Promise.resolve(lib));

    // 1) AudioWorklet available: loads worklet module & creates AudioWorkletNode
    const ctxWithWorklet = {
      sampleRate: 48000,
      currentTime: 0,
      audioWorklet: {
        addModule(url) {
          addedUrls.push(url);
          return Promise.resolve();
        },
      },
    };
    const fakeOutput = { kind: "gain" };
    assertEqual(
      bgmWorkletSupported(ctxWithWorklet),
      true,
      "worklet supported",
    );

    const player = await bgmCreateTrackerPlayer(
      ctxWithWorklet,
      fakeOutput,
      new Uint8Array([1, 2, 3]),
      true,
      null,
    );
    assert(player instanceof BGMWorkletTrackerPlayer, "used worklet player");
    assertEqual(addedUrls.length, 1, "addModule called once");
    assert(
      addedUrls[0].includes("bgm_tracker_worklet.ts"),
      "loaded bgm_tracker_worklet.ts",
    );
    assertEqual(
      connectedTo,
      fakeOutput,
      "connected AudioWorkletNode to output",
    );
    assert(activeProcessor !== null, "processor instantiated");

    player.resume();
    player.pause();
    player.setLoop(false);
    player.jump(1);
    player.pump(); // no-op
    player.destroy();
    await flush();
    assertEqual(disconnected, true, "worklet node disconnected on destroy");

    // 2) Fallback when audioWorklet.addModule rejects (e.g. CSP / non-secure)
    const fallbackSources = [];
    const ctxFailingWorklet = {
      sampleRate: 48000,
      currentTime: 0,
      audioWorklet: {
        addModule() {
          return Promise.reject(new Error("blocked"));
        },
      },
      createBuffer: (ch, len) => ({ ch, len, copyToChannel() {} }),
      createBufferSource: () => {
        const s = {
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
        };
        fallbackSources.push(s);
        return s;
      },
    };
    const fallbackPlayer = await bgmCreateTrackerPlayer(
      ctxFailingWorklet,
      fakeOutput,
      new Uint8Array([1, 2, 3]),
      true,
      null,
    );
    assert(
      fallbackPlayer instanceof BGMTrackerPlayer,
      "fell back to main-thread BGM_TrackerPlayer when addModule failed",
    );
    fallbackPlayer.resume();
    assert(fallbackSources.length > 0, "main-thread fallback scheduled chunks");
    fallbackPlayer.destroy();

    // 3) Fallback when ctx has no audioWorklet at all
    const ctxNoWorklet = {
      sampleRate: 48000,
      currentTime: 0,
      createBuffer: (ch, len) => ({ ch, len, copyToChannel() {} }),
      createBufferSource: () => ({
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      }),
    };
    assertEqual(bgmWorkletSupported(ctxNoWorklet), false, "no worklet");
    const plainPlayer = await bgmCreateTrackerPlayer(
      ctxNoWorklet,
      fakeOutput,
      new Uint8Array([1, 2, 3]),
      false,
      null,
    );
    assert(
      plainPlayer instanceof BGMTrackerPlayer,
      "used main-thread fallback when audioWorklet absent",
    );
    plainPlayer.destroy();
  } finally {
    bgmSetTrackerLoader(null);
    bgmSetWorkletEnabled(true);
    if (savedWorkletNode === undefined) delete globalThis.AudioWorkletNode;
    else globalThis.AudioWorkletNode = savedWorkletNode;
  }
});

Deno.test("a tracker worklet that fails falls back while loading, and reports it after", async () => {
  const savedWorkletNode = globalThis.AudioWorkletNode;
  const lib = makeFakeLib(48000);
  let node = null;
  // what the processor does with the module: "open", "reject" or "crash"
  let outcome = "open";

  const Processor = bgmCreateTrackerProcessorClass(
    class {
      constructor(opts) {
        this.port = opts._port;
      }
    },
    () =>
      Promise.resolve(
        outcome === "reject" ?
          {
            ...lib,
            _openmpt_module_create_from_memory2() {
              throw new Error("out of memory");
            },
          } :
          lib,
      ),
    () => 48000,
  );

  globalThis.AudioWorkletNode = class {
    constructor() {
      const [nodePort, procPort] = makePortPair();
      this.port = nodePort;
      this.onprocessorerror = null;
      this.disconnected = false;
      node = this;
      if (outcome === "crash") {
        // the processor's constructor threw: nothing answers the port
        setTimeout(() => this.onprocessorerror(), 0);
      } else {
        new Processor({ _port: procPort });
      }
    }
    connect() {}
    disconnect() {
      this.disconnected = true;
    }
  };
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    audioWorklet: { addModule: () => Promise.resolve() },
    createBuffer: () => ({ copyToChannel() {} }),
  };
  let errors = 0;
  const create = () =>
    bgmCreateTrackerPlayer(
      ctx,
      {},
      new Uint8Array([1, 2, 3]),
      true,
      null,
      () => errors++,
    );

  try {
    bgmSetTrackerLoader(() => Promise.resolve(lib));

    for (outcome of ["crash", "reject"]) {
      const player = await create();
      assert(
        player instanceof BGMTrackerPlayer,
        outcome + ": the main thread plays it",
      );
      assertEqual(node.disconnected, true, outcome + ": node disconnected");
      player.destroy();
    }
    assertEqual(errors, 0, "a failed load is not a failed player");

    outcome = "open";
    const player = await create();
    assert(player instanceof BGMWorkletTrackerPlayer, "worklet player");
    node.onprocessorerror();
    assertEqual(errors, 1, "a failure while playing is reported");
    player.destroy();
    assertEqual(node.onprocessorerror, null, "and not after destroy");
  } finally {
    bgmSetTrackerLoader(null);
    if (savedWorkletNode === undefined) delete globalThis.AudioWorkletNode;
    else globalThis.AudioWorkletNode = savedWorkletNode;
  }
});
