// Origin: Icaro
/**
 * Moves made before the client saw its view turned (revision 9). A teleport,
 * a respawn or any QuakeC `fixangle` turns the player's view on the server
 * at once, but the client goes on sending moves with its old view until the
 * snapshot that turns it arrives, a round trip later. NetQuake runs those
 * moves as they are, so a player leaving a teleporter at high ping is pushed
 * the way it came (tools/netplay/scenarios/teleport.js). Here each turn is
 * numbered and kept as the Euler delta it set (a portal crossing as a
 * rotation, revision 19, teleport_turn.ts), and every
 * move carries the number of the last turn its client had seen. A move made
 * before the newest turn is turned by the turns since, as if the client had
 * already seen them. The client turns its own unacknowledged moves the same
 * way when it learns of a turn (prediction.ts `clTeleportNote`), so prediction
 * agrees.
 *
 * Revision 19 numbers a portal crossing too (docs/wiki/netplay.md), which
 * turns the view with no svc_setangle. A client that predicted the crossing
 * has turned its own view already: each move also says how many crossings
 * its view has that no turn it has seen stands for, and that many crossings
 * after the turn it saw are left out of the move's turn.
 *
 * Not in C. MVDSV's `MVD_PEXT1_HIGHLAGTELEPORT` (src/sv_user.c
 * `SV_RotateCmd`) rotates the forward and side moves of a teleport through a
 * mod's `.teleported` field; this turns the move's view angles, so aim turns
 * with it, and needs nothing from the QuakeC. FTEQW, whose crossings this
 * follows, turns no late move.
 *
 * @module
 */

import type { Edict } from "../vm/edict_mem.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteFloat,
  msgWriteShort,
} from "../net/msg_write.ts";
import type { SizeBufLike } from "../net/framing.ts";
import {
  svc_icaro_teleport,
  TELEPORT_RING,
  TELEPORT_WRITE_MAX,
} from "../net/protocol/protocol_defs.ts";
import {
  quatThen,
  TURN_PORTAL,
  TURN_SET,
  turnMove,
  viewTurn,
} from "../sim/teleport_turn.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import type { Client } from "./state.ts";

const RING_MASK = TELEPORT_RING - 1;
const _turn = new Float64Array(4);
const _first = new Float64Array(4);

/** Forgets the turns: a new level, whose moves start from 0 */
export function svTeleportReset(client: Client): void {
  client.teleport.count = 0;
  client.teleport.seen = 0;
  client.teleport.numbered = 0;
  client.teleport.kind.fill(TURN_SET);
  client.teleport.turn.fill(0);
  // the identity, where no turn has filled a slot
  for (let i = 3; i < TELEPORT_RING * 4; i += 4) client.teleport.turn[i] = 1;
  client.teleport.move.fill(0);
  client.teleport.angles.fill(0);
  client.teleport.portalTurnMove = -1;
  client.teleport.portalStepTurned = false;
}

/** Numbers a new turn of kind, by _turn; returns its ring slot */
function svNewTurn(client: Client, kind: number): number {
  client.teleport.count = (client.teleport.count + 1) & 255;
  if (client.teleport.numbered < 255) client.teleport.numbered++;
  const at = client.teleport.count & RING_MASK;
  client.teleport.kind[at] = kind;
  for (let i = 0; i < 4; i++) client.teleport.turn[at * 4 + i] = _turn[i];
  client.teleport.portalTurnMove = -1;
  return at;
}

/**
 * Numbers a turn of ent's view to ent.v.angles (sent with svc_setangle): the
 * Euler delta from the angles of the last move run, as revision 9 added them
 */
export function svTeleportNote(client: Client, ent: Edict): void {
  for (let i = 0; i < 3; i++) {
    const delta = Math.fround(ent.v.angles[i]) - ent.v.v_angle[i];
    _turn[i] = ((delta % 360) + 360) % 360;
  }
  _turn[3] = 0;
  const at = svNewTurn(client, TURN_SET);
  for (let i = 0; i < 3; i++) {
    client.teleport.angles[at * 3 + i] = ent.v.angles[i];
  }
}

/**
 * Numbers the turn of a portal crossing in move `sequence`, whose view it
 * turned from `from` to `to`. A second crossing in the same move's steps
 * joins the first, which no message has carried yet.
 */
export function svPortalTurnNote(
  client: Client,
  sequence: number,
  from: Vec3Read,
  to: Vec3Read,
): void {
  if (
    client.teleport.portalTurnMove >= 0 &&
    client.teleport.portalTurnMove === sequence
  ) {
    const at = client.teleport.count & RING_MASK;
    viewTurn(from, to, _turn);
    for (let i = 0; i < 4; i++) _first[i] = client.teleport.turn[at * 4 + i];
    quatThen(_first, _turn, _first);
    for (let i = 0; i < 4; i++) client.teleport.turn[at * 4 + i] = _first[i];
    return;
  }
  viewTurn(from, to, _turn);
  const at = svNewTurn(client, TURN_PORTAL);
  client.teleport.move[at] = sequence & 0xffff;
  client.teleport.portalTurnMove = sequence;
}

/**
 * svc_icaro_teleport, in every message until the client's moves say it has
 * seen the newest turn: [byte] its number, [byte] how many turns follow (the
 * newest ones the client hasn't seen, at most TELEPORT_WRITE_MAX), and each,
 * oldest first: [byte] its kind (TURN_*), then for a TURN_SET [float] x 3
 * its Euler delta and [angle] x 3 the view angles it set, as svc_setangle
 * writes them; for a TURN_PORTAL [short] the sequence of the move that
 * crossed and [float] x 4 its rotation
 */
export function svTeleportWrite(client: Client, msg: SizeBufLike): void {
  let count = (client.teleport.count - client.teleport.seen) & 255;
  // the newest turn is sent: a crossing after this is a turn of its own,
  // even in the same move (a crossing outside a move's steps: #347)
  client.teleport.portalTurnMove = -1;
  if (count === 0) return;
  if (count > TELEPORT_WRITE_MAX) count = TELEPORT_WRITE_MAX;
  msgWriteByte(msg, svc_icaro_teleport);
  msgWriteByte(msg, client.teleport.count);
  msgWriteByte(msg, count);
  for (let n = count - 1; n >= 0; n--) {
    const at = (client.teleport.count - n) & RING_MASK;
    const kind = client.teleport.kind[at];
    msgWriteByte(msg, kind);
    if (kind === TURN_PORTAL) {
      msgWriteShort(msg, client.teleport.move[at]);
      for (let i = 0; i < 4; i++) {
        msgWriteFloat(msg, client.teleport.turn[at * 4 + i]);
      }
    } else {
      for (let i = 0; i < 3; i++) {
        msgWriteFloat(msg, client.teleport.turn[at * 4 + i]);
      }
      for (let i = 0; i < 3; i++) {
        msgWriteAngle(msg, client.teleport.angles[at * 3 + i]);
      }
    }
  }
}

/**
 * Turns the angles of a move its client made having seen turn seen, with
 * `predicted` crossings of its own since, by the turns after it
 * (teleport_turn.ts turnMove), and notes the newest turn it has seen
 */
export function svTeleportTurn(
  client: Client,
  seen: number,
  predicted: number,
  angles: Float32Array,
): void {
  // a turn not numbered yet: a move from the level before, or a lie
  if (((client.teleport.count - seen) & 255) > client.teleport.numbered) return;
  client.teleport.seen = seen;
  turnMove(
    angles,
    client.teleport.count,
    seen,
    predicted,
    client.teleport.kind,
    client.teleport.turn,
    RING_MASK,
  );
}
