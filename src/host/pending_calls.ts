// Origin: Icaro
/**
 * The requests one side of a server Worker's port has sent and awaits replies
 * to (server_worker_protocol.ts). Every kind of request shares one of these,
 * so what ends them ends them all.
 *
 * @module
 */

/** M: the reply messages, told apart by `t`, each with its request's `id`. */
export class PendingCalls<
  M extends { readonly t: string; readonly id: number },
> {
  private readonly pending = new Map<
    number,
    { readonly tag: M["t"]; readonly done: (reply: M | null) => void }
  >();
  private lastId = 0;

  /**
   * Posts a request under a new id. done gets the `tag` reply to it, or null
   * if the calls end first. Nothing is kept if post throws.
   */
  send<T extends M["t"]>(
    tag: T,
    post: (id: number) => void,
    done: (reply: Extract<M, { t: T }> | null) => void,
  ): void {
    const id = ++this.lastId;
    post(id);
    // settle() hands done a reply of this tag alone
    this.pending.set(id, { tag, done: done as (reply: M | null) => void });
  }

  /** A reply to a call no longer pending is dropped. */
  settle(reply: M): void {
    const call = this.pending.get(reply.id);
    if (call === undefined || call.tag !== reply.t) return;
    this.pending.delete(reply.id);
    call.done(reply);
  }

  /** No reply can come now. */
  end(): void {
    const calls = [...this.pending.values()];
    this.pending.clear();
    for (const call of calls) call.done(null);
  }
}
