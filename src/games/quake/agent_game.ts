// Origin: Icaro
// What the agent knows of Quake: weapons, items, keys and model kinds. The
// agent (agent/) reads it through RegisteredGame.agent and imports nothing from
// this file.

import { cl } from "../../client/session.ts";
import {
  type AgentCombat,
  type AgentGame,
  type AgentText,
  type AgentWeaponLimit,
  QUAKE_FAIR_IMPULSES,
} from "../../game-api/agent_game.ts";
import {
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SHELLS,
} from "../../sim/limits.ts";
import {
  IT_ARMOR1,
  IT_ARMOR2,
  IT_ARMOR3,
  IT_AXE,
  IT_GRENADE_LAUNCHER,
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_KEY1,
  IT_KEY2,
  IT_LIGHTNING,
  IT_NAILGUN,
  IT_QUAD,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUIT,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
} from "./constants.ts";
import { quakeArgsState } from "./content.ts";

const TEXT: AgentText = {
  title: " (Quake)",
  impulse:
    "impulse: 1-8 weapon select (1 axe, 2 shotgun, 3 super shotgun, 4 nailgun, ...).",
  use: "The use button is not Quake's way to press things (see icaro.use).",
  attackHow: "killed, gone, out of sight, out of ammo, died...",
  playerFacts:
    "ground, water, dead, hp, armor, armor_type, weapon, ammo, shells nails rockets\n        cells, keys, powerups, ",
};

// Model names (without progs/ or maps/ and the extension) to short kinds.
// id1 only; anything else reports its file name.
const MODEL_KINDS: Record<string, string | undefined> = {
  soldier: "grunt",
  dog: "dog",
  ogre: "ogre",
  knight: "knight",
  hknight: "death_knight",
  demon: "fiend",
  shambler: "shambler",
  zombie: "zombie",
  wizard: "scrag",
  fish: "fish",
  shalrath: "vore",
  enforcer: "enforcer",
  tarbaby: "spawn",
  oldone: "shub",
  boss: "chthon",
  player: "player",
  backpack: "backpack",
  g_shot: "super_shotgun",
  g_nail: "nailgun",
  g_nail2: "super_nailgun",
  g_rock: "grenade_launcher",
  g_rock2: "rocket_launcher",
  g_light: "thunderbolt",
  quaddama: "quad",
  invulner: "pentagram",
  suit: "biosuit",
  invisibl: "ring",
  w_g_key: "gold_key",
  m_g_key: "gold_key",
  b_g_key: "gold_key",
  w_s_key: "silver_key",
  m_s_key: "silver_key",
  b_s_key: "silver_key",
  end1: "rune",
  end2: "rune",
  end3: "rune",
  end4: "rune",
  b_shell0: "shells",
  b_shell1: "shells_big",
  b_nail0: "nails",
  b_nail1: "nails_big",
  b_rock0: "rockets",
  b_rock1: "rockets_big",
  b_batt0: "cells",
  b_batt1: "cells_big",
  b_bh10: "health_small",
  b_bh25: "health",
  b_bh100: "megahealth",
  b_explob: "explobox",
  b_exbox2: "explobox",
  missile: "rocket_proj",
  grenade: "grenade_proj",
  spike: "nail_proj",
  s_spike: "nail_proj",
  laser: "laser_proj",
  k_spike: "knight_proj",
  w_spike: "scrag_proj",
  v_spike: "vore_proj",
  zom_gib: "zombie_gib_proj",
  lavaball: "lavaball",
};

const ARMOR_SKINS = ["green_armor", "yellow_armor", "red_armor"];

// Models never worth listing: gibs, heads, sprites, the view model
const SKIP_MODEL = /^(gib[0-9]|h_|v_|s_|bubble|flame|lavaball_sm)/;

const MONSTER_KINDS = new Set([
  "grunt",
  "dog",
  "ogre",
  "knight",
  "death_knight",
  "fiend",
  "shambler",
  "zombie",
  "scrag",
  "fish",
  "vore",
  "enforcer",
  "spawn",
  "shub",
  "chthon",
]);

const WEAPON_KINDS = new Set([
  "super_shotgun",
  "nailgun",
  "super_nailgun",
  "grenade_launcher",
  "rocket_launcher",
  "thunderbolt",
]);

const KEY_KINDS = new Set(["gold_key", "silver_key"]);

// The axe is first: its stat arrives as 0, so weapon index 1 is the special case
const WEAPON_NAMES: readonly (readonly [number, string])[] = [
  [IT_AXE, "axe"],
  [IT_SHOTGUN, "shotgun"],
  [IT_SUPER_SHOTGUN, "super_shotgun"],
  [IT_NAILGUN, "nailgun"],
  [IT_SUPER_NAILGUN, "super_nailgun"],
  [IT_GRENADE_LAUNCHER, "grenade_launcher"],
  [IT_ROCKET_LAUNCHER, "rocket_launcher"],
  [IT_LIGHTNING, "thunderbolt"],
];

