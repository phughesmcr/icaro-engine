/// <reference lib="dom" />
// Origin: Icaro
// The note on an upright screen that turning it widens the view

import { touchState } from "./touch_state.ts";
import { keepPressFromGame, NO_EL } from "./touch_dom.ts";
import { touchUpright } from "./touch_cvars.ts";

const NOTE_MS = 5000; // on screen this long at most

// Below the HUD and the hints, above the crosshair. Shown once a session: a
// tap or NOTE_MS puts it away.
let note: HTMLElement = NO_EL;
let noteDone = false;
let noteTimer: ReturnType<typeof setTimeout> | 0 = 0;

/** Builds the note (touchCreateUI) */
export function touchCreatePortraitPrompt(container: HTMLElement): void {
  note = document.createElement("button");
  note.id = "touch-portrait";
  (note as HTMLButtonElement).type = "button";
  note.textContent = "Turn your phone for a wider view";
  note.style.cssText = `
		position: fixed;
		display: none;
		top: calc(env(safe-area-inset-top, 0px) + 130px);
		left: 50%;
		transform: translateX(-50%);
		width: max-content;
		max-width: 90%;
		padding: 8px 12px;
		border-radius: 8px;
		background: rgba(0, 0, 0, 0.7);
		border: 1px solid rgba(255, 255, 255, 0.35);
		color: white;
		font: 14px/1.3 sans-serif;
		z-index: 202;
		pointer-events: auto;
		touch-action: manipulation;
		user-select: none;
		-webkit-user-select: none;
		cursor: pointer;
	`;

  keepPressFromGame(note);
  note.addEventListener("click", touchDismissPortraitPrompt);
  container.appendChild(note);
}

function touchDismissPortraitPrompt(): void {
  noteDone = true;
  if (noteTimer !== 0) clearTimeout(noteTimer);
  noteTimer = 0;
  touchUpdatePortraitPrompt();
}

/**
 * Show the note while the game controls are up (touch mode, in game), the
 * window is upright and it has not had its turn. Menus, the console and
 * landscape hide it. Called on enable, disable, resize and rotation.
 */
export function touchUpdatePortraitPrompt() {
  const show = touchState.enabled === true && !noteDone && touchUpright();
  note.style.display = show ? "block" : "none";
  if (show && noteTimer === 0) {
    noteTimer = setTimeout(touchDismissPortraitPrompt, NOTE_MS);
  }
}
