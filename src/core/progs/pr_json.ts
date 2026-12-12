// Origin: FTEQW engine/common/pr_bgcmd.c; FTEQW engine/common/json.c

/**
 * FTE's JSON builtins (`json_parse` and the `json_get_*` family), for any VM.
 * A node is an id into the active VM's table, not a pointer into QuakeC
 * memory (the program has no memory it could address until a later PR), so a
 * program can only hand an id back to a builtin. `prJsonClear` frees them
 * when the program unloads. The text is the program's, so the depth, size and
 * node count are capped.
 * @module
 */

import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "./pr_comp.ts";
import {
  prGlobalInt,
  prGlobalString,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
} from "./progs.ts";
import { qcvm } from "./progs_state.ts";

/** @see FTEQW engine/common/json.h json_type_e */
export const JSON_TYPE_STRING = 0;
export const JSON_TYPE_NUMBER = 1;
export const JSON_TYPE_OBJECT = 2;
export const JSON_TYPE_ARRAY = 3;
export const JSON_TYPE_TRUE = 4;
export const JSON_TYPE_FALSE = 5;
export const JSON_TYPE_NULL = 6;

/** Characters of text `json_parse` reads */
const MAX_JSON_TEXT = 1024 * 1024;
/** Nesting depth. Deviation: FTE's recursion has no limit. */
const MAX_JSON_DEPTH = 64;
/** Nodes a VM may hold at once. Deviation: FTE's has no limit. */
const MAX_JSON_NODES = 65536;

interface JsonNode {
  id: number;
  type: number;
  /** the key, or the index of an array's element; null for the root */
  name: string | null;
  num: number;
  str: string;
  children: JsonNode[];
}

interface JsonState {
  nodes: Map<number, JsonNode>;
  next: number;
}

const states = new WeakMap<object, JsonState>();

function state(): JsonState {
  let s = states.get(qcvm);
  if (s === undefined) {
    s = { nodes: new Map(), next: 1 };
    states.set(qcvm, s);
  }
  return s;
}

/** Frees a VM's JSON nodes (the program unloads) */
export function prJsonClear(vm: object = qcvm): void {
  states.delete(vm);
}

class JsonError extends Error {}

// A character code point as the UTF-8 bytes QuakeC strings hold
function utf8(code: number): string {
  if (code < 0x80) return String.fromCharCode(code);
  if (code < 0x800) {
    return String.fromCharCode(0xc0 | (code >> 6), 0x80 | (code & 63));
  }
  if (code < 0x10000) {
    return String.fromCharCode(
      0xe0 | (code >> 12),
      0x80 | ((code >> 6) & 63),
      0x80 | (code & 63),
    );
  }
  return String.fromCharCode(
    0xf0 | (code >> 18),
    0x80 | ((code >> 12) & 63),
    0x80 | ((code >> 6) & 63),
    0x80 | (code & 63),
  );
}

class JsonParser {
  pos = 0;
  count = 0;
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  skip(): void {
    const t = this.text;
    while (
      this.pos < t.length &&
      (t[this.pos] === " " || t[this.pos] === "\t" || t[this.pos] === "\n" ||
        t[this.pos] === "\r")
    ) this.pos++;
  }

  node(type: number, name: string | null): JsonNode {
    if (++this.count > MAX_JSON_NODES) throw new JsonError("too many nodes");
    return { id: 0, type, name, num: 0, str: "", children: [] };
  }

  value(name: string | null, depth: number): JsonNode {
    if (depth > MAX_JSON_DEPTH) throw new JsonError("too deep");
    this.skip();
    const t = this.text;
    const c = t[this.pos];
    if (c === "{") {
      this.pos++;
      const n = this.node(JSON_TYPE_OBJECT, name);
      this.skip();
      if (t[this.pos] === "}") {
        this.pos++;
        return n;
      }
      for (;;) {
        this.skip();
        if (t[this.pos] !== '"') throw new JsonError("key expected");
        const key = this.string();
        this.skip();
        if (t[this.pos++] !== ":") throw new JsonError("':' expected");
        n.children.push(this.value(key, depth + 1));
        this.skip();
        const d = t[this.pos++];
        if (d === "}") return n;
        if (d !== ",") throw new JsonError("',' expected");
      }
    }
    if (c === "[") {
      this.pos++;
      const n = this.node(JSON_TYPE_ARRAY, name);
      this.skip();
      if (t[this.pos] === "]") {
        this.pos++;
        return n;
      }
      for (;;) {
        n.children.push(this.value(String(n.children.length), depth + 1));
        this.skip();
        const d = t[this.pos++];
        if (d === "]") return n;
        if (d !== ",") throw new JsonError("',' expected");
      }
    }
    if (c === '"') {
      const n = this.node(JSON_TYPE_STRING, name);
      n.str = this.string();
      return n;
    }
    for (
      const [word, type] of [
        ["true", JSON_TYPE_TRUE],
        ["false", JSON_TYPE_FALSE],
        ["null", JSON_TYPE_NULL],
      ] as const
    ) {
      if (t.startsWith(word, this.pos)) {
        this.pos += word.length;
        const n = this.node(type, name);
        n.num = type === JSON_TYPE_TRUE ? 1 : 0;
        return n;
      }
    }
    const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(
      t.substring(this.pos, this.pos + 64),
    );
    if (m === null) throw new JsonError("value expected");
    this.pos += m[0].length;
    const n = this.node(JSON_TYPE_NUMBER, name);
    n.num = Number(m[0]);
    return n;
  }

