// Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/client/pr_clcmd.c; FTEQW engine/client/net_master.c
/**
 * The client program's server list (PR 29 of the full CSQC): QSS's
 * `*hostcache*` builtins (#611 to #623) over the lobby's room list, which is
 * what the Join Game menu shows. A refresh asks the lobby the player is
 * already using (`netLobbyServer`, never another address), at most once every
 * three seconds, and the reply replaces the list; the program reads it with
 * `gethostcachevalue`, `gethostcachestring` and `gethostcachenumber`.
 *
 * Deviations: QSS's masks are stubs, FTEQW's work, so they work here (FTEQW's
 * tests and its `mask & 512` for an OR rule). A room is one entry: `name` is
 * the room's name (what a browser host gave, else "UNNAMED"), `cname` is what
 * `connect` takes for it (a lobby join address, never from the reply as it
 * came), `gamedir` is empty (rooms don't say), `map`, `numplayers` and
 * `maxplayers` are the room's. QSS sorts `gamedir` by `cname`, which is a typo
 * there; it sorts by `gamedir` here. A reply is data from a server the player
 * may not trust: at most 256 rooms, 64 characters a string, no control
 * characters, no quotes or semicolons in a `cname`. `getextresponse` (#624)
 * reads FTEQW's queue of out-of-band replies, which a browser has no UDP to
 * receive: it is bound, and the queue is always empty (the null string).
 *
 * @module
 */
import { conDPrintf } from "../../console/print.ts";
import {
  netLobbyJoinURL,
  netLobbyServer,
  netMultiplayerAvailable,
  netQueryRooms,
} from "../../net/rooms.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  type Builtin,
  prGlobalFloat,
  prSetGlobalFloat,
  prSetGlobalInt,
} from "../../vm/progs.ts";
import { prGlobalString, prSetTempString } from "../../vm/progs_strings.ts";

/** The most rooms kept from a reply */
const MAX_HOSTS = 256;
/** The longest string kept from a reply */
const MAX_STRING = 64;
/** The most mask rules */
const MAX_MASKS = 16;
/** The shortest time between two asks of the lobby */
const REFRESH_MS = 3000;

/** QSS's `hostfield_e` */
const SLKEY_NAME = 0;
const SLKEY_ADDRESS = 1;
const SLKEY_GAMEDIR = 2;
const SLKEY_MAP = 3;
const SLKEY_NUMPLAYERS = 4;
const SLKEY_MAXPLAYERS = 5;

/** FTEQW's `slist_test_e` */
const SLIST_TEST_CONTAINS = 0;
const SLIST_TEST_NOTCONTAIN = 1;
const SLIST_TEST_LESSEQUAL = 2;
const SLIST_TEST_LESS = 3;
const SLIST_TEST_EQUAL = 4;
const SLIST_TEST_GREATER = 5;
const SLIST_TEST_GREATEREQUAL = 6;
const SLIST_TEST_NOTEQUAL = 7;
const SLIST_TEST_STARTSWITH = 8;
const SLIST_TEST_NOTSTARTSWITH = 9;

interface HostEntry {
  name: string;
  cname: string;
  gamedir: string;
  map: string;
  users: number;
  maxusers: number;
}

interface MaskRule {
  or: boolean;
  field: number;
  op: number;
  text: string | null;
  num: number;
}

/** What asking the lobby gives: its reply, and how to join one of its rooms */
export interface HostSource {
  reply: unknown;
  join: (id: string) => string | null;
}

let hosts: HostEntry[] = [];
/** The indices into `hosts` as last sorted and masked, or null before that */
let view: number[] | null = null;
let masks: MaskRule[] = [];
let sortField = SLKEY_NAME;
let sortDescending = false;
let generation = 0;
let lastRefresh = -Infinity;

/** Asks the lobby; null when there is none. Tests replace it. */
let source: () => Promise<HostSource> | null = () => {
  if (netMultiplayerAvailable() === false) return null;
  const lobby = netLobbyServer();
  if (lobby === null) return null;
  return netQueryRooms(lobby).then(({ rooms }) => ({
    reply: rooms,
    join: (id: string) => netLobbyJoinURL(lobby, id),
  }));
};
let now: () => number = () => performance.now();

