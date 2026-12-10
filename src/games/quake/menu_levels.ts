// Origin: WinQuake/menu.c; Ironwail Quake/menu.c
// the episode and level tables
// LibreQuake's are Icaro's own.

import { COM_FileExists } from "../../core/pak/pak.ts";
import { com_args_state } from "../../core/common/com_args_state.ts";
import { quake_args_state } from "./content.ts";
import type {
  MenuEpisode,
  MenuLevel,
  RoomMenuGame,
} from "../shared/menu/menu_game.ts";
import type { MapsMenuGame } from "../shared/menu/menu_maps.ts";

// Level data (menu.c levels[]): the shareware Episode 1, then registered
const levels = [
  { name: "start", description: "Entrance" }, // 0

  { name: "e1m1", description: "Slipgate Complex" }, // 1
  { name: "e1m2", description: "Castle of the Damned" },
  { name: "e1m3", description: "The Necropolis" },
  { name: "e1m4", description: "The Grisly Grotto" },
  { name: "e1m5", description: "Gloom Keep" },
  { name: "e1m6", description: "The Door To Chthon" },
  { name: "e1m7", description: "The House of Chthon" },
  { name: "e1m8", description: "Ziggurat Vertigo" },

  // Registered id1 levels (menu.c levels[]), offered when registered
  { name: "e2m1", description: "The Installation" }, // 9
  { name: "e2m2", description: "Ogre Citadel" },
  { name: "e2m3", description: "Crypt of Decay" },
  { name: "e2m4", description: "The Ebon Fortress" },
  { name: "e2m5", description: "The Wizard's Manse" },
  { name: "e2m6", description: "The Dismal Oubliette" },
  { name: "e2m7", description: "Underearth" },

  { name: "e3m1", description: "Termination Central" }, // 16
  { name: "e3m2", description: "The Vaults of Zin" },
  { name: "e3m3", description: "The Tomb of Terror" },
  { name: "e3m4", description: "Satan's Dark Delight" },
  { name: "e3m5", description: "Wind Tunnels" },
  { name: "e3m6", description: "Chambers of Torment" },
  { name: "e3m7", description: "The Haunted Halls" },

  { name: "e4m1", description: "The Sewage System" }, // 23
  { name: "e4m2", description: "The Tower of Despair" },
  { name: "e4m3", description: "The Elder God Shrine" },
  { name: "e4m4", description: "The Palace of Hate" },
  { name: "e4m5", description: "Hell's Atrium" },
  { name: "e4m6", description: "The Pain Maze" },
  { name: "e4m7", description: "Azure Agony" },
  { name: "e4m8", description: "The Nameless City" },

  { name: "end", description: "Shub-Niggurath's Pit" }, // 31

  { name: "dm1", description: "Place of Two Deaths" }, // 32
  { name: "dm2", description: "Claustrophobopolis" },
  { name: "dm3", description: "The Abandoned Base" },
  { name: "dm4", description: "The Bad Place" },
  { name: "dm5", description: "The Cistern" },
  { name: "dm6", description: "The Dark Zone" },
];

const episodes = [
  { description: "Welcome to Quake", firstLevel: 0, levels: 1 },
  { description: "Doomed Dimension", firstLevel: 1, levels: 8 },

  // registered only (menu.c episodes[]); see M_NumEpisodes
  { description: "Realm of Black Magic", firstLevel: 9, levels: 7 },
  { description: "Netherworld", firstLevel: 16, levels: 7 },
  { description: "The Elder World", firstLevel: 23, levels: 8 },
  { description: "Final Level", firstLevel: 31, levels: 1 },
  { description: "id1 Deathmatch", firstLevel: 32, levels: 6 },
];

// The episodes before these are in the shareware pak
const SHAREWARE_EPISODES = 2;

