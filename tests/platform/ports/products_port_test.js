// src/platform/ports/products_port.ts: reading product facts before Products_Set
// throws rather than falling back to an empty set.

import { assert, assertThrows } from "../../support/assert.js";
import {
  Products_Get,
  Products_Set,
} from "../../../src/platform/ports/products_port.ts";
import {
  URLCfg_BaseDirs,
  URLCfg_Game,
} from "../../../src/platform/browser/url_config.ts";
import {
  UD_ClassifyPak,
  UD_PlayOptions,
} from "../../../src/platform/browser/userdata.ts";
import { Intro_Describe } from "../../../src/platform/browser/intro.ts";
import { quakeProducts } from "../../../src/games/quake/products.ts";

Deno.test("Products_Get and platform readers throw before Products_Set", () => {
  assertThrows(() => Products_Get(), /Products_Set/);
  assertThrows(() => URLCfg_Game("rogue"), /Products_Set/);
  assertThrows(() => URLCfg_BaseDirs("rerelease"), /Products_Set/);
  assertThrows(() => UD_ClassifyPak(new Set(["mapdb.json"])), /Products_Set/);
  assertThrows(() => UD_PlayOptions(new Set()), /Products_Set/);
  assertThrows(() => Intro_Describe(new URLSearchParams()), /Products_Set/);
});

Deno.test("Products_Set installs product facts and null clears them", () => {
  try {
    Products_Set(quakeProducts);
    assert(Products_Get() === quakeProducts, "returns installed products");
    assert(URLCfg_Game("rogue")?.mission === true, "mission pack recognised");
  } finally {
    Products_Set(null);
  }
  assertThrows(() => Products_Get(), /Products_Set/);
});
