// The memalloc heap (src/vm/pointer.ts): addresses are reused, the top is
// tracked, and many small blocks stay cheap.
import { assertEquals, assertThrows } from "@std/assert";
import { serverState } from "../support/server_state.ts";
import {
  HEAP_MAX,
  prHeapAlloc,
  prHeapClear,
  prHeapFree,
  PRPointerError,
  prPtrGetInt,
  prPtrSetInt,
  PTR_HEAP,
} from "../../src/vm/pointer.ts";
import { qcvm } from "../../src/vm/progs.ts";

await import("../support/server_calls.ts");

function withHeap(body: () => void): void {
  prHeapClear();
  try {
    body();
  } finally {
    prHeapClear();
  }
}

Deno.test("a freed block's address is reused", () => {
  withHeap(() => {
    const a = prHeapAlloc(4);
    const b = prHeapAlloc(4);
    const c = prHeapAlloc(4);
    assertEquals([a, b, c], [PTR_HEAP, PTR_HEAP + 4, PTR_HEAP + 8]);
    prHeapFree(b);
    assertEquals(prHeapAlloc(4), b);
    prHeapFree(a);
    prHeapFree(b);
    // the two merge, so a block of both fits where they were
    assertEquals(prHeapAlloc(8), a);
  });
});

Deno.test("the top of the heap is kept after the top block is freed", () => {
  withHeap(() => {
    const a = prHeapAlloc(8);
    const b = prHeapAlloc(8);
    prHeapFree(b);
    // too big for b's hole: it goes past it, not over a
    const big = prHeapAlloc(16);
    assertEquals(big, PTR_HEAP + 16);
    assertEquals(prHeapAlloc(8), b);
    assertEquals(prHeapAlloc(4), PTR_HEAP + 32);
    prHeapFree(a);
    prHeapFree(big);
    assertEquals(prHeapAlloc(4), a);
  });
});

Deno.test("a freed block is zeroed when it is handed out again", () => {
  withHeap(() => {
    const a = prHeapAlloc(8);
    qcvm.prHeap.fill(0xAA, a - PTR_HEAP, a - PTR_HEAP + 8);
    prHeapFree(a);
    const again = prHeapAlloc(4);
    assertEquals(again, a);
    assertEquals(
      Array.from(qcvm.prHeap.subarray(a - PTR_HEAP, a - PTR_HEAP + 8)),
      [0, 0, 0, 0, 0xAA, 0xAA, 0xAA, 0xAA],
    );
  });
});

Deno.test("the heap ends at HEAP_MAX and a freed block is still handed out then", () => {
  withHeap(() => {
    const big = HEAP_MAX / 4;
    const blocks = [];
    for (let i = 0; i < 4; i++) blocks.push(prHeapAlloc(big));
    assertEquals(blocks[3], PTR_HEAP + 3 * big);
    assertEquals(prHeapAlloc(4), 0);
    prHeapFree(blocks[3]);
    assertEquals(prHeapAlloc(4), 0 + blocks[3]);
    assertEquals(prHeapAlloc(big - 4), blocks[3] + 4);
  });
});

// The allocator as it was before the top was a field: it looks at every block.
class Reference {
  live = new Map<number, number>();
  free: { ofs: number; size: number }[] = [];
  alloc(size: number): number {
    if (size <= 0) size = 1;
    size = (size + 3) & ~3;
    let best = -1;
    for (let i = 0; i < this.free.length; i++) {
      const f = this.free[i].size;
      if (f >= size && (best < 0 || f < this.free[best].size)) best = i;
    }
    if (best >= 0) {
      const block = this.free[best];
      if (block.size > size) {
        this.free[best] = { ofs: block.ofs + size, size: block.size - size };
      } else this.free.splice(best, 1);
      this.live.set(block.ofs, size);
      return PTR_HEAP + block.ofs;
    }
    let top = 0;
    for (const [ofs, s] of this.live) top = Math.max(top, ofs + s);
    for (const f of this.free) top = Math.max(top, f.ofs + f.size);
    this.live.set(top, size);
    return PTR_HEAP + top;
  }
  release(p: number): void {
    const ofs = p - PTR_HEAP;
    const size = this.live.get(ofs)!;
    this.live.delete(ofs);
    this.free.push({ ofs, size });
    this.free.sort((a, b) => a.ofs - b.ofs);
    for (let i = this.free.length - 2; i >= 0; i--) {
      if (this.free[i].ofs + this.free[i].size === this.free[i + 1].ofs) {
        this.free[i].size += this.free[i + 1].size;
        this.free.splice(i + 1, 1);
      }
    }
  }
}

Deno.test("random allocs and frees give the addresses the old allocator did", () => {
  withHeap(() => {
    const ref = new Reference();
    const held: number[] = [];
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let i = 0; i < 20000; i++) {
      if (held.length > 0 && rnd(100) < 45) {
        const p = held.splice(rnd(held.length), 1)[0];
        prHeapFree(p);
        ref.release(p);
      } else {
        const size = rnd(10) === 0 ? rnd(200) : rnd(24);
        const p = prHeapAlloc(size);
        assertEquals(p, ref.alloc(size), `alloc ${i} of ${size}`);
        held.push(p);
      }
    }
    // no two live blocks overlap
    const spans = [...qcvm.prHeapBlocks].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) {
      assertEquals(spans[i - 1][0] + spans[i - 1][1] <= spans[i][0], true);
    }
  });
});

Deno.test("many small allocs and frees stay linear", () => {
  withHeap(() => {
    const n = 100_000; // quadratic in the old allocator: ~10^10 steps
    const blocks = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      blocks[i] = prHeapAlloc(1);
      if (blocks[i] !== PTR_HEAP + i * 4) {
        throw new Error(`block ${i} at ${blocks[i]}`);
      }
    }
    // every other block, from the top down, then the rest
    for (let i = n - 1; i >= 0; i -= 2) prHeapFree(blocks[i]);
    for (let i = n - 2; i >= 0; i -= 2) prHeapFree(blocks[i]);
    assertEquals(qcvm.prHeapBlocks.size, 0);
    assertEquals(prHeapAlloc(n * 4), PTR_HEAP);
  });
});

// Not in C, whose pointer is memory. With no map there are no edicts to point
// at: the access is a bad pointer, as one past the edicts is, not a plain Error
// that kills the room.
Deno.test("an edict's address with no map loaded is a bad pointer", () => {
  const saved = serverState.sv;
  try {
    serverState.sv = { edicts: null, numEdicts: 0, maxEdicts: 0 } as never;
    const ptr = 0x80000000 | 0;
    assertThrows(() => prPtrGetInt(ptr), PRPointerError, "bad pointer read");
    assertThrows(
      () => prPtrSetInt(ptr, 1),
      PRPointerError,
      "bad pointer write",
    );
  } finally {
    serverState.sv = saved;
  }
});
