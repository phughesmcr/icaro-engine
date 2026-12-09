// Origin: Icaro
// A dedicated Worker that ticks for host_hidden.ts while the page hosts a
// room, so frames still run when its animation loop doesn't: the page hidden,
// or shown and starved of animation frames. Chrome holds a hidden page's own
// timers to one run a second but not a Worker's, and the page still gets the
// Worker's messages at once, so each message runs at most one host frame on
// the page. Post a number of milliseconds to tick at that interval, 0 to
// stop, or { once: ms } for one extra tick in ms. A classic Worker with no
// imports, so it loads under the deployed CSP (worker-src 'self') without the
// page's import map.

// The Worker's scope: this project's `lib` has no WebWorker types.
const scope = globalThis as unknown as {
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  postMessage(message: unknown): void;
};
let tick_timer: ReturnType<typeof setInterval> | null = null;

scope.addEventListener("message", (e: MessageEvent) => {
  const ms = e.data;
  if (typeof ms?.once === "number") {
    setTimeout(() => scope.postMessage(0), ms.once);
    return;
  }
  if (tick_timer !== null) {
    clearInterval(tick_timer);
    tick_timer = null;
  }
  if (typeof ms === "number" && ms > 0) {
    tick_timer = setInterval(() => scope.postMessage(0), ms);
  }
});
