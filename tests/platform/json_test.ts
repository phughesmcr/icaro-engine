import { assertEquals } from "@std/assert";
import {
  isFiniteNumber,
  isJsonObject,
  parseJson,
} from "../../src/platform/json.ts";

Deno.test("parseJson gives undefined for text that isn't JSON", () => {
  assertEquals(parseJson('{"a":[1]}'), { a: [1] });
  assertEquals(parseJson("null"), null);
  assertEquals(parseJson("<!doctype html>"), undefined);
  assertEquals(parseJson(""), undefined);
});

Deno.test("isJsonObject refuses null, arrays and scalars", () => {
  assertEquals(isJsonObject({}), true);
  for (const value of [null, undefined, [], "x", 1, true]) {
    assertEquals(isJsonObject(value), false, String(value));
  }
});

Deno.test("isFiniteNumber refuses what JSON.parse makes of 1e999", () => {
  assertEquals(isFiniteNumber(0), true);
  for (const value of [parseJson("1e999"), NaN, "1", null]) {
    assertEquals(isFiniteNumber(value), false, String(value));
  }
});
