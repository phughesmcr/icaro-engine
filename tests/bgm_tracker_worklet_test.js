// Tests for modernized Web Audio (snd_dma.js) and off-thread AudioWorklet
// tracker decoding (bgm_tracker_worklet.js + bgm_tracker.js).

import {
  BGM_CreateTrackerPlayer,
  BGM_SetTrackerLoader,
  BGM_SetWorkletEnabled,
  BGM_WorkletSupported,
} from "../src/platform/browser/bgm_tracker.js";
import { BGM_CreateTrackerProcessorClass } from "../src/platform/browser/bgm_tracker_worklet.js";
import * as cmd from "../src/core/cmd.js";
import * as pak from "../src/core/pak.js";
import * as snd_dma from "../src/core/snd_dma.js";
import { cl } from "../src/games/quake/client.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${expected}, got ${actual}`);
  }
}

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

  const Processor = BGM_CreateTrackerProcessorClass(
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
  const Processor = BGM_CreateTrackerProcessorClass(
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
    BGM_SetWorkletEnabled(true);
    BGM_SetTrackerLoader(() => Promise.resolve(lib));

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
      BGM_WorkletSupported(ctxWithWorklet),
      true,
      "worklet supported",
    );

    const player = await BGM_CreateTrackerPlayer(
      ctxWithWorklet,
      fakeOutput,
      new Uint8Array([1, 2, 3]),
      true,
      null,
    );
    assert(player !== null && player.isWorklet === true, "used worklet player");
    assertEqual(addedUrls.length, 1, "addModule called once");
    assert(
      addedUrls[0].includes("bgm_tracker_worklet.js"),
      "loaded bgm_tracker_worklet.js",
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
    const fallbackPlayer = await BGM_CreateTrackerPlayer(
      ctxFailingWorklet,
      fakeOutput,
      new Uint8Array([1, 2, 3]),
      true,
      null,
    );
    assert(
      fallbackPlayer !== null && fallbackPlayer.isWorklet !== true,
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
    assertEqual(BGM_WorkletSupported(ctxNoWorklet), false, "no worklet");
    const plainPlayer = await BGM_CreateTrackerPlayer(
      ctxNoWorklet,
      fakeOutput,
      new Uint8Array([1, 2, 3]),
      false,
      null,
    );
    assert(
      plainPlayer !== null && plainPlayer.isWorklet !== true,
      "used main-thread fallback when audioWorklet absent",
    );
    plainPlayer.destroy();
  } finally {
    BGM_SetTrackerLoader(null);
    BGM_SetWorkletEnabled(true);
    if (savedWorkletNode === undefined) delete globalThis.AudioWorkletNode;
    else globalThis.AudioWorkletNode = savedWorkletNode;
  }
});

