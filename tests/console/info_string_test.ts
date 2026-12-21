// info_string.ts: Quakespasm-Spiked's Info_* functions on `\key\value` strings.

import { assertEquals } from "@std/assert";
import {
  infoEnumerate,
  infoGetKey,
  infoPrint,
  infoRemoveKey,
  infoSetKey,
} from "../../src/console/info_string.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { sprintf } from "../../src/console/sprintf.ts";

/** What fn printed to the console */
function printed(fn: () => void): string {
  let out = "";
  const print = (fmt: string, ...args: unknown[]) => {
    out += sprintf(fmt, ...args);
  };
  conSetPrintFunctions(print, print);
  try {
    fn();
  } finally {
    conSetPrintFunctions(null, null);
  }
  return out;
}

Deno.test("Info_SetKey sets, replaces at the end and removes keys", () => {
  let info = infoSetKey("", 8192, "dq", "1");
  info = infoSetKey(info, 8192, "hostname", "UNNAMED");
  assertEquals(info, "\\dq\\1\\hostname\\UNNAMED");
  info = infoSetKey(info, 8192, "dq", "2");
  assertEquals(info, "\\hostname\\UNNAMED\\dq\\2", "a new value goes last");
  assertEquals(infoGetKey(info, "dq"), "2");
  assertEquals(infoGetKey(info, "d"), "", "a prefix isn't the key");
  assertEquals(infoGetKey(info, "UNNAMED"), "", "a value isn't a key");
  assertEquals(infoSetKey(info, 8192, "dq", ""), "\\hostname\\UNNAMED");
  assertEquals(infoRemoveKey(info, "hostname"), "\\dq\\2");
  assertEquals(infoRemoveKey(info, "none"), info);
});

Deno.test("Info_SetKey refuses a backslash or an overflow, losing the key", () => {
  const info = "\\dq\\1";
  let out = printed(() => {
    assertEquals(infoSetKey(info, 8192, "dq", "a\\b"), "", "bad value");
    assertEquals(infoSetKey(info, 8192, "a\\b", "1"), info, "bad key");
    assertEquals(infoSetKey(info, 8192, "", "1"), info, "empty key");
  });
  assertEquals(out.split("invalid key/value").length - 1, 3, out);
  // C: o + 2 + keylen + vallen >= e, e the buffer's last byte
  out = printed(() => {
    assertEquals(infoSetKey(info, 12, "ab", "c"), info + "\\ab\\c");
    assertEquals(infoSetKey(info, 11, "ab", "c"), info);
  });
  assertEquals(out.includes("Info_SetKey(ab): length exceeds max"), true);
});

Deno.test("Info_Enumerate and Info_Print go in order, %20s: %s", () => {
  const info = "\\dq\\1\\hostname\\UNNAMED";
  const pairs: string[] = [];
  infoEnumerate(info, (key, value) => pairs.push(key + "=" + value));
  assertEquals(pairs, ["dq=1", "hostname=UNNAMED"]);
  infoEnumerate("\\broken", () => pairs.push("x"));
  assertEquals(pairs.length, 2, "a key with no value stops it");
  assertEquals(
    printed(() => infoPrint(info)),
    "                  dq: 1\n            hostname: UNNAMED\n",
  );
});
