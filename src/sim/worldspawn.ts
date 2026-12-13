// Origin: Ironwail Quake/gl_sky.c
// The worldspawn's keys, as skyNewMap reads them, for the client's sky and
// the server's skyroom.

import { ComParser } from "../util/tokenize.ts";

/**
 * Calls `fn` with each key of the entity string's first entity, without the
 * leading "_" mappers use or trailing spaces.
 *
 * @see Ironwail Quake/gl_sky.c Sky_NewMap
 */
export function parseWorldspawn(
  entities: string | null | undefined,
  fn: (key: string, value: string) => void,
): void {
  if (entities === null || entities === undefined) {
    return;
  }

  const parser = new ComParser(entities);
  if (parser.next() === false) { // should never happen
    return; // error
  }
  if (parser.token.charAt(0) !== "{") { // should never happen
    return; // error
  }
  while (true) {
    if (parser.next() === false) {
      return; // error
    }
    if (parser.token.charAt(0) === "}") {
      break; // end of worldspawn
    }
    const key = (parser.token.charAt(0) === "_" ?
      parser.token.substring(1) :
      parser.token)
      .replace(/ +$/, "");
    if (parser.next() === false) {
      return; // error
    }
    fn(key, parser.token);
  }
}
