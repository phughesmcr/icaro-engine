// Origin: Icaro
// What the server's PROTOCOL_ICARO hello declared, for the parse modules.

/**
 * What the last PROTOCOL_ICARO hello declared (protocol.ts): the game profile
 * and the required and optional capability words (unsigned, word 0 first).
 * Meaningful while cl.protocol is PROTOCOL_ICARO.
 */
export const clIcaro: {
  game: string;
  required: number[];
  optional: number[];
  /** the server's csprogs.dat: `comBlockChecksum` and size, 0 and 0 for none */
  csprogsHash: number;
  csprogsSize: number;
} = {
  game: "", // the installed game's (gameClientState.protocolId) once read
  required: [],
  optional: [],
  csprogsHash: 0,
  csprogsSize: 0,
};