// The server sends the weapon as a byte, so the axe (4096) arrives as 0
function holdsAxe(): boolean {
  return cl.stats[STAT_ACTIVEWEAPON] === 0 && (cl.items & IT_AXE) !== 0;
}

function weaponName(): string {
  const w = cl.stats[STAT_ACTIVEWEAPON];
  if (holdsAxe()) return "axe";
  if (w === 0) return "none";
  for (let i = 0; i < WEAPON_NAMES.length; i++) {
    if (w === WEAPON_NAMES[i][0]) return WEAPON_NAMES[i][1];
  }
  return String(w);
}

function armorType(items: number): string | null {
  if (items & IT_ARMOR3) return "red";
  if (items & IT_ARMOR2) return "yellow";
  if (items & IT_ARMOR1) return "green";
  return null;
}

function keyList(items: number): string[] {
  const k = [];
  if (items & IT_KEY1) k.push("silver");
  if (items & IT_KEY2) k.push("gold");
  return k;
}

function powerupList(items: number): string[] {
  const p = [];
  if (items & IT_QUAD) p.push("quad");
  if (items & IT_INVULNERABILITY) p.push("pent");
  if (items & IT_INVISIBILITY) p.push("ring");
  if (items & IT_SUIT) p.push("suit");
  return p;
}

function combat(): AgentCombat {
  const st = cl.stats;
  const items = cl.items;
  const armor = armorType(items);
  const keys = keyList(items);
  const powerups = powerupList(items);
  const weapon = weaponName();
  let clause = " armor=" + st[STAT_ARMOR] +
    (armor !== null ? "(" + armor + ")" : "");
  clause += " weapon=" + weapon + " ammo=" + st[STAT_AMMO];
  clause += " [sh" + st[STAT_SHELLS] + " nl" + st[STAT_NAILS] + " rk" +
    st[STAT_ROCKETS] + " ce" + st[STAT_CELLS] + "]";
  clause += " keys=" + (keys.length > 0 ? keys.join("+") : "-") +
    (powerups.length > 0 ? " powerups=" + powerups.join("+") : "");
  return {
    armor: st[STAT_ARMOR],
    armor_type: armor,
    weapon,
    ammo: st[STAT_AMMO],
    shells: st[STAT_SHELLS],
    nails: st[STAT_NAILS],
    rockets: st[STAT_ROCKETS],
    cells: st[STAT_CELLS],
    keys,
    powerups,
    clause,
  };
}

function mapGlyph(kind: string): number {
  if (MONSTER_KINDS.has(kind)) return 77; // 'M'
  if (KEY_KINDS.has(kind)) return 107; // 'k'
  if (WEAPON_KINDS.has(kind)) return 119; // 'w'
  if (kind === "explobox") return 120; // 'x'
  if (kind.endsWith("_proj") || kind === "lavaball") return 42; // '*'
  return 0;
}

function weaponLimit(): AgentWeaponLimit {
  return holdsAxe() ? "melee" : "ammo";
}

/** Quake's RegisteredGame.agent (client_registry.ts). */
// The mission packs' weapon impulses, as the Keys menu lists them (menu.ts
// quakeBindnames, after Ironwail's M_Keys_Populate): hipnotic's Laser Cannon
// (225) and Mjolnir (226), mg3's Laser Cannon
const HIPNOTIC_IMPULSES: readonly number[] = Object.freeze([
  ...QUAKE_FAIR_IMPULSES,
  225,
  226,
]);
const MG3_IMPULSES: readonly number[] = Object.freeze([
  ...QUAKE_FAIR_IMPULSES,
  225,
]);

function fairImpulses(): readonly number[] {
  if (quakeArgsState.hipnotic === true) return HIPNOTIC_IMPULSES;
  if (quakeArgsState.mg3 === true) return MG3_IMPULSES;
  return QUAKE_FAIR_IMPULSES;
}

export const quakeAgent: AgentGame = {
  text: TEXT,
  modelKind(base: string, skin: number): string {
    if (SKIP_MODEL.test(base)) return "";
    if (base === "armor") return ARMOR_SKINS[skin] ?? "armor";
    return MODEL_KINDS[base] ?? base;
  },
  monsterKinds: MONSTER_KINDS,
  mapGlyph,
  combat,
  keysGained(gained: number): string {
    if ((gained & (IT_KEY1 | IT_KEY2)) === 0) return "";
    const keys = keyList(gained);
    return keys.length > 0 ? keys.join("+") : "-";
  },
  weaponLimit,
  fairImpulses,
};
