// src/platform/ports/products_port.ts: reading product facts before productsSet
// throws rather than falling back to an empty set.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertThrows } from "../../support/assert.ts";
import {
  productsGet,
  productsSet,
} from "../../../src/platform/ports/products_port.ts";
import {
  urlCfgBaseDirs,
  urlCfgGame,
} from "../../../src/platform/browser/url_config.ts";
import {
  udClassifyPak,
  udPlayOptions,
} from "../../../src/platform/browser/userdata.ts";
import { introDescribe } from "../../../apps/web/src/intro.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";

Deno.test("Products_Get and platform readers throw before Products_Set", () => {
  assertThrows(() => productsGet(), /Products_Set/);
  assertThrows(() => urlCfgGame("rogue"), /Products_Set/);
  assertThrows(() => urlCfgBaseDirs("rerelease"), /Products_Set/);
  assertThrows(() => udClassifyPak(new Set(["mapdb.json"])), /Products_Set/);
  assertThrows(() => udPlayOptions(new Set()), /Products_Set/);
  assertThrows(() => introDescribe(new URLSearchParams()), /Products_Set/);
});

Deno.test("Products_Set installs product facts and null clears them", () => {
  try {
    productsSet(quakeProducts);
    assert(productsGet() === quakeProducts, "returns installed products");
    assert(urlCfgGame("rogue")?.mission === true, "mission pack recognised");
  } finally {
    productsSet(null);
  }
  assertThrows(() => productsGet(), /Products_Set/);
});
