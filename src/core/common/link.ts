/**
 * Intrusive circular doubly-linked list node (`link_t`) and list manipulation
 * helpers preserving WinQuake entity link and iteration order (`world.ts`).
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

/** Intrusive circular doubly-linked list node (WinQuake `link_t`). */
export class link_t {
  /** Previous node in the circular list. */
  prev: link_t;
  /** Next node in the circular list. */
  next: link_t;

  /** Creates a self-linked empty node. */
  constructor() {
    this.prev = this;
    this.next = this;
  }
}

/** Resets a `link_t` node so it points only to itself. */
export function ClearLink(l: link_t): void {
  l.prev = l.next = l;
}

/** Unlinks `l` from its circular doubly-linked list. */
export function RemoveLink(l: link_t): void {
  l.next.prev = l.prev;
  l.prev.next = l.next;
}

/** Inserts `l` immediately before `before` in a circular doubly-linked list. */
export function InsertLinkBefore(l: link_t, before: link_t): void {
  l.next = before;
  l.prev = before.prev;
  l.prev.next = l;
  l.next.prev = l;
}

/** Inserts `l` immediately after `after` in a circular doubly-linked list. */
export function InsertLinkAfter(l: link_t, after: link_t): void {
  l.next = after.next;
  l.prev = after;
  l.prev.next = l;
  l.next.prev = l;
}
