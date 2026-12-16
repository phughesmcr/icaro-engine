// Origin: Icaro
// The game's official servers: the ones whoever deploys this page runs, always
// on or for an event (docs/wiki/netplay.md "Official servers"). Join Game lists
// them above the players' rooms, and a ?connect= link joins only these. Add a
// line for each server and deploy the page:
//
//   {
//     name: "Official deathmatch", // up to 22 characters
//     address: "wss://play.example.com",
//     base: "icaro", // what the server runs, as a link's ?base=
//     games: ["mygame"], // and its ?game= directories
//   },

import type { OfficialServer } from "../../../src/net/official_servers.ts";

export const OFFICIAL_SERVERS: readonly OfficialServer[] = [];
