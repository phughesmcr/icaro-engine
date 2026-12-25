// What the HUD and menu tests draw with: pictures that carry their name, so a
// test can say which one was drawn, and scoreboard rows.

import type { ClientPic } from "../../src/game-api/game_module.ts";
import type { GLPic } from "../../src/platform/ports/draw2d_port.ts";
import { Scoreboard } from "../../src/client/session.ts";
import { assertInstanceOf } from "./assert.ts";

/** A picture with no image */
export class NamedPic implements GLPic {
  readonly name: string;
  readonly width: number;
  readonly height: number;

  constructor(name: string, width = 0, height = 0) {
    this.name = name;
    this.width = width;
    this.height = height;
  }
}

/** The name of a NamedPic the game drew */
export function picName(pic: ClientPic): string {
  assertInstanceOf(pic, NamedPic);
  return pic.name;
}

/** A player's scoreboard row */
export const makeScore = (fields: Partial<Scoreboard> = {}): Scoreboard =>
  Object.assign(new Scoreboard(), fields);
