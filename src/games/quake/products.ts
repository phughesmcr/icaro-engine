// Origin: Icaro
// Quake's product facts for the browser launcher, URL configuration and game
// data import (data only: no functions, no mutable state, no runtime imports).

import type { PlatformProducts } from "../../platform/ports/products_port.ts";

/** Frozen product facts for Quake, its mission packs, rerelease and LibreQuake. */
export const quakeProducts: PlatformProducts = Object.freeze({
  missionPacks: Object.freeze([
    "rogue",
    "hipnotic",
    "quoth",
  ]),
  baseDirs: Object.freeze({
    rerelease: "static/rerelease",
    librequake: "static/librequake",
  }),
  // Every 2021 rerelease pak has a bots/ directory and no original pak does.
  // Order matters: mapdb.json comes first (ignoring bots/); rogue comes before
  // ctf because the rogue pak has ctf1.bsp too.
  pakRules: Object.freeze([
    Object.freeze({
      has: Object.freeze(["mapdb.json"]),
      bots: "any",
      dir: "rerelease/id1",
      label: "Quake (2021 rerelease)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/hip1m1.bsp"]),
      bots: "required",
      dir: "rerelease/hipnotic",
      label: "Scourge of Armagon (rerelease)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/hip1m1.bsp"]),
      bots: "forbidden",
      dir: "hipnotic",
      label: "Scourge of Armagon",
    }),
    Object.freeze({
      has: Object.freeze(["maps/r1m1.bsp"]),
      bots: "required",
      dir: "rerelease/rogue",
      label: "Dissolution of Eternity (rerelease)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/r1m1.bsp"]),
      bots: "forbidden",
      dir: "rogue",
      label: "Dissolution of Eternity",
    }),
    Object.freeze({
      has: Object.freeze(["maps/e2m1.bsp"]),
      lacks: Object.freeze(["progs.dat"]),
      bots: "forbidden",
      dir: "id1",
      label: "Quake (registered)",
    }),
    // id1's pak0.pak, the shareware episode's pak (LibreQuake has lq_ maps)
    Object.freeze({
      has: Object.freeze(["progs.dat", "maps/e1m1.bsp"]),
      bots: "forbidden",
      dir: "id1/pak0",
      label: "Quake (pak0.pak)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/e5m1.bsp"]),
      bots: "required",
      dir: "rerelease/dopa",
      label: "Dimension of the Past",
    }),
    Object.freeze({
      has: Object.freeze(["mg-dawn.nfo"]),
      bots: "required",
      dir: "rerelease/mg3",
      label: "Dawn of the Machine",
    }),
    Object.freeze({
      has: Object.freeze(["maps/horde1.bsp"]),
      bots: "required",
      dir: "rerelease/mg1",
      label: "Dimension of the Machine",
    }),
    Object.freeze({
      has: Object.freeze(["maps/ctf1.bsp"]),
      bots: "required",
      dir: "rerelease/ctf",
      label: "Capture the Flag (rerelease)",
    }),
  ]),
  play: Object.freeze({
    libreQuake: Object.freeze({
      label: "LibreQuake",
      query: "?base=librequake",
    }),
    baseRegistered: Object.freeze({
      label: "Quake (registered)",
      query: "?base=id1",
    }),
    baseShareware: Object.freeze({
      label: "Quake (shareware)",
      query: "?base=id1",
    }),
    missionPacks: Object.freeze([
      Object.freeze({
        dir: "hipnotic",
        label: "Scourge of Armagon",
        query: "?game=hipnotic",
      }),
      Object.freeze({
        dir: "rogue",
        label: "Dissolution of Eternity",
        query: "?game=rogue",
      }),
    ]),
    namedMods: Object.freeze({
      quoth: "Quoth",
    }),
    rerelease: Object.freeze({
      dir: "rerelease/id1",
      label: "Quake (2021 rerelease)",
      query: "?base=rerelease",
    }),
    rereleaseAddons: Object.freeze([
      Object.freeze({
        dir: "rerelease/hipnotic",
        label: "Scourge of Armagon (rerelease)",
        query: "?base=rerelease&game=hipnotic",
      }),
      Object.freeze({
        dir: "rerelease/rogue",
        label: "Dissolution of Eternity (rerelease)",
        query: "?base=rerelease&game=rogue",
      }),
      Object.freeze({
        dir: "rerelease/mg1",
        label: "Dimension of the Machine",
        query: "?base=rerelease&game=mg1",
      }),
      Object.freeze({
        dir: "rerelease/mg3",
        label: "Dawn of the Machine",
        query: "?base=rerelease&game=mg3",
      }),
      Object.freeze({
        dir: "rerelease/dopa",
        label: "Dimension of the Past",
        query: "?base=rerelease&game=dopa",
      }),
      Object.freeze({
        dir: "rerelease/ctf",
        label: "Capture the Flag (rerelease)",
        query: "?base=rerelease&game=ctf",
      }),
    ]),
  }),
  intro: Object.freeze({
    gameLabels: Object.freeze({
      hipnotic: "Scourge of Armagon",
      rogue: "Dissolution of Eternity",
      quoth: "Quoth",
      mg1: "Dimension of the Machine",
      mg3: "Dawn of the Machine",
      dopa: "Dimension of the Past",
      ctf: "Capture the Flag",
    }),
    titles: Object.freeze({
      rerelease: "Quake (2021 rerelease)",
      libreQuake: "LibreQuake",
      defaultGame: "Quake",
    }),
    libreQuake: Object.freeze({
      about: "A full free game made for Quake's engine.",
      licence:
        "Its art is under the BSD 3-clause licence and its QuakeC under the " +
        "GPL-2.",
      url: "https://github.com/lavenderdotpet/LibreQuake",
    }),
    filesHelp: Object.freeze([
      "Quake: pak0.pak and pak1.pak from its id1 folder. Mission packs and " +
      "mods need those too. The 2021 rerelease has paks of its own.",
    ]),
    needs: Object.freeze({
      base: "pak0.pak from your copy of Quake",
      registered: "pak0.pak and pak1.pak from your copy of Quake",
      rerelease: "the paks of the 2021 rerelease",
    }),
  }),
});
