// Fingers offered to client QuakeC while it holds the cursor (touch_program.ts):
// what the program is told, and which touch control has the finger
import { assertEqual } from "../../../support/assert.ts";
import { withTouchControls } from "../../../support/touch_input.ts";

const { touchPort } = await import(
  "../../../../src/platform/ports/touch_port.ts"
);

type TouchPage = Parameters<Parameters<typeof withTouchControls>[1]>[0];
interface Program {
  cursor: boolean;
  takes: boolean;
}

/**
 * Runs fn(page, told, program) with a program that holds the cursor on a
 * 640x480 page. told: what it was sent, "at device x,y", "down device" and
 * "up device"; program.takes: whether it swallows a press
 */
const withCursor = (
  fn: (page: TouchPage, told: string[], program: Program) => void,
) =>
  withTouchControls({}, (page) => {
    const { csqcCursor, csqcPointer, csqcPress } = touchPort;
    const innerSize = [page.window.innerWidth, page.window.innerHeight];
    const told: string[] = [];
    const program = { cursor: true, takes: true };
    page.window.innerWidth = 640;
    page.window.innerHeight = 480;
    Object.assign(touchPort, {
      csqcCursor: () => program.cursor,
      csqcPointer: (
        device: number,
        x: number,
        y: number,
        w: number,
        h: number,
      ) => {
        assertEqual([w, h].join(), "640,480", "the surface's size");
        told.push(`at ${device} ${x},${y}`);
      },
      csqcPress: (down: boolean, device: number) => {
        told.push(`${down ? "down" : "up"} ${device}`);
        return program.takes;
      },
    });
    try {
      return fn(page, told, program);
    } finally {
      page.touch.touchReleaseButtons();
      Object.assign(touchPort, { csqcCursor, csqcPointer, csqcPress });
      [page.window.innerWidth, page.window.innerHeight] = innerSize;
    }
  });

const take = (told: string[]) => told.splice(0).join("; ");

Deno.test("a finger the program takes is its own: place, press, moves, release", () =>
  withCursor(({ touch, touched }, told) => {
    touched.down(7, 150, 300); // the stick's side
    assertEqual(take(told), "at 1 150,300; down 1");
    touched.move(7, 150, 200);
    assertEqual(take(told), "at 1 150,200");
    assertEqual(touch.touchGetMoveInput().forward, 0, "the stick is still");
    touched.up(7, 160, 200);
    assertEqual(take(told), "at 1 160,200; up 1");

    touched.down(8, 420, 100); // the look area
    touched.move(8, 460, 100);
    assertEqual(touch.touchGetLookDelta().yaw, 0, "the view is still");
    take(told);
    touched.cancel(8);
    assertEqual(take(told), "up 1", "a lost finger has no last place");
  }));

Deno.test("a finger the program refuses is the touch control's", () =>
  withCursor(({ touch, touched }, told, program) => {
    program.takes = false;
    touched.down(1, 150, 300);
    take(told);
    touched.move(1, 150, 200);
    assertEqual(touch.touchGetMoveInput().run, true, "the stick moves");
    assertEqual(take(told), "", "its moves aren't the program's");
    touched.up(1);
    assertEqual(take(told), "up 1", "the press is let go of");
    assertEqual(touch.touchGetMoveInput().forward, 0, "and the stick");
  }));

Deno.test("each finger is a device: the lowest number free, from 1", () =>
  withCursor(({ touched }, told) => {
    touched.down(31, 400, 100);
    touched.down(32, 420, 120);
    assertEqual(take(told), "at 1 400,100; down 1; at 2 420,120; down 2");
    touched.up(31);
    take(told);
    touched.move(32, 430, 120);
    touched.down(33, 440, 140);
    assertEqual(take(told), "at 2 430,120; at 1 440,140; down 1");
  }));

Deno.test("the menu button and the bar are never the program's", () =>
  withCursor(({ touched }, told) => {
    const { keyEvent } = touchPort;
    const keys: [key: number, down: boolean][] = [];
    touchPort.keyEvent = (key, down) => keys.push([key, down]);
    try {
      touched.downOn(1, "touch-pause");
      touched.up(1);
    } finally {
      touchPort.keyEvent = keyEvent;
    }
    assertEqual(keys.length > 0, true, "the menu button works");
    assertEqual(take(told), "", "the program isn't told");
  }));

Deno.test("without the cursor the program gets no fingers, and keeps the one it has", () =>
  withCursor(({ touch, touched }, told, program) => {
    touched.down(1, 420, 100);
    program.cursor = false; // it closed its menu on the press
    take(told);
    touched.down(2, 150, 300);
    touched.move(2, 150, 200);
    assertEqual(touch.touchGetMoveInput().run, true, "the stick is back");
    assertEqual(take(told), "");
    touched.up(1);
    assertEqual(take(told), "at 1 420,100; up 1");
  }));
