import { assertEqual } from "../support/assert.ts";
import { cl } from "../../src/client/session.ts";
import { gameClientState } from "../../src/host/game_client.ts";
import { hostState } from "../../src/host/host_state.ts";
import { touchPort } from "../../src/platform/ports/touch_port.ts";
import { wireInput } from "../../src/wire/client.ts";

Deno.test("touch wiring: DOWN does something in water, in noclip, or in a game that reads it", () => {
  wireInput(null);
  const { client } = gameClientState;
  const { worldmodel, inwater } = cl;
  const noclip = hostState.noclipAnglehack;
  let onlyDives = true;
  const now = performance.now;
  let time = 5000;
  try {
    performance.now = () => time;
    gameClientState.client = { downOnlyDives: () => onlyDives } as never;
    cl.worldmodel = {} as never;
    cl.inwater = false;
    hostState.noclipAnglehack = false;
    assertEqual(touchPort.canDescend(), false, "on dry land");
    cl.inwater = true;
    assertEqual(touchPort.canDescend(), true, "in water");
    cl.inwater = false;
    time += 900;
    assertEqual(touchPort.canDescend(), true, "bobbing at the surface");
    time += 200;
    assertEqual(touchPort.canDescend(), false, "a second out of it");
    hostState.noclipAnglehack = true;
    assertEqual(touchPort.canDescend(), true, "noclip");
    hostState.noclipAnglehack = false;
    time += 2000;
    onlyDives = false; // asked once a map
    assertEqual(touchPort.canDescend(), false, "same map");
    cl.worldmodel = {} as never;
    assertEqual(touchPort.canDescend(), true, "a mod's map");
  } finally {
    performance.now = now;
    gameClientState.client = client;
    cl.worldmodel = worldmodel;
    cl.inwater = inwater;
    hostState.noclipAnglehack = noclip;
  }
});