/** Replaces where the room list comes from, and the clock (tests) */
export function csqcHostcacheSetSource(
  query: (() => Promise<HostSource> | null) | null,
  clock: (() => number) | null = null,
): void {
  source = query ?? (() => null);
  now = clock ?? (() => performance.now());
}

/** Forgets the list, the masks and any reply still to come */
export function csqcHostcacheClear(): void {
  generation++;
  hosts = [];
  view = null;
  masks = [];
  sortField = SLKEY_NAME;
  sortDescending = false;
  lastRefresh = -Infinity;
}

// a string from the lobby as the program sees it
function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  let out = "";
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    if (c < 32 || c === 127) continue;
    if (out.length + ch.length > MAX_STRING) break;
    out += ch;
  }
  return out;
}

/**
 * The rooms of a lobby's reply the program may see. The reply is parsed JSON
 * of a server the player chose: anything but a room is skipped, as the Join
 * Game menu does.
 */
function parseRooms(reply: unknown, join: (id: string) => string | null) {
  const out: HostEntry[] = [];
  if (Array.isArray(reply) === false) return out;
  for (const room of reply as unknown[]) {
    if (out.length >= MAX_HOSTS) break;
    if (room === null || typeof room !== "object") continue;
    const r = room as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.map !== "string") continue;
    const rtc = r.transport === "rtc";
    const users = rtc ? r.players : r.playerCount;
    const maxusers = r.maxPlayers;
    if (
      typeof users !== "number" || Number.isFinite(users) === false ||
      typeof maxusers !== "number" || Number.isFinite(maxusers) === false
    ) continue;
    const address = join(r.id);
    if (address === null) continue;
    const name = clean(rtc ? r.hostName : r.name);
    out.push({
      name: name === "" ? "UNNAMED" : name,
      cname: address,
      gamedir: "",
      map: clean(r.map),
      users: Math.trunc(users),
      maxusers: Math.trunc(maxusers),
    });
  }
  return out;
}

function stringField(h: HostEntry, field: number): string | null {
  switch (field) {
    case SLKEY_NAME:
      return h.name;
    case SLKEY_ADDRESS:
      return h.cname;
    case SLKEY_GAMEDIR:
      return h.gamedir;
    case SLKEY_MAP:
      return h.map;
    case SLKEY_NUMPLAYERS:
      return String(h.users);
    case SLKEY_MAXPLAYERS:
      return String(h.maxusers);
    default:
      return null;
  }
}

function numberField(h: HostEntry, field: number): number | null {
  if (field === SLKEY_NUMPLAYERS) return h.users;
  if (field === SLKEY_MAXPLAYERS) return h.maxusers;
  return null;
}

/**
 * FTEQW's Master_CompareString, which ignores case
 * @see FTEQW engine/client/net_master.c Master_CompareString
 */
function compareString(a: string, b: string, op: number): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  switch (op) {
    case SLIST_TEST_STARTSWITH:
      return x.startsWith(y);
    case SLIST_TEST_NOTSTARTSWITH:
      return x.startsWith(y) === false;
    case SLIST_TEST_CONTAINS:
      return x.includes(y);
    case SLIST_TEST_NOTCONTAIN:
      return x.includes(y) === false;
    case SLIST_TEST_LESSEQUAL:
      return x <= y;
    case SLIST_TEST_LESS:
      return x < y;
    case SLIST_TEST_EQUAL:
      return x === y;
    case SLIST_TEST_GREATER:
      return x > y;
    case SLIST_TEST_GREATEREQUAL:
      return x >= y;
    case SLIST_TEST_NOTEQUAL:
      return x !== y;
    default:
      return false;
  }
}

/**
 * FTEQW's Master_CompareInteger
 * @see FTEQW engine/client/net_master.c Master_CompareInteger
 */
function compareNumber(a: number, b: number, op: number): boolean {
  switch (op) {
    case SLIST_TEST_CONTAINS:
      return (a & b) !== 0;
    case SLIST_TEST_NOTCONTAIN:
      return (a & b) === 0;
    case SLIST_TEST_LESSEQUAL:
      return a <= b;
    case SLIST_TEST_LESS:
      return a < b;
    case SLIST_TEST_STARTSWITH:
    case SLIST_TEST_EQUAL:
      return a === b;
    case SLIST_TEST_GREATER:
      return a > b;
    case SLIST_TEST_GREATEREQUAL:
      return a >= b;
    case SLIST_TEST_NOTSTARTSWITH:
    case SLIST_TEST_NOTEQUAL:
      return a !== b;
    default:
      return false;
  }
}

