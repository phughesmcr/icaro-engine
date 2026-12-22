// A gamepad on the page's own controls (src/platform/browser/pad_nav.ts).

import { assert } from "../../support/assert.ts";
import {
  PAD_BACK,
  PAD_NEXT,
  PAD_PRESS,
  PAD_PREV,
  PAD_SETTLE,
  padFirst,
  type PadLike,
  padNextFocus,
  type PadState,
  padStep,
} from "../../../src/platform/browser/pad_nav.ts";

// A standard-mapping pad with the given buttons down and left stick
const padWith = (down: number[] = [], axes = [0, 0]): PadLike => ({
  connected: true,
  buttons: Array.from({ length: 17 }, (_, i) => ({
    pressed: down.includes(i),
  })),
  axes,
});
const [A, B, START, UP, DOWN] = [0, 1, 9, 12, 13];

Deno.test("padStep: a direction acts going down, a press when let go", () => {
  const state: PadState = { down: null, armed: 0, polls: 0 };
  const step = (pad: PadLike) => padStep(state, pad);
  assert(step(padWith()) === 0, "first poll");
  assert(step(padWith([DOWN])) === PAD_NEXT, "down");
  assert(step(padWith([DOWN])) === 0, "held: once");
  assert(step(padWith([UP])) === PAD_PREV, "up");
  assert(step(padWith()) === 0, "let go of a direction");
  for (const button of [A, START]) {
    assert(step(padWith([button])) === 0, "nothing while held");
    assert(step(padWith([button])) === 0, "still held");
    assert(step(padWith()) === PAD_PRESS, "let go: " + button);
  }
  step(padWith([B]));
  assert(step(padWith()) === PAD_BACK, "B");
});

Deno.test("padStep: the left stick counts past 0.6 until back under 0.3", () => {
  const state: PadState = { down: 0, armed: 0, polls: 0 };
  const stick = (x: number, y: number) => padStep(state, padWith([], [x, y]));
  assert(stick(0, 0.5) === 0, "not far enough");
  assert(stick(0, 0.7) === PAD_NEXT, "down");
  assert(stick(0, 0.4) === 0, "still down");
  assert(stick(0, 0.7) === 0, "not again");
  assert(stick(0, 0) === 0, "centred");
  assert(stick(-0.9, 0) === PAD_PREV, "left");
  assert(stick(0.7, -0.7) === 0, "rolled to a diagonal: still left");
  assert(stick(0, 0) === 0, "centred again");
  assert(stick(0.7, -0.8) === PAD_PREV, "from rest, the larger axis");
});

Deno.test("padStep: a button held before the launcher, or a pad that goes, presses nothing", () => {
  const fresh = (): PadState => ({ down: null, armed: 0, polls: 0 });
  // held since before, as after the menu's Launcher row: listed at the first
  // poll, or a few polls on
  for (const empty of [0, 3]) {
    const state = fresh();
    for (let i = 0; i < empty; i++) padStep(state, null);
    assert(padStep(state, padWith([A])) === 0, "turns up");
    assert(padStep(state, padWith()) === 0, "let go: not ours");
    padStep(state, padWith([A]));
    assert(padStep(state, padWith()) === PAD_PRESS, "the next");
  }

  // much later, a pad turns up because it was pressed
  let state = fresh();
  for (let i = 0; i < PAD_SETTLE; i++) padStep(state, null);
  padStep(state, padWith([A]));
  assert(padStep(state, padWith()) === PAD_PRESS, "its press");

  // unplugged while held
  state = { down: 0, armed: 0, polls: 0 };
  padStep(state, padWith([A]));
  assert(padStep(state, null) === 0, "gone");
  assert(padStep(state, padWith()) === 0, "back, nothing let go");

  // A and Start both down: one press, once both are up
  state = { down: 0, armed: 0, polls: 0 };
  padStep(state, padWith([A, START]));
  assert(padStep(state, padWith([START])) === 0, "one still held");
  assert(padStep(state, padWith()) === PAD_PRESS, "both up");
});

Deno.test("padFirst skips empty slots and unplugged pads", () => {
  const pad = padWith();
  assert(padFirst([null, { ...pad, connected: false }, pad]) === pad, "third");
  assert(padFirst([null]) === null, "none");
});

Deno.test("padNextFocus stops at the ends and starts from either", () => {
  const list = ["a", "b", "c"];
  assert(padNextFocus(list, "a", 1) === "b", "on");
  assert(padNextFocus(list, "c", 1) === null, "end");
  assert(padNextFocus(list, "a", -1) === null, "start");
  assert(padNextFocus(list, null, 1) === "a", "from nowhere, forward");
  assert(padNextFocus(list, "x", -1) === "c", "from nowhere, back");
  assert(padNextFocus([], null, 1) === null, "empty");
});
