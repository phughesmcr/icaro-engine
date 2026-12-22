// src/platform/ports/products_port.ts: reading product facts before productsSet
// throws rather than falling back to an empty set.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertThrows } from "../../support/assert.ts";
import { productsGet } from "../../../src/platform/ports/products_port.ts";
import {
  urlCfgBaseDirs,
  urlCfgGame,
} from "../../../src/platform/browser/url_config.ts";
import {
  udClassifyPak,
  udPlayOptions,
} from "../../../src/platform/browser/userdata.ts";
import { introDescribe } from "../../../apps/web/src/launcher.ts";

Deno.test("Products_Get and platform readers throw before Products_Set", () => {
  assertThrows(() => productsGet(), /Products_Set/);
  assertThrows(() => urlCfgGame("rogue"), /Products_Set/);
  assertThrows(() => urlCfgBaseDirs("rerelease"), /Products_Set/);
  assertThrows(() => udClassifyPak(new Set(["mapdb.json"])), /Products_Set/);
  assertThrows(() => udPlayOptions(new Set()), /Products_Set/);
  assertThrows(() => introDescribe(new URLSearchParams()), /Products_Set/);
});
