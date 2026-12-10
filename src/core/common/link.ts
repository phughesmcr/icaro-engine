/**
 * Intrusive circular doubly-linked list node (`Link`) and list manipulation
 * helpers preserving WinQuake entity link and iteration order (`world.ts`).
 *
 * Origin: WinQuake/common.c; WinQuake/common.h
 *
 * @module
 */

/**
 * Intrusive circular doubly-linked list node (WinQuake `Link`).
 * @see WinQuake/common.h link_t
 */
export class Link {
  /** Previous node in the circular list. */
  prev: Link;
  /** Next node in the circular list. */
  next: Link;

  /** Creates a self-linked empty node. */
  constructor() {
    this.prev = this;
    this.next = this;
  }
}

/**
 * Resets a `Link` node so it points only to itself.
 * @see WinQuake/common.c ClearLink
 */
export function clearLink(l: Link): void {
  l.prev = l.next = l;
}

/**
 * Unlinks `l` from its circular doubly-linked list.
 * @see WinQuake/common.c RemoveLink
 */
export function removeLink(l: Link): void {
  l.next.prev = l.prev;
  l.prev.next = l.next;
}

/**
 * Inserts `l` immediately before `before` in a circular doubly-linked list.
 * @see WinQuake/common.c InsertLinkBefore
 */
export function insertLinkBefore(l: Link, before: Link): void {
  l.next = before;
  l.prev = before.prev;
  l.prev.next = l;
  l.next.prev = l;
}

/**
 * Inserts `l` immediately after `after` in a circular doubly-linked list.
 * @see WinQuake/common.c InsertLinkAfter
 */
export function insertLinkAfter(l: Link, after: Link): void {
  l.next = after.next;
  l.prev = after;
  l.prev.next = l;
  l.next.prev = l;
}