// 8-bit mono PCM WAV helper for snd_dma tests
function makeWav(rate, samples, loopstart = -1) {
  const cue = loopstart >= 0 ? 8 + 28 : 0;
  const bytes = new Uint8Array(12 + 8 + 16 + cue + 8 + samples + (samples & 1));
  const view = new DataView(bytes.buffer);
  const tag = (ofs, s) => {
    for (let i = 0; i < 4; i++) bytes[ofs + i] = s.charCodeAt(i);
  };
  tag(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  tag(8, "WAVE");
  let p = 12;
  tag(p, "fmt ");
  view.setUint32(p + 4, 16, true);
  view.setUint16(p + 8, 1, true);
  view.setUint16(p + 10, 1, true);
  view.setUint32(p + 12, rate, true);
  view.setUint32(p + 16, rate, true);
  view.setUint16(p + 20, 1, true);
  view.setUint16(p + 22, 8, true);
  p += 24;
  if (cue) {
    tag(p, "cue ");
    view.setUint32(p + 4, 28, true);
    view.setUint32(p + 8, 1, true);
    view.setUint32(p + 32, loopstart, true);
    p += cue;
  }
  tag(p, "data");
  view.setUint32(p + 4, samples, true);
  for (let i = 0; i < samples; i++) bytes[p + 8 + i] = 128;
  return bytes;
}

Deno.test("snd_dma uses latencyHint interactive, 3-node StereoPannerNode graph, and setTargetAtTime ramping", () => {
  // Check SND_SpatialGainPan math directly
  const centered = snd_dma.SND_SpatialGainPan(255, 255, { gain: 0, pan: 0 });
  assertEqual(centered.gain, 1, "centered gain");
  assertEqual(centered.pan, 0, "centered pan");

  const hardRight = snd_dma.SND_SpatialGainPan(0, 255, { gain: 0, pan: 0 });
  assertEqual(hardRight.gain, 1, "hard right gain");
  assertEqual(hardRight.pan, 1, "hard right pan");

  const hardLeft = snd_dma.SND_SpatialGainPan(255, 0, { gain: 0, pan: 0 });
  assertEqual(hardLeft.gain, 1, "hard left gain");
  assertEqual(hardLeft.pan, -1, "hard left pan");

  const silent = snd_dma.SND_SpatialGainPan(0, 0, { gain: 0, pan: 0 });
  assertEqual(silent.gain, 0, "silent gain");
  assertEqual(silent.pan, 0, "silent pan");

  const wav = makeWav(11025, 400, 0);
  pak.COM_AddPack({
    filename: "modern_audio.pak",
    files: [{ name: "sound/modern/hum.wav", filepos: 0, filelen: wav.length }],
    data: wav.buffer,
  });

  cmd.Cbuf_Init();
  cmd.Cmd_Init();

  let ctorOpts = null;
  let mergerCalls = 0;
  let pannerCalls = 0;
  const gainTargets = [];
  const panTargets = [];
  const connections = [];

  class ModernAudioContext {
    constructor(opts) {
      ctorOpts = opts;
      this.state = "running";
      this.sampleRate = 48000;
      this.currentTime = 1.25;
      this.destination = { id: "dest" };
    }
    createGain() {
      const node = {
        id: "gain",
        gain: {
          value: 1,
          setTargetAtTime(val, start, tc) {
            this.value = val;
            gainTargets.push({ val, start, tc });
          },
        },
        connect(target) {
          connections.push(["gain", target.id]);
        },
      };
      return node;
    }
    createStereoPanner() {
      pannerCalls++;
      return {
        id: "panner",
        pan: {
          value: 0,
          setTargetAtTime(val, start, tc) {
            this.value = val;
            panTargets.push({ val, start, tc });
          },
        },
        connect(target) {
          connections.push(["panner", target.id]);
        },
      };
    }
    createChannelMerger() {
      mergerCalls++;
      return { id: "merger", connect() {} };
    }
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        getChannelData: () => data,
      };
    }
    createBufferSource() {
      return {
        id: "source",
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        connect(target) {
          connections.push(["source", target.id]);
        },
        start() {},
        stop() {},
      };
    }
    suspend() {
      return Promise.resolve();
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  const hadWindow = "window" in globalThis;
  const oldWindow = globalThis.window;
  const oldView = cl.viewentity;
  globalThis.window = { AudioContext: ModernAudioContext };
  cl.viewentity = 1;

  try {
    snd_dma.S_Init();
    assert(ctorOpts !== null, "AudioContext received options");
    assertEqual(
      ctorOpts.latencyHint,
      "interactive",
      "AudioContext constructed with latencyHint interactive",
    );

    const sfx = snd_dma.S_PrecacheSound("modern/hum.wav");
    // Place sound to the listener's right (+Y with right = [0, 1, 0])
    snd_dma.S_StartSound(2, 1, sfx, new Float32Array([0, 100, 0]), 1.0, 1.0);
    assertEqual(pannerCalls, 1, "created StereoPannerNode");
    assertEqual(mergerCalls, 0, "did not create legacy ChannelMerger");

    // Verify 3-node voice wiring: source -> gain -> panner -> masterGain
    const voiceEdges = connections.slice(-3).map((e) => e.join("->")).join(",");
    assertEqual(
      voiceEdges,
      "source->gain,gain->panner,panner->gain",
      "3-node graph: source -> gain -> StereoPannerNode -> masterGain",
    );

    // Live spatialization update ramps gain and pan via setTargetAtTime(val, now, 0.01)
    gainTargets.length = 0;
    panTargets.length = 0;
    snd_dma.S_Update(
      new Float32Array([0, 0, 0]),
      new Float32Array([1, 0, 0]),
      new Float32Array([0, 1, 0]),
      new Float32Array([0, 0, 1]),
    );
    assert(gainTargets.length >= 2, "masterGain + voice gain ramped");
    assert(panTargets.length >= 1, "voice pan ramped");
    assertEqual(
      panTargets[0].start,
      1.25,
      "ramped at audioContext.currentTime",
    );
    assertEqual(panTargets[0].tc, 0.01, "timeConstant is 0.01s");
    assert(panTargets[0].val > 0.5, "sound to the right panned positive");
  } finally {
    cl.viewentity = oldView;
    snd_dma.S_StopAllSounds(true);
    snd_dma.S_Shutdown();
    if (hadWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
});