//MED 01/06/97 added hipnotic levels
const hipnoticlevels = [
  { name: "start", description: "Command HQ" }, // 0

  { name: "hip1m1", description: "The Pumping Station" }, // 1
  { name: "hip1m2", description: "Storage Facility" },
  { name: "hip1m3", description: "The Lost Mine" },
  { name: "hip1m4", description: "Research Facility" },
  { name: "hip1m5", description: "Military Complex" },

  { name: "hip2m1", description: "Ancient Realms" }, // 6
  { name: "hip2m2", description: "The Black Cathedral" },
  { name: "hip2m3", description: "The Catacombs" },
  { name: "hip2m4", description: "The Crypt" },
  { name: "hip2m5", description: "Mortum's Keep" },
  { name: "hip2m6", description: "The Gremlin's Domain" },

  { name: "hip3m1", description: "Tur Torment" }, // 12
  { name: "hip3m2", description: "Pandemonium" },
  { name: "hip3m3", description: "Limbo" },
  { name: "hip3m4", description: "The Gauntlet" },

  { name: "hipend", description: "Armagon's Lair" }, // 16

  { name: "hipdm1", description: "The Edge of Oblivion" }, // 17
];

//PGM 01/07/97 added rogue levels
//PGM 03/02/97 added dmatch level
const roguelevels = [
  { name: "start", description: "Split Decision" },
  { name: "r1m1", description: "Deviant's Domain" },
  { name: "r1m2", description: "Dread Portal" },
  { name: "r1m3", description: "Judgement Call" },
  { name: "r1m4", description: "Cave of Death" },
  { name: "r1m5", description: "Towers of Wrath" },
  { name: "r1m6", description: "Temple of Pain" },
  { name: "r1m7", description: "Tomb of the Overlord" },
  { name: "r2m1", description: "Tempus Fugit" },
  { name: "r2m2", description: "Elemental Fury I" },
  { name: "r2m3", description: "Elemental Fury II" },
  { name: "r2m4", description: "Curse of Osiris" },
  { name: "r2m5", description: "Wizard's Keep" },
  { name: "r2m6", description: "Blood Sacrifice" },
  { name: "r2m7", description: "Last Bastion" },
  { name: "r2m8", description: "Source of Evil" },
  { name: "ctf1", description: "Division of Change" },
];

//MED 01/06/97  added hipnotic episodes
const hipnoticepisodes = [
  { description: "Scourge of Armagon", firstLevel: 0, levels: 1 },
  { description: "Fortress of the Dead", firstLevel: 1, levels: 5 },
  { description: "Dominion of Darkness", firstLevel: 6, levels: 6 },
  { description: "The Rift", firstLevel: 12, levels: 4 },
  { description: "Final Level", firstLevel: 16, levels: 1 },
  { description: "Deathmatch Arena", firstLevel: 17, levels: 1 },
];

//PGM 01/07/97 added rogue episodes
//PGM 03/02/97 added dmatch episode
const rogueepisodes = [
  { description: "Introduction", firstLevel: 0, levels: 1 },
  { description: "Hell's Fortress", firstLevel: 1, levels: 7 },
  { description: "Corridors of Time", firstLevel: 8, levels: 8 },
  { description: "Deathmatch Arena", firstLevel: 16, levels: 1 },
];

