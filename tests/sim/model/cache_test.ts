// What ModelCache does with a file that is no model it can load.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual, assertThrows } from "../../support/assert.ts";
import { ModelCache } from "../../../src/sim/model/cache.ts";
import { mod_ext_invalid } from "../../../src/sim/model/types.ts";

const bytes = (tag) => new TextEncoder().encode(tag + "\0\0\0\0").buffer;

Deno.test("a model in a format the engine knows but can't load only warns", () => {
  let printed = "";
  const cache = new ModelCache({
    loaders: {
      loadFile: (name) => bytes(name.endsWith(".iqm") ? "INTE" : "IDP3"),
      loadBrush: () => {
        throw new Error("taken for a bsp");
      },
    },
    printf: (text) => printed += text,
    hostError: (message) => {
      throw new Error(message);
    },
  });

  const mod = cache.forName("progs/gun.md3", false);
  assertEqual(mod.type, mod_ext_invalid, "marked");
  assertEqual(mod.needload, false, "not read again");
  assertEqual(
    printed,
    "Warning: progs/gun.md3 is an unsupported md3\n",
    "warning",
  );
  assertEqual(cache.forName("progs/gun.md3", true), mod, "cached");
  assertThrows(
    () => cache.forName("progs/ogre.iqm", true),
    /unsupported iqm/,
    "fatal where the model is needed",
  );
});

Deno.test("an IQM goes to the IQM loader once there is one, and a loader's file is loaded once", () => {
  const loaded = [];
  const cache = new ModelCache({
    loaders: {
      loadFile: () => bytes("INTE"),
      loadBrush: () => {
        throw new Error("taken for a bsp");
      },
      loadIQM: (mod) => {
        loaded.push(mod.name);
      },
    },
    printf: () => {
      throw new Error("warned");
    },
    hostError: (message) => {
      throw new Error(message);
    },
  });
  const mod = cache.forName("progs/ogre.iqm", true);
  assertEqual(loaded.join(), "progs/ogre.iqm", "loader called");
  assertEqual(mod.needload, false, "marked loaded");
  cache.forName("progs/ogre.iqm", true);
  assertEqual(loaded.length, 1, "cached");
});