// FTEQW's rules run in order, an OR rule adding to what has passed and any
// other keeping only what passes it
function passes(h: HostEntry): boolean {
  let val = true;
  for (const rule of masks) {
    let res = false;
    if (rule.text !== null) {
      const s = stringField(h, rule.field);
      res = s !== null && compareString(s, rule.text, rule.op);
    } else {
      const n = numberField(h, rule.field);
      res = n !== null && compareNumber(n, rule.num, rule.op);
    }
    if (rule.or) val = val || res;
    else val = val && res;
  }
  return val;
}

function compareHosts(a: HostEntry, b: HostEntry): number {
  let r = 0;
  const na = numberField(a, sortField);
  const nb = numberField(b, sortField);
  if (na !== null && nb !== null) {
    r = na === nb ? 0 : na > nb ? 1 : -1;
  } else {
    // strcmp: by code unit, as C's does for the bytes
    const sa = stringField(a, sortField) ?? a.name;
    const sb = stringField(b, sortField) ?? b.name;
    r = sa === sb ? 0 : sa > sb ? 1 : -1;
  }
  return sortDescending ? -r : r;
}

// The host an index of the view names, or null. Before a resort the view is
// the list as it came, as QSS's.
function hostAt(index: number): HostEntry | null {
  if (Number.isFinite(index) === false) return null;
  const i = Math.trunc(index);
  if (view !== null) return i >= 0 && i < view.length ? hosts[view[i]] : null;
  return i >= 0 && i < hosts.length ? hosts[i] : null;
}

/**
 * float(float type) gethostcachevalue
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_gethostcachevalue
 */
function pfGethostcachevalue(): void {
  let value = 0;
  switch (Math.trunc(prGlobalFloat(OFS_PARM0))) {
    case 0: // SLIST_HOSTCACHEVIEWCOUNT
      value = view !== null ? view.length : hosts.length;
      break;
    case 1: // SLIST_HOSTCACHETOTALCOUNT
      value = hosts.length;
      break;
    case 6: // SLIST_SORTFIELD
      value = sortField;
      break;
    case 7: // SLIST_SORTDESCENDING
      value = sortDescending ? 1 : 0;
      break;
  }
  prSetGlobalFloat(OFS_RETURN, value);
}

/**
 * string(float fld, float hostnr) gethostcachestring
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_gethostcachestring
 */
function pfGethostcachestring(): void {
  const h = hostAt(prGlobalFloat(OFS_PARM1));
  const s = h === null ?
    null :
    stringField(h, Math.trunc(prGlobalFloat(OFS_PARM0)));
  prSetGlobalInt(OFS_RETURN, s === null ? 0 : prSetTempString(s));
}

/**
 * float(float fld, float hostnr) gethostcachenumber
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_gethostcachenumber
 */
function pfGethostcachenumber(): void {
  const h = hostAt(prGlobalFloat(OFS_PARM1));
  const n = h === null ?
    null :
    numberField(h, Math.trunc(prGlobalFloat(OFS_PARM0)));
  prSetGlobalFloat(OFS_RETURN, n ?? 0);
}

/**
 * void() resethostcachemasks
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_resethostcachemasks
 */
function pfResethostcachemasks(): void {
  masks = [];
}

function addMask(rule: MaskRule): void {
  if (masks.length >= MAX_MASKS) {
    conDPrintf("sethostcachemask: too many rules\n");
    return;
  }
  masks.push(rule);
}

/**
 * void(float mask, float fld, string str, float op) sethostcachemaskstring;
 * `mask & 512` makes an OR rule.
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_sethostcachemaskstring
 */
function pfSethostcachemaskstring(): void {
  addMask({
    or: (Math.trunc(prGlobalFloat(OFS_PARM0)) & 512) !== 0,
    field: Math.trunc(prGlobalFloat(OFS_PARM1)),
    text: prGlobalString(OFS_PARM2),
    op: Math.trunc(prGlobalFloat(OFS_PARM3)),
    num: 0,
  });
}

