/// <reference lib="dom" />
// Origin: Icaro
// A gamepad on the page's own controls (web-only, no C source): the launcher
// (apps/web/src/launcher.ts) and the Game data panel (game_data_panel.ts). The D-pad and
// the left stick move the focus, A or Start presses, B goes back. The launcher
// polls the pad itself, before the engine loads, so this imports nothing. Over
// the game, input/gamepad.ts polls it and gives it to padNav.take.

/** What is read of a Gamepad */
export interface PadLike {
  readonly connected: boolean;
  readonly buttons: ArrayLike<{ readonly pressed: boolean } | undefined>;
  readonly axes: ArrayLike<number | undefined>;
}

/**
 * Who has the pad: while take is set, input/gamepad.ts calls it once a frame with
 * the pad (null when there is none) and sends the game nothing. A button held
 * as take is set or cleared does nothing on the other side until it is let go.
 */
export const padNav: { take: ((pad: PadLike | null) => void) | null } = {
  take: null,
};

/** padStep's actions, as bits */
export const PAD_PREV = 1;
export const PAD_NEXT = 2;
export const PAD_PRESS = 4;
export const PAD_BACK = 8;

/** padStep's memory, { down: null, armed: 0, polls: 0 } to begin */
export interface PadState {
  /** What was down at the last poll, null when no pad was listed */
  down: number | null;
  /** PRESS and BACK seen going down, which act when let go */
  armed: number;
  /** Polls so far */
  polls: number;
}

// A browser may list a pad only some polls after the page opens. One that
// turns up this soon (a second of frames at 60 Hz) may be held from before the
// launcher or the panel.
export const PAD_SETTLE = 60;

// Standard mapping, as input/gamepad.ts reads it: 0 A, 1 B, 9 Start, 12-15 D-pad
// up, down, left, right; axes 0 and 1 the left stick. A stick counts past 0.6
// and until it is back under 0.3.
function padDown(pad: PadLike, was: number): number {
  const down = (i: number) => pad.buttons[i]?.pressed === true;
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  const next = (was & PAD_NEXT) !== 0 ? 0.3 : 0.6;
  const prev = (was & PAD_PREV) !== 0 ? 0.3 : 0.6;
  let up = x < -prev || y < -prev;
  let on = x > next || y > next;
  // a diagonal asks for both: a held stick keeps its way, one from rest takes
  // its larger axis
  if (up && on) {
    const held = was & (PAD_PREV | PAD_NEXT);
    on = held === PAD_NEXT ||
      (held !== PAD_PREV && (Math.abs(x) > Math.abs(y) ? x : y) > 0);
    up = !on;
  }
  let bits = 0;
  if (down(12) || down(14) || up) bits |= PAD_PREV;
  if (down(13) || down(15) || on) bits |= PAD_NEXT;
  if (down(0) || down(9)) bits |= PAD_PRESS;
  if (down(1)) bits |= PAD_BACK;
  return bits;
}

/** The first connected pad, as the game picks it, or null. */
export function padFirst(
  pads: ArrayLike<PadLike | null>,
): PadLike | null {
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (pad !== null && pad !== undefined && pad.connected) return pad;
  }
  return null;
}

/**
 * One poll of the pad: the PAD_* actions it asks for. A direction acts as it
 * goes down. PRESS and BACK act as they are let go, so the game, which starts
 * with no memory of the pad, never sees the button that started it still held;
 * and only for a press seen going down here. What a pad already holds when it
 * turns up within PAD_SETTLE polls does nothing, since it may be held since
 * before (the menu's Launcher or Game data row). Later, a pad turns up because
 * a button was pressed.
 */
export function padStep(state: PadState, pad: PadLike | null): number {
  state.polls++;
  const was = state.down;
  const down = pad === null ? null : padDown(pad, was ?? 0);
  state.down = down;
  // a pad that goes away lets nothing go
  if (down === null || (was === null && state.polls <= PAD_SETTLE)) {
    state.armed = 0;
    return 0;
  }
  const pressed = down & ~(was ?? 0);
  const released = (was ?? 0) & ~down & state.armed;
  state.armed = (state.armed | pressed) & down & (PAD_PRESS | PAD_BACK);
  return (pressed & (PAD_PREV | PAD_NEXT)) | released;
}

/**
 * The control one step (1 or -1) from current in controls, or null past either
 * end. From anywhere else, the first or the last.
 */
export function padNextFocus<T>(
  controls: readonly T[],
  current: T | null,
  step: 1 | -1,
): T | null {
  const at = current === null ? -1 : controls.indexOf(current);
  if (at === -1) {
    return controls[step === 1 ? 0 : controls.length - 1] ?? null;
  }
  return controls[at + step] ?? null;
}

/** What padAct works on */
export interface PadPage<T extends HTMLElement> {
  /** The element that scrolls */
  readonly root: HTMLElement;
  /** What the focus moves through, in the page's order */
  controls(): readonly T[];
  focused(): Element | null;
  focusOn(el: T): void;
  /** The control to show when A is pressed with the focus on none */
  main(): T | null;
  press(el: T): void;
  back(): void;
}

/** Does what padStep asks for. */
export function padAct<T extends HTMLElement>(
  actions: number,
  page: PadPage<T>,
): void {
  if (actions === 0) return;
  const list = page.controls();
  const focused = page.focused() as T | null;
  const at = focused !== null && list.includes(focused) ? focused : null;
  if (actions & (PAD_PREV | PAD_NEXT)) {
    const step = actions & PAD_NEXT ? 1 : -1;
    const next = padNextFocus(list, at, step);
    // past the end there may be text left to read
    if (next !== null) page.focusOn(next);
    else page.root.scrollBy?.(0, step * page.root.clientHeight / 2);
  }
  if (actions & PAD_PRESS) {
    // with the focus nowhere, show where it goes before pressing it
    if (at !== null) page.press(at);
    else {
      const main = page.main();
      if (main !== null) page.focusOn(main);
    }
  }
  if (actions & PAD_BACK) page.back();
}

/**
 * Whether the browser counts a recent key, click or tap as the person's own
 * (user activation, which a gamepad button doesn't give)
 */
export function padUserActive(): boolean {
  return globalThis.navigator?.userActivation?.isActive === true;
}

/**
 * A pad's press on el, which needs the person's own press (a file picker, a new
 * tab): clicks it where active (padUserActive) allows, else says so rather than
 * do nothing.
 */
export function padNeedsPress(
  el: HTMLElement,
  active: boolean,
  say: (text: string) => void,
  what: string,
): void {
  if (active) {
    el.click();
    return;
  }
  say(
    "To " + what + ", press Enter on a keyboard, click or tap: the " +
      "browser doesn't let a gamepad do it.",
  );
}
