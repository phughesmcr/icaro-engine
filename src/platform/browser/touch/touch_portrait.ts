/// <reference lib="dom" />
// Origin: Icaro
// The note on an upright screen that turning it widens the view

import { hintsPlaying } from "./touch_hints.ts";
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
 * Show the note in a level, while the window is upright and it has not had its
 * turn: its time starts then, not on a loading screen. Menus, the console and
 * landscape hide it. Called every frame, and on enable, disable and resize.
 */
export function touchUpdatePortraitPrompt() {
  if (note === null) return;
  const show = !noteDone && touchUpright() && hintsPlaying();
  const display = show ? "block" : "none";
  if (note.style.display !== display) note.style.display = display;
  if (show && noteTimer === 0) {
    noteTimer = setTimeout(touchDismissPortraitPrompt, NOTE_MS);
  }
}
