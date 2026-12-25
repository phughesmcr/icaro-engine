// What an installed app does when launched again while open
// (apps/web/src/pwa_launch.ts).

import { assertEqual } from "../../../tests/support/assert.ts";
import { required } from "../../../tests/support/required.ts";
const { pwaInitLaunchQueue, pwaLaunchURL } = await import(
  "../src/pwa_launch.ts"
);

const BASE = "https://quake.example/";

const playing = () => true;
const idle = () => false;

Deno.test("an icon launch keeps the running game", () => {
  assertEqual(
    pwaLaunchURL(BASE, BASE + "?map=e1m1", true),
    null,
    "start URL",
  );
  assertEqual(
    pwaLaunchURL(BASE + "index.html", BASE + "?room=abc", false),
    null,
    "index.html",
  );
});

Deno.test("a link that asks for something new is loaded", () => {
  const link = BASE + "?room=xyz";
  assertEqual(pwaLaunchURL(link, BASE, true), link, "from the menu");
  assertEqual(
    pwaLaunchURL(link, BASE + "?room=abc", true),
    link,
    "other room",
  );
  assertEqual(
    pwaLaunchURL(link, BASE + "index.html?room=xyz", true),
    link,
    "other path",
  );
});

Deno.test("the page's own link reloads only when no game is running", () => {
  const link = BASE + "?room=xyz";
  assertEqual(pwaLaunchURL(link, link, true), null, "playing");
  assertEqual(pwaLaunchURL(link, link, false), link, "game over");
});

Deno.test("another origin or a bad URL is ignored", () => {
  assertEqual(
    pwaLaunchURL("https://evil.example/?room=a", BASE, false),
    null,
    "origin",
  );
  assertEqual(pwaLaunchURL("not a url", BASE, false), null, "bad target");
  // a browser may give a launch no URL, which its type here doesn't say
  const noTarget = Reflect.apply(pwaLaunchURL, undefined, [
    undefined,
    BASE,
    false,
  ]);
  assertEqual(noTarget, null, "no target");
});

type LaunchWindow = Parameters<typeof pwaInitLaunchQueue>[0];
type SetConsumer = NonNullable<
  NonNullable<LaunchWindow["launchQueue"]>["setConsumer"]
>;
type LaunchConsumer = Parameters<SetConsumer>[0];

interface FakeWindow extends LaunchWindow {
  assigned: string[];
  consumer: LaunchConsumer | null;
  /** What Chromium does when the app is launched again */
  launch(targetURL: string): void;
}

function fakeWindow(href: string, navigationType = "navigate"): FakeWindow {
  const win: FakeWindow = {
    assigned: [],
    consumer: null,
    launch: (targetURL) => required(win.consumer)({ targetURL }),
    location: {
      href,
      assign: (url) => win.assigned.push(url),
    },
    launchQueue: {
      setConsumer: (fn) => win.consumer = fn,
    },
    performance: {
      getEntriesByType: () => [{ type: navigationType }],
    },
  };
  return win;
}

Deno.test("the launch that opened the page doesn't reload it", () => {
  const opened = BASE + "?room=abc";
  const win = fakeWindow(opened);
  pwaInitLaunchQueue(win, idle);
  // the game dropped ?room= before the launch was delivered
  win.location.href = BASE;
  win.launch(opened);
  assertEqual(win.assigned.length, 0, "opening launch");

  // tapping the same link later is a real launch
  win.launch(opened);
  assertEqual(win.assigned.join(), opened, "later launch");
});

Deno.test("a first launch that differs from the page's URL is followed", () => {
  const win = fakeWindow(BASE);
  pwaInitLaunchQueue(win, playing);
  win.launch(BASE + "?room=new");
  assertEqual(win.assigned.join(), BASE + "?room=new", "followed");
});

Deno.test("a reload doesn't go back to the launch it came from", () => {
  const win = fakeWindow(BASE, "reload");
  pwaInitLaunchQueue(win, idle);
  win.launch(BASE + "?room=old");
  assertEqual(win.assigned.length, 0, "first launch after a reload");
  win.launch(BASE + "?room=new");
  assertEqual(win.assigned.join(), BASE + "?room=new", "next launch");
});

Deno.test("the game state is read at each launch", () => {
  const link = BASE + "?room=abc";
  const win = fakeWindow(BASE);
  let connected = true;
  pwaInitLaunchQueue(win, () => connected);
  win.location.href = link;
  win.launch(link);
  assertEqual(win.assigned.length, 0, "while playing");
  connected = false;
  win.launch(link);
  assertEqual(win.assigned.join(), link, "after the game ended");
});

Deno.test("a browser without launchQueue is left alone", () => {
  const location = { href: BASE, assign: () => {} };
  pwaInitLaunchQueue({ location }, idle); // would throw
});
