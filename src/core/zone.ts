// Origin: WinQuake/zone.c; WinQuake/zone.h
// memory allocation
//
// In JavaScript we have garbage collection, so the complex hunk/zone/cache
// memory management from C is simplified. We keep the API surface for
// compatibility with the rest of the port but let JS handle actual allocation.

import { Sys_Error } from "../platform/sys.ts";
import { Con_DPrintf, Con_Printf } from "./com_args.ts";
import { Cmd_AddCommand } from "./cmd.ts";

// Memory layout in original Quake (for reference):
//
// ------ Top of Memory -------
// high hunk allocations
// video buffer / z buffer / surface cache
// cachable memory
// client and server low hunk allocations
// startup hunk allocations
// Zone block
// ----- Bottom of Memory -----
//
// In JS, we simplify:
// - Zone = general small allocations (just use JS objects)
// - Hunk = level-load allocations (just use JS objects, track for clearing)
// - Cache = persistable data across levels (Map with LRU eviction)
// - Temp = temporary allocations (just use JS objects)

interface CacheEntry {
  data: ArrayBuffer;
  user: cache_user_t;
  size: number;
}

// cache_user_t equivalent
export class cache_user_t {
  data: unknown = null;
}

// Track hunk marks for level transitions
let hunk_low_mark = 0;
let hunk_high_mark = 0;
let hunk_temp_active = false;
let hunk_temp_mark = 0;

// Zone allocations - in JS just track for debugging
let zone_allocated = 0;

// Cache system - simple Map-based LRU
const cache_entries = new Map<string, CacheEntry>();
const cache_lru: string[] = []; // ordered from most recent to least recent

export function Memory_Init(): void {
  Cache_Init();
  Con_Printf("Memory initialized (JavaScript GC mode)\n");
}

// ZONE MEMORY ALLOCATION
//
// Zone memory in JS is just regular allocations tracked for debugging.

/** Returns zero-filled memory. In JS, returns an ArrayBuffer or object. */
export function Z_Malloc(size: number): ArrayBuffer {
  zone_allocated += size;
  return new ArrayBuffer(size);
}

export function Z_Free(_ptr: unknown): void {
  // In JS, just let GC handle it
  // We could track and subtract from zone_allocated but it's not critical
}

export function Z_FreeMemory(): number {
  return 0x100000 - zone_allocated; // approximate
}

// HUNK MEMORY ALLOCATION
//
// In JS, hunk allocations are regular allocations. We track marks so
// level transitions can conceptually "free" old data.

export function Hunk_AllocName(size: number, _name: string): ArrayBuffer {
  // In JS, just allocate. The name is for debugging.
  const buf = new ArrayBuffer(size);
  hunk_low_mark += size;
  return buf;
}

export function Hunk_Alloc(size: number): ArrayBuffer {
  return Hunk_AllocName(size, "unknown");
}

export function Hunk_LowMark(): number {
  return hunk_low_mark;
}

export function Hunk_FreeToLowMark(mark: number): void {
  hunk_low_mark = mark;
  // In JS, actual memory freed by GC when references dropped
}

export function Hunk_HighMark(): number {
  if (hunk_temp_active) {
    hunk_temp_active = false;
    Hunk_FreeToHighMark(hunk_temp_mark);
  }

  return hunk_high_mark;
}

export function Hunk_FreeToHighMark(mark: number): void {
  if (hunk_temp_active) {
    hunk_temp_active = false;
    Hunk_FreeToHighMark(hunk_temp_mark);
  }

  hunk_high_mark = mark;
}

export function Hunk_HighAllocName(size: number, _name: string): ArrayBuffer {
  if (hunk_temp_active) {
    Hunk_FreeToHighMark(hunk_temp_mark);
    hunk_temp_active = false;
  }

  hunk_high_mark += size;
  return new ArrayBuffer(size);
}

/** Return space from the top of the hunk */
export function Hunk_TempAlloc(size: number): ArrayBuffer {
  if (hunk_temp_active) {
    Hunk_FreeToHighMark(hunk_temp_mark);
    hunk_temp_active = false;
  }

  hunk_temp_mark = Hunk_HighMark();
  const buf = Hunk_HighAllocName(size, "temp");
  hunk_temp_active = true;

  return buf;
}

export function Hunk_Check(): void {
  // No-op in JS
}

// CACHE MEMORY
//
// In JS we use a simple Map with LRU tracking.

function Cache_Init(): void {
  cache_entries.clear();
  cache_lru.length = 0;

  // zone.c registers "flush" here. Nothing in the port allocates from this
  // cache (models and sounds are kept as GC objects), so Cache_Flush has
  // nothing to free; the command exists so configs and players get the C
  // command rather than "Unknown command".
  Cmd_AddCommand("flush", Cache_Flush);
}

/** Throw everything out, so new data will be demand cached */
export function Cache_Flush(): void {
  for (const entry of cache_entries.values()) {
    if (entry.user) {
      entry.user.data = null;
    }
  }

  cache_entries.clear();
  cache_lru.length = 0;
}

/** Frees the memory and removes it from the LRU list */
export function Cache_Free(c: cache_user_t): void {
  if (!c.data) {
    Sys_Error("Cache_Free: not allocated");
  }

  // Find and remove from cache
  for (const [name, entry] of cache_entries) {
    if (entry.user === c) {
      cache_entries.delete(name);
      const idx = cache_lru.indexOf(name);
      if (idx !== -1) cache_lru.splice(idx, 1);
      break;
    }
  }

  c.data = null;
}

/**
 * Returns the cached data, and moves to the head of the LRU list
 * if present, otherwise returns null
 */
export function Cache_Check(c: cache_user_t): unknown {
  if (!c.data) {
    return null;
  }

  // Move to front of LRU
  for (const [name, entry] of cache_entries) {
    if (entry.user === c) {
      const idx = cache_lru.indexOf(name);
      if (idx !== -1) {
        cache_lru.splice(idx, 1);
        cache_lru.unshift(name);
      }

      break;
    }
  }

  return c.data;
}

export function Cache_Alloc(
  c: cache_user_t,
  size: number,
  name: string,
): ArrayBuffer {
  if (c.data) {
    Sys_Error("Cache_Alloc: already allocated");
  }

  if (size <= 0) {
    Sys_Error("Cache_Alloc: size " + size);
  }

  const data = new ArrayBuffer(size);
  c.data = data;

  cache_entries.set(name, { data: data, user: c, size: size });
  cache_lru.unshift(name);

  return data;
}

export function Cache_Report(): void {
  let total = 0;
  for (const entry of cache_entries.values()) {
    total += entry.size;
  }

  Con_DPrintf((total / (1024 * 1024)).toFixed(1) + " megabyte data cache\n");
}
