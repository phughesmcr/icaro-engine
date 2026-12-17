// Origin: Icaro
// What the server's PROTOCOL_ICARO hello declared, for the parse modules.

/**
 * What the last PROTOCOL_ICARO hello declared (protocol.ts): the game profile
 * and the server's csprogs.dat. Meaningful while cl.protocol is PROTOCOL_ICARO.
 */
export const clIcaro: {
  game: string;
  /** the server's csprogs.dat: `comBlockChecksum` and size, 0 and 0 for none */
  csprogsHash: number;
  csprogsSize: number;
} = {
  game: "", // the installed game's (gameClientState.protocolId) once read
  csprogsHash: 0,
  csprogsSize: 0,
};