// LibreQuake's levels. An Icaro addition: no reference port has this table.
// The game options menu offers it when LibreQuake is the mounted data (the
// id1 table's e1m1 and the rest don't exist there). Titles are the maps'
// worldspawn "message" keys, from LibreQuake v0.09-beta. The stub maps
// without a title or monsters (lq_e1m6, lq_e2m1, lq_e2m6, lq_e2m7, lq_e3m5,
// lq_e3m7, lq_e4m2, lq_e4m6 to lq_e4m8 and lq_end) are left out.
const LQ_EPISODES = [
  {
    description: "Start",
    levels: [["start", "Episode Select"]],
  },
  {
    description: "Episode 0",
    levels: [
      ["lq_e0m1", "Baseless Base Banter"],
      ["lq_e0m2", "Cruel Cave Conundrum"],
      ["lq_e0m3", "Mountainous Mining Menace"],
      ["lq_e0m4", "Feint-free funtime"],
      ["lq_e0m5", "Adequate Aquatic Adventure"],
      ["lq_e0m6", "Great Greek Grinder"],
      ["lq_e0m7", "Beyond Baneful Boundaries"],
      ["lq_e0m8", "Satan's Smelly Spawn"],
    ],
  },
  {
    description: "Episode 1",
    levels: [
      ["lq_e1m1", "Rats Behind Bars"],
      ["lq_e1m2", "The Feudal Anomaly"],
      ["lq_e1m3", "Rogue's Passage"],
      ["lq_e1m4", "Dismal Shores"],
      ["lq_e1m5", "Gloomliths"],
      ["lq_e1m7", "Raging Core"],
      ["lq_e1m8", "That's my Ex, Calibur!"],
    ],
  },
  {
    description: "Episode 2",
    levels: [
      ["lq_e2m2", "Dirge of the Depths"],
      ["lq_e2m3", "Corpse army"],
      ["lq_e2m4", "Earth's Reclaiming"],
      ["lq_e2m5", "Meeting of The Parasites"],
    ],
  },
  {
    description: "Episode 3",
    levels: [
      ["lq_e3m1", "Rampant Reactor Rage"],
      ["lq_e3m2", "Ghastly Greek Gorge"],
      ["lq_e3m3", "Deep Myst"],
      ["lq_e3m4", "Hounds of The Depths"],
      ["lq_e3m6", "Holy Bloated Corpse"],
    ],
  },
  {
    description: "Episode 4",
    levels: [
      ["lq_e4m1", "Damnation Station"],
      ["lq_e4m3", "Will of the Machine"],
      ["lq_e4m4", "Steel Forest"],
      ["lq_e4m5", "Copper Citadel"],
    ],
  },
  {
    description: "LibreQuake Deathmatch",
    levels: [
      ["lqdm1", "Solstice"],
      ["lqdm2", "Torture Pit"],
      ["lqdm3", "Hyperborea"],
      ["lqdm4", "Psychofuge"],
      ["lqdm5", "Transport Tubes"],
      ["lqdm6", "Ghost Quarter"],
      ["lqdm7", "Boomstick Basement"],
      ["lqdm8", "Alichar Sector"],
      ["lqdm9", "The Outlands"],
      ["lqdm10", "Lucifer's Gambit"],
      ["lqdm11", "The Wicked Night"],
      ["lqdm12", "Javelin"],
      ["lqdm13", "Death Provides No Return"],
    ],
  },
];

// The levels and episodes (in the shapes of levels[] and episodes[]) of the
// LibreQuake that is mounted, or null while it is not. Maps in its paks are
// checked by name, so the lite release (the start map and episode 0) offers
// only those. The deathmatch maps are loose files that the search path can't
// list, so they are offered with the full release, which is the one that has
// lq_e1m1. Both answers are kept until the game options menu opens again
// (M_Menu_GameOptions_f), since the menu draws ask every frame and
// COM_FileExists walks every pak's directory.
let m_lq: { levels: MenuLevel[]; episodes: MenuEpisode[] } | null = null;
let m_lq_checked = false;

/** Makes M_LibreQuake look again: the mounted data may have changed. */
function M_LibreQuake_Recheck() {
  m_lq_checked = false;
}

function M_LibreQuake() {
  if (m_lq_checked) return m_lq;
  m_lq_checked = true;
  m_lq = null;
  if (COM_FileExists("maps/lq_e0m1.bsp") < 0) return null;

  const full = COM_FileExists("maps/lq_e1m1.bsp") >= 0;
  const lqlevels: MenuLevel[] = [];
  const lqepisodes: MenuEpisode[] = [];
  for (const group of LQ_EPISODES) {
    const firstLevel = lqlevels.length;
    for (const [name, description] of group.levels) {
      const there = name.startsWith("lqdm") ?
        full :
        COM_FileExists("maps/" + name + ".bsp") >= 0;
      if (there) lqlevels.push({ name: name, description: description });
    }
    const count = lqlevels.length - firstLevel;
    if (count > 0) {
      lqepisodes.push({
        description: group.description,
        firstLevel: firstLevel,
        levels: count,
      });
    }
  }
  m_lq = { levels: lqlevels, episodes: lqepisodes };
  return m_lq;
}

