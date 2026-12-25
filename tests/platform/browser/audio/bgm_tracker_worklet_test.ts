// Tests for off-thread AudioWorklet tracker decoding (bgm_tracker_worklet.ts
// + bgm_tracker.ts).

import {
  assert,
  assertEqual,
  assertExists,
  assertInstanceOf,
} from "../../../support/assert.ts";
import { fakeLibopenmpt } from "../../../support/fake_libopenmpt.ts";
import { openAudioContext } from "../../../support/open_audio_context.ts";
import { stubGlobal } from "../../../support/stub_global.ts";
import {
  bgmCreateTrackerPlayer,
  type BGMOpenMPT,
  bgmSetTrackerLoader,
  bgmSetWorkletEnabled,
  BGMTrackerPlayer,
  bgmWorkletSupported,
  BGMWorkletTrackerPlayer,
} from "../../../../src/platform/browser/audio/bgm_tracker.ts";
import { bgmCreateTrackerProcessorClass } from "../../../../src/platform/browser/audio/bgm_tracker_worklet.ts";

/** One end of a MessageChannel, delivering in a microtask */
class FakePort {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  peer: FakePort | null = null;

  postMessage(data: unknown) {
    const target = this.peer;
    queueMicrotask(() => {
      target?.onmessage?.({ data });
    });
  }
}

