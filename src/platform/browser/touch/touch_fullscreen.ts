/// <reference lib="dom" />
// Origin: Icaro
// Fullscreen and the landscape lock

let fullscreenActivated = false;
let fullscreenPending = false;

/** Safari's prefixed fullscreen API, which lib.dom no longer declares */
interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void>;
}

interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void>;
}

function touchWebkitDoc(): WebkitDocument {
  return document;
}

// The fullscreen element, standard or webkit-prefixed; null when there is none
// (the prefixed field is undefined where the browser lacks it)
function touchFullscreenElement(): Element | null {
  return document.fullscreenElement ??
    touchWebkitDoc().webkitFullscreenElement ?? null;
}

// Reset when the user leaves fullscreen, so the next tap can enter it again
export function onFullscreenChange(): void {
  if (touchFullscreenElement() === null) {
    fullscreenActivated = false;
  }
}

/** Request fullscreen and lock to landscape orientation on mobile */
export async function touchRequestFullscreen(): Promise<void> {
  if (fullscreenActivated || fullscreenPending) return;

  // Meta Quest browser has no page fullscreen (as in input/mouse.ts)
  if (
    typeof navigator !== "undefined" &&
    /OculusBrowser|Quest/i.test(navigator.userAgent ?? "")
  ) return;

  if (touchFullscreenElement() !== null) {
    fullscreenActivated = true;
    return;
  }

  fullscreenPending = true;

  try {
    // Request fullscreen
    const container: WebkitElement = document.documentElement;
    if (typeof container.requestFullscreen === "function") {
      await container.requestFullscreen();
    } else if (container.webkitRequestFullscreen !== undefined) {
      await container.webkitRequestFullscreen();
    }

    // Lock to landscape orientation
    if (
      screen.orientation !== undefined &&
      typeof screen.orientation.lock === "function"
    ) {
      try {
        await screen.orientation.lock("landscape");
      } catch (e) {
        // Orientation lock may not be supported or allowed
        console.log(
          "Could not lock orientation:",
          e instanceof Error ? e.message : e,
        );
      }
    }

    // The user may have left fullscreen while the awaits above were pending
    // (fullscreenchange already ran): only latch the state that is true now
    fullscreenActivated = typeof container.requestFullscreen !== "function" &&
        typeof container.webkitRequestFullscreen !== "function" ||
      touchFullscreenElement() !== null;
  } catch (e) {
    console.log(
      "Could not enter fullscreen:",
      e instanceof Error ? e.message : e,
    );
  } finally {
    fullscreenPending = false;
  }
}

/** Exit fullscreen mode */
export async function touchExitFullscreen(): Promise<void> {
  const webkit = touchWebkitDoc();
  if (touchFullscreenElement() === null) return;

  try {
    if (typeof document.exitFullscreen === "function") {
      await document.exitFullscreen();
    } else if (webkit.webkitExitFullscreen !== undefined) {
      await webkit.webkitExitFullscreen();
    }

    // Unlock orientation
    if (
      screen.orientation !== undefined &&
      typeof screen.orientation.unlock === "function"
    ) {
      screen.orientation.unlock();
    }

    fullscreenActivated = false;
  } catch (e) {
    console.log(
      "Could not exit fullscreen:",
      e instanceof Error ? e.message : e,
    );
  }
}