/**
 * void(float mask, float fld, float num, float op) sethostcachemasknumber
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_sethostcachemasknumber
 */
function pfSethostcachemasknumber(): void {
  addMask({
    or: (Math.trunc(prGlobalFloat(OFS_PARM0)) & 512) !== 0,
    field: Math.trunc(prGlobalFloat(OFS_PARM1)),
    text: null,
    op: Math.trunc(prGlobalFloat(OFS_PARM3)),
    num: Math.trunc(prGlobalFloat(OFS_PARM2)),
  });
}

/**
 * void() resorthostcache: the view is the rooms the masks let through, sorted
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_resorthostcache
 */
function pfResorthostcache(): void {
  const list: number[] = [];
  for (let i = 0; i < hosts.length; i++) {
    if (passes(hosts[i])) list.push(i);
  }
  list.sort((a, b) => compareHosts(hosts[a], hosts[b]) || a - b);
  view = list;
}

/**
 * void(float fld, float descending) sethostcachesort
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sethostcachesort
 */
function pfSethostcachesort(): void {
  sortField = Math.trunc(prGlobalFloat(OFS_PARM0));
  sortDescending = prGlobalFloat(OFS_PARM1) !== 0;
}

/**
 * void([float reset]) refreshhostcache: asks the player's lobby for its rooms
 * (not more than once every three seconds); the list is empty until it
 * answers.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_refreshhostcache
 */
function pfRefreshhostcache(): void {
  const time = now();
  if (time - lastRefresh < REFRESH_MS) return;
  const asked = source();
  if (asked === null) return;
  lastRefresh = time;
  hosts = [];
  view = null;
  const mine = ++generation;
  asked.then(({ reply, join }) => {
    // the program was unloaded, or asked again
    if (mine !== generation) return;
    hosts = parseRooms(reply, join);
    view = null;
  }, (error: unknown) => {
    if (mine === generation) {
      conDPrintf(
        "refreshhostcache: %s\n",
        error instanceof Error ? clean(error.message) : "failed",
      );
    }
  });
}

function keyIndex(key: string): number {
  switch (key) {
    case "name":
      return SLKEY_NAME;
    case "cname":
      return SLKEY_ADDRESS;
    case "mod":
      return SLKEY_GAMEDIR;
    case "map":
      return SLKEY_MAP;
    case "numplayers":
      return SLKEY_NUMPLAYERS;
    case "maxplayers":
      return SLKEY_MAXPLAYERS;
    default:
      return -1;
  }
}

/**
 * float(string key) gethostcacheindexforkey
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_gethostcacheindexforkey
 */
function pfGethostcacheindexforkey(): void {
  prSetGlobalFloat(OFS_RETURN, keyIndex(prGlobalString(OFS_PARM0)));
}

/**
 * void(string key) addwantedhostcachekey: there is nothing to ask the lobby
 * for, so it only answers the key's index, as FTEQW's does
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_addwantedhostcachekey
 */
function pfAddwantedhostcachekey(): void {
  pfGethostcacheindexforkey();
}

/**
 * string() getextresponse #624: the next out-of-band reply, or the null string
 * when there is none, which is always, as a browser has no UDP.
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_getextresponse
 */
function pfGetextresponse(): void {
  prSetGlobalInt(OFS_RETURN, 0);
}

/** The builtins this file adds: name, function and number */
export const csqcHostcacheRows: [string, Builtin, number][] = [
  ["gethostcachevalue", pfGethostcachevalue, 611],
  ["gethostcachestring", pfGethostcachestring, 612],
  ["resethostcachemasks", pfResethostcachemasks, 615],
  ["sethostcachemaskstring", pfSethostcachemaskstring, 616],
  ["sethostcachemasknumber", pfSethostcachemasknumber, 617],
  ["resorthostcache", pfResorthostcache, 618],
  ["sethostcachesort", pfSethostcachesort, 619],
  ["refreshhostcache", pfRefreshhostcache, 620],
  ["gethostcachenumber", pfGethostcachenumber, 621],
  ["gethostcacheindexforkey", pfGethostcacheindexforkey, 622],
  ["addwantedhostcachekey", pfAddwantedhostcachekey, 623],
  ["getextresponse", pfGetextresponse, 624],
];