/**
 * The episode list for the running game (menu.c picks hipnotic, then rogue,
 * then id1 at each use; Icaro adds LibreQuake before id1).
 */
function M_GameEpisodes() {
  if (quake_args_state.hipnotic) return hipnoticepisodes;
  if (quake_args_state.rogue) return rogueepisodes;
  const lq = M_LibreQuake();
  if (lq !== null) return lq.episodes;
  return episodes;
}

/**
 * menu.c M_NetStart_Change: 6 for hipnotic, 4 for rogue, 7 when registered
 * and 2 for shareware.
 */
export function M_NumEpisodes(): number {
  if (quake_args_state.hipnotic || quake_args_state.rogue) {
    return M_GameEpisodes().length;
  }
  if (M_LibreQuake() !== null) return M_GameEpisodes().length;
  return com_args_state.registered !== null &&
      com_args_state.registered.value !== 0 ?
    episodes.length :
    SHAREWARE_EPISODES;
}

// Ironwail Modlist_GetFullName, for the directories known here
const MOD_TITLES: Record<string, string> = {
  ad: "Arcane Dimensions",
  copper: "Copper",
  ctf: "Capture the Flag",
  dopa: "Dimension of the Past",
  hipnotic: "Scourge of Armagon",
  mg1: "Dimension of the Machine",
  mg3: "Dimension of the Doomed",
  quoth: "Quoth",
  rogue: "Dissolution of Eternity",
};

/** The Levels and Mods menus' titles (menu_maps.ts). */
export const quakeMapsMenu: MapsMenuGame = {
  recheck: M_LibreQuake_Recheck,
  baseHeading: () =>
    M_LibreQuake() !== null ? "LibreQuake levels" : "Original Quake levels",
  // from the game options menu's tables
  levelTitle(name, base) {
    const lower = name.toLowerCase();
    const lq = M_LibreQuake();
    let table: readonly MenuLevel[] = [];
    if (lq !== null && (base || lower.startsWith("lq"))) table = lq.levels;
    else if (base) table = levels;
    else if (quake_args_state.hipnotic) table = hipnoticlevels;
    else if (quake_args_state.rogue) table = roguelevels;
    for (const level of table) {
      if (level.name === lower) return level.description;
    }
    return "";
  },
  dirTitle(dir) {
    if (dir === "id1") return M_LibreQuake() !== null ? "LibreQuake" : "Quake";
    return Object.hasOwn(MOD_TITLES, dir) ? MOD_TITLES[dir] : "";
  },
};

// menu.c M_GameOptions_Draw's teamplay names; Rogue's add four
const teamplaynames = ["Off", "No Friendly Fire", "Friendly Fire"];
const rogueteamplaynames = [
  ...teamplaynames,
  "Tag",
  "Capture the Flag",
  "One Flag CTF",
  "Three Team CTF",
];

/** Quake's episodes, levels and teamplay names for the game options menu. */
export const quakeRoomMenu: RoomMenuGame = {
  recheck: M_LibreQuake_Recheck,
  episodes: M_GameEpisodes,
  numEpisodes: M_NumEpisodes,
  level(index) {
    const lq = quake_args_state.hipnotic || quake_args_state.rogue ?
      null :
      M_LibreQuake();
    const list = quake_args_state.hipnotic ?
      hipnoticlevels :
      quake_args_state.rogue ?
      roguelevels :
      lq !== null ?
      lq.levels :
      levels;
    return list[index];
  },
  teamplayNames: () =>
    quake_args_state.rogue ? rogueteamplaynames : teamplaynames,
};
