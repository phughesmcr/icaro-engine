// Origin: Icaro
/**
 * Moves made before the client saw its view turned (revision 9). A teleport,
 * a respawn or any QuakeC `fixangle` turns the player's view on the server
 * at once, but the client goes on sending moves with its old view until the
 * snapshot that turns it arrives, a round trip later. NetQuake runs those
 * moves as they are, so a player leaving a teleporter at high ping is pushed
 * the way it came (tools/netplay/scenarios/teleport.js). Here each turn is
 * numbered: the server adds up how far each one turned the view, and every
 * move carries the number of the last turn its client had seen. A move made
 * before the newest turn is turned by the turns since, as if the client had
 * already seen them. The client turns its own unacknowledged moves the same
 * way when it learns of a turn (cl_pred.ts `clTeleportNote`), so prediction
 * agrees.
 *
 * Not in C. MVDSV's `MVD_PEXT1_HIGHLAGTELEPORT` (src/sv_user.c
 * `SV_RotateCmd`) rotates the forward and side moves of a teleport through a
 * mod's `.teleported` field; this turns the move's view angles, so aim turns
 * with it, and needs nothing from the QuakeC.
 *
 * @module
 */

import type { Edict } from "../progs/progs.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteFloat,
} from "../common/msg_io.ts";
import type { SizeBufLike } from "../../platform/net/net_framing.ts";
import { svc_icaro_teleport, TELEPORT_RING } from "../common/protocol_defs.ts";
import { teleportOffset } from "../common/teleport_turn.ts";
import type { Client } from "./server.ts";

const RING_MASK = TELEPORT_RING - 1;

/** Forgets the turns: a new level, whose moves start from 0 */
export function svTeleportReset(client: Client): void {
  client.teleports = 0;
  client.teleportSeen = 0;
  client.teleportCum.fill(0);
}

/**
 * Numbers a turn of ent's view to ent.v.angles (sent with svc_setangle): how
 * far it turns from the angles of the last move run, added to the turns
 * before
 */
export function svTeleportNote(client: Client, ent: Edict): void {
  const from = (client.teleports & RING_MASK) * 3;
  client.teleports = (client.teleports + 1) & 255;
  const to = (client.teleports & RING_MASK) * 3;
  const cum = client.teleportCum;
  for (let i = 0; i < 3; i++) {
    client.teleportAngles[i] = ent.v.angles[i];
    const sum = cum[from + i] + (client.teleportAngles[i] - ent.v.v_angle[i]);
    cum[to + i] = ((sum % 360) + 360) % 360;
  }
}

/**
 * svc_icaro_teleport, in every message until the client's moves say it has
 * seen the newest turn: [byte] its number, [float] x 3 the turns added up,
 * [angle] x 3 the view angles it set, as svc_setangle writes them
 */
export function svTeleportWrite(client: Client, msg: SizeBufLike): void {
  if (client.teleportSeen === client.teleports) return;
  msgWriteByte(msg, svc_icaro_teleport);
  msgWriteByte(msg, client.teleports);
  const at = (client.teleports & RING_MASK) * 3;
  for (let i = 0; i < 3; i++) msgWriteFloat(msg, client.teleportCum[at + i]);
  for (let i = 0; i < 3; i++) msgWriteAngle(msg, client.teleportAngles[i]);
}

/**
 * Turns the angles of a move its client made having seen turn seen by the
 * turns since (teleport_turn.ts teleportOffset), and notes the newest turn it
 * has seen
 */
export function svTeleportTurn(
  client: Client,
  seen: number,
  angles: Float32Array,
): void {
  client.teleportSeen = seen;
  const behind = (client.teleports - seen) & 255;
  if (behind === 0 || behind >= TELEPORT_RING) return;
  const cum = client.teleportCum;
  const now = (client.teleports & RING_MASK) * 3;
  const then = (seen & RING_MASK) * 3;
  for (let i = 0; i < 3; i++) {
    angles[i] = angles[i] + teleportOffset(cum[now + i], cum[then + i]);
  }
}