function makePortPair(): [FakePort, FakePort] {
  const a = new FakePort();
  const b = new FakePort();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/** A tracker processor on `port`, as the audio thread would make it */
function makeProcessor(port: FakePort, loadLib: () => Promise<BGMOpenMPT>) {
  const Processor = bgmCreateTrackerProcessorClass(
    class {
      readonly port = port;
    },
    loadLib,
    () => 48000,
  );
  return new Processor();
}

/** What the processor posts back */
interface ProcessorReply {
  type: string;
  ok?: boolean;
}

const flush = () => new Promise((r) => setTimeout(r, 10));

Deno.test("AudioWorklet tracker processor decodes PCM off-thread, pauses, jumps, ends, and frees memory", async () => {
  const lib = fakeLibopenmpt(200);
  const [mainPort, workletPort] = makePortPair();
  const received: ProcessorReply[] = [];
  // a message's data is unknown until its receiver says what it expects
  mainPort.onmessage = (e) => received.push(e.data as ProcessorReply);

  const proc = makeProcessor(workletPort, () => Promise.resolve(lib));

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
  const lib = fakeLibopenmpt(48000);

  const addedUrls: string[] = [];
  let connectedTo: unknown = null;
  let disconnected = false;
  let activeProcessor: unknown = null;

  class FakeAudioWorkletNode {
    readonly name: string;
    readonly port: FakePort;

    constructor(_ctx: unknown, name: string) {
      const [nodePort, procPort] = makePortPair();
      this.name = name;
      this.port = nodePort;
      activeProcessor = makeProcessor(procPort, () => Promise.resolve(lib));
    }
    connect(target: unknown) {
      connectedTo = target;
    }
    disconnect() {
      disconnected = true;
    }
  }
  const noError = () => {
    throw new Error("the player reported a failure");
  };

  using _node = stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
  try {
    bgmSetWorkletEnabled(true);
    bgmSetTrackerLoader(() => Promise.resolve(lib));

    // 1) AudioWorklet available: loads worklet module & creates AudioWorkletNode
    const fakeOutput = { kind: "gain" };
    const ctxWithWorklet = openAudioContext({
      sampleRate: 48000,
      currentTime: 0,
      destination: fakeOutput,
      audioWorklet: {
        addModule(url: string) {
          addedUrls.push(url);
          return Promise.resolve();
        },
      },
    });
    assertEqual(
      bgmWorkletSupported(ctxWithWorklet),
      true,
      "worklet supported",
    );

    const player = await bgmCreateTrackerPlayer(
      ctxWithWorklet,
      ctxWithWorklet.destination,
      new Uint8Array([1, 2, 3]),
      true,
      null,
      noError,
    );
    assertInstanceOf(player, BGMWorkletTrackerPlayer, "used worklet player");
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
    const fallbackSources: object[] = [];
    const ctxFailingWorklet = openAudioContext({
      sampleRate: 48000,
      currentTime: 0,
      destination: fakeOutput,
      audioWorklet: {
        addModule() {
          return Promise.reject(new Error("blocked"));
        },
      },
      createBuffer: (ch: number, len: number) => ({
        ch,
        len,
        copyToChannel() {},
      }),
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
    });
    const fallbackPlayer = await bgmCreateTrackerPlayer(
      ctxFailingWorklet,
      ctxFailingWorklet.destination,
      new Uint8Array([1, 2, 3]),
      true,
      null,
      noError,
    );
    assertInstanceOf(
      fallbackPlayer,
      BGMTrackerPlayer,
      "fell back to main-thread BGM_TrackerPlayer when addModule failed",
    );
    fallbackPlayer.resume();
    assert(fallbackSources.length > 0, "main-thread fallback scheduled chunks");
    fallbackPlayer.destroy();

    // 3) Fallback when ctx has no audioWorklet at all
    const ctxNoWorklet = openAudioContext({
      sampleRate: 48000,
      currentTime: 0,
      destination: fakeOutput,
      createBuffer: (ch: number, len: number) => ({
        ch,
        len,
        copyToChannel() {},
      }),
      createBufferSource: () => ({
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      }),
    });
    assertEqual(bgmWorkletSupported(ctxNoWorklet), false, "no worklet");
    const plainPlayer = await bgmCreateTrackerPlayer(
      ctxNoWorklet,
      ctxNoWorklet.destination,
      new Uint8Array([1, 2, 3]),
      false,
      null,
      noError,
    );
    assertInstanceOf(
      plainPlayer,
      BGMTrackerPlayer,
      "used main-thread fallback when audioWorklet absent",
    );
    plainPlayer.destroy();
  } finally {
    bgmSetTrackerLoader(null);
    bgmSetWorkletEnabled(true);
  }
});

Deno.test("a tracker worklet that fails falls back while loading, and reports it after", async () => {
  const lib = fakeLibopenmpt(48000);
  // what the processor does with the module
  let outcome: "open" | "reject" | "crash" = "open";
  const loadLib = () =>
    Promise.resolve(
      outcome === "reject" ?
        {
          ...lib,
          _openmpt_module_create_from_memory2() {
            throw new Error("out of memory");
          },
        } :
        lib,
    );

  class FailingNode {
    static last: FailingNode | null = null;
    readonly port: FakePort;
    onprocessorerror: (() => void) | null = null;
    disconnected = false;

    constructor() {
      const [nodePort, procPort] = makePortPair();
      this.port = nodePort;
      FailingNode.last = this;
      if (outcome === "crash") {
        // the processor's constructor threw: nothing answers the port
        setTimeout(() => this.crash(), 0);
      } else {
        makeProcessor(procPort, loadLib);
      }
    }
    connect() {}
    disconnect() {
      this.disconnected = true;
    }
    /** The processor threw, as the browser reports it */
    crash() {
      assertExists(this.onprocessorerror, "listens for a failure");
      this.onprocessorerror();
    }
  }
  using _node = stubGlobal("AudioWorkletNode", FailingNode);
  const ctx = openAudioContext({
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    audioWorklet: { addModule: () => Promise.resolve() },
    createBuffer: () => ({ copyToChannel() {} }),
  });
  let errors = 0;
  const create = () =>
    bgmCreateTrackerPlayer(
      ctx,
      ctx.destination,
      new Uint8Array([1, 2, 3]),
      true,
      null,
      () => errors++,
    );

  try {
    bgmSetTrackerLoader(() => Promise.resolve(lib));

    for (outcome of ["crash", "reject"] as const) {
      const player = await create();
      assertInstanceOf(
        player,
        BGMTrackerPlayer,
        outcome + ": the main thread plays it",
      );
      assertEqual(
        FailingNode.last?.disconnected,
        true,
        outcome + ": node disconnected",
      );
      player.destroy();
    }
    assertEqual(errors, 0, "a failed load is not a failed player");

    outcome = "open";
    const player = await create();
    assertInstanceOf(player, BGMWorkletTrackerPlayer, "worklet player");
    const node = FailingNode.last;
    assertExists(node);
    node.crash();
    assertEqual(errors, 1, "a failure while playing is reported");
    player.destroy();
    assertEqual(node.onprocessorerror, null, "and not after destroy");
  } finally {
    bgmSetTrackerLoader(null);
  }
});