  string(): string {
    const t = this.text;
    this.pos++; // the quote
    let out = "";
    for (;;) {
      if (this.pos >= t.length) throw new JsonError("unterminated string");
      const c = t[this.pos++];
      if (c === '"') return out;
      if (c !== "\\") {
        out += c;
        continue;
      }
      const e = t[this.pos++];
      switch (e) {
        case '"':
        case "\\":
        case "/":
          out += e;
          break;
        case "b":
          out += "\b";
          break;
        case "f":
          out += "\f";
          break;
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "u": {
          let code = this.hex4();
          if (
            code >= 0xd800 && code < 0xdc00 && t.startsWith("\\u", this.pos)
          ) {
            const save = this.pos;
            this.pos += 2;
            const low = this.hex4();
            if (low >= 0xdc00 && low < 0xe000) {
              code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
            } else {
              this.pos = save;
            }
          }
          out += utf8(code);
          break;
        }
        default:
          throw new JsonError("bad escape");
      }
    }
  }

  hex4(): number {
    const h = this.text.substring(this.pos, this.pos + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(h)) throw new JsonError("bad \\u escape");
    this.pos += 4;
    return parseInt(h, 16);
  }
}

function register(n: JsonNode): void {
  const s = state();
  n.id = s.next++;
  s.nodes.set(n.id, n);
  for (const child of n.children) register(child);
}

function unregister(n: JsonNode): void {
  state().nodes.delete(n.id);
  for (const child of n.children) unregister(child);
}

function nodeOf(parm: number): JsonNode | null {
  return state().nodes.get(prGlobalInt(parm)) ?? null;
}

/**
 * jsonnode(string) json_parse: the root of the parsed text, or 0 for text
 * that isn't JSON (a byte-order mark is skipped, and nothing but white space
 * may follow the value)
 * @see FTEQW engine/common/json.c JSON_Parse
 */
export function pfJsonParse(): void {
  let text = prGlobalString(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, 0);
  if (text.length > MAX_JSON_TEXT) return;
  if (text.startsWith("\xef\xbb\xbf")) text = text.substring(3);

  const parser = new JsonParser(text);
  let root: JsonNode;
  try {
    root = parser.value(null, 0);
    parser.skip();
    if (parser.pos !== text.length) return;
  } catch (e) {
    if (e instanceof JsonError) return;
    throw e;
  }
  if (state().nodes.size + parser.count > MAX_JSON_NODES) return;
  register(root);
  prSetGlobalInt(OFS_RETURN, root.id);
}

/** void(jsonnode root) json_free: the root's whole tree */
export function pfJsonFree(): void {
  const n = nodeOf(OFS_PARM0);
  if (n !== null) unregister(n);
}

/** json_type_e(jsonnode) json_get_value_type */
export function pfJsonGetValueType(): void {
  const n = nodeOf(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, n === null ? JSON_TYPE_NULL : n.type);
}

function numberOf(n: JsonNode | null, integer: boolean): number {
  if (n === null) return 0;
  if (n.type === JSON_TYPE_STRING) {
    const v = integer ? parseInt(n.str, 10) : parseFloat(n.str);
    return Number.isNaN(v) ? 0 : v;
  }
  return n.type === JSON_TYPE_NUMBER || n.type === JSON_TYPE_TRUE ? n.num : 0;
}

/** int(jsonnode) json_get_integer */
export function pfJsonGetInteger(): void {
  prSetGlobalInt(OFS_RETURN, Math.trunc(numberOf(nodeOf(OFS_PARM0), true)) | 0);
}

/** float(jsonnode) json_get_float */
export function pfJsonGetFloat(): void {
  prSetGlobalFloat(OFS_RETURN, numberOf(nodeOf(OFS_PARM0), false));
}

/** string(jsonnode): a string node's text; null for any other */
export function pfJsonGetString(): void {
  const n = nodeOf(OFS_PARM0);
  prSetGlobalInt(
    OFS_RETURN,
    n !== null && n.type === JSON_TYPE_STRING ? prSetTempString(n.str) : 0,
  );
}

/** string(jsonnode): the node's key, or its index in an array */
export function pfJsonGetName(): void {
  const n = nodeOf(OFS_PARM0);
  prSetGlobalInt(
    OFS_RETURN,
    n !== null && n.name !== null ? prSetTempString(n.name) : 0,
  );
}

/** int(jsonnode) json_get_length: the children of an object or array */
export function pfJsonGetLength(): void {
  const n = nodeOf(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, n === null ? 0 : n.children.length);
}

function isContainer(n: JsonNode | null): n is JsonNode {
  return n !== null &&
    (n.type === JSON_TYPE_OBJECT || n.type === JSON_TYPE_ARRAY);
}

/** jsonnode(jsonnode, int index) json_get_child_at_index */
export function pfJsonGetChildAtIndex(): void {
  const n = nodeOf(OFS_PARM0);
  const idx = prGlobalInt(OFS_PARM1) >>> 0;
  prSetGlobalInt(
    OFS_RETURN,
    isContainer(n) && idx < n.children.length ? n.children[idx].id : 0,
  );
}

/** jsonnode(jsonnode, string name) json_find_object_child */
export function pfJsonFindObjectChild(): void {
  const n = nodeOf(OFS_PARM0);
  const name = prGlobalString(OFS_PARM1);
  const child = isContainer(n) ?
    n.children.find((c) => c.name === name) :
    undefined;
  prSetGlobalInt(OFS_RETURN, child === undefined ? 0 : child.id);
}
