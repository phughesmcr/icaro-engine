// The key numbers a client program sees (qc.ts): DarkPlaces' codes, as
// Quakespasm-Spiked's Key_NativeToQC and Key_QCToNative.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import { keyNativeToQC, keyQCToNative } from "../../../src/console/keys/qc.ts";
import {
  K_ABUTTON,
  K_AUX1,
  K_AUX32,
  K_ESCAPE,
  K_F1,
  K_F12,
  K_JOY1,
  K_KP_ENTER,
  K_KP_INS,
  K_MOUSE1,
  K_MWHEELUP,
  K_RTRIGGER,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  KEY_COUNT,
} from "../../../src/platform/key_codes.ts";

Deno.test("key_qc: ASCII is as it is and named keys have DarkPlaces' codes", () => {
  assertEqual(keyNativeToQC(97), 97);
  assertEqual(keyNativeToQC(K_TAB), 9);
  assertEqual(keyNativeToQC(K_ESCAPE), 27);
  assertEqual(keyNativeToQC(K_SPACE), 32);
  assertEqual(keyNativeToQC(K_UPARROW), 128);
  assertEqual(keyNativeToQC(K_F1), 135);
  assertEqual(keyNativeToQC(K_F12), 146);
  assertEqual(keyNativeToQC(K_MOUSE1), 512);
  assertEqual(keyNativeToQC(K_MWHEELUP), 515);
  assertEqual(keyNativeToQC(K_JOY1), 768);
  assertEqual(keyNativeToQC(K_AUX1), 784);
  assertEqual(keyNativeToQC(K_AUX32), 815);
  assertEqual(keyNativeToQC(K_ABUTTON), 826);
  assertEqual(keyNativeToQC(K_RTRIGGER), 831);
  assertEqual(keyNativeToQC(K_KP_INS), 157);
  assertEqual(keyNativeToQC(K_KP_ENTER), 172);
});

Deno.test("key_qc: a key with no code is offered as its negative, which maps back", () => {
  const unnamed = 160; // K_PADDLE3: QSS has no code for it
  assertEqual(keyNativeToQC(unnamed), -unnamed);
  assertEqual(keyQCToNative(-unnamed), unnamed);
  assertEqual(keyQCToNative(-4000), -1);
  assertEqual(keyQCToNative(4000), -1);
});

Deno.test("key_qc: every named key makes the round trip", () => {
  for (let native = 0; native < KEY_COUNT; native++) {
    assertEqual(keyQCToNative(keyNativeToQC(native)), native, "key " + native);
  }
});
