// Origin: Icaro
// Product-data port (src/games/quake/products.ts -> src/platform/browser/).
// Holds the types, setter and getter for game-specific product facts (mission
// packs, bases, pak recognition rules, play options, launcher titles and
// notices). The entry point installs the data once before anything reads it.

/** Whether a pak rule requires, forbids or ignores a bots/ entry. */
type PakBotsMatch = "required" | "forbidden" | "any";

/** One ordered rule udClassifyPak checks against a pak's file names. */
interface PakRule {
  readonly has: readonly string[];
  readonly lacks?: readonly string[];
  readonly bots: PakBotsMatch;
  readonly dir: string;
  readonly label: string;
}

/** A label and query string for a playable option. */
interface PlayOptionData {
  readonly label: string;
  readonly query: string;
}

/** A product entry checked by its pak directory and offered with a query. */
interface PlayProductEntry {
  readonly dir: string;
  readonly label: string;
  readonly query: string;
}

/** Product facts udPlayOptions and udImport read. */
interface PlayOptionsData {
  readonly libreQuake: PlayOptionData;
  readonly baseRegistered: PlayOptionData;
  readonly baseShareware: PlayOptionData;
  readonly missionPacks: readonly PlayProductEntry[];
  readonly namedMods: Readonly<Record<string, string>>;
  readonly rerelease: PlayProductEntry;
  readonly rereleaseAddons: readonly PlayProductEntry[];
}

/** Product titles, game labels and notices the launcher reads. */
interface IntroProductsData {
  readonly gameLabels: Readonly<Record<string, string>>;
  readonly titles: {
    readonly rerelease: string;
    readonly libreQuake: string;
    readonly defaultGame: string;
  };
  /** What the launcher says of LibreQuake, and where its page is */
  readonly libreQuake: {
    readonly about: string;
    readonly licence: string;
    readonly url: string;
  };
  /** What to add for each kind of the game's own data, a paragraph each */
  readonly filesHelp: readonly string[];
  /** What a link still needs, after "It needs" */
  readonly needs: {
    readonly base: string;
    readonly registered: string;
    readonly rerelease: string;
  };
}

/** Content facts supplied by a game module to platform/browser/. */
export interface PlatformProducts {
  /** ?game= names that stand in for mission-pack flags (e.g. -rogue) */
  readonly missionPacks: readonly string[];
  /** Game-specific ?base= names and their directories (excluding icaro) */
  readonly baseDirs: Readonly<Record<string, string>>;
  /** Ordered rules udClassifyPak walks to recognise a pak */
  readonly pakRules: readonly PakRule[];
  /** Labels, queries and add-on lists for udPlayOptions */
  readonly play: PlayOptionsData;
  /** Game labels, titles and words for the launcher and the Game data page */
  readonly intro: IntroProductsData;
}

let _products: PlatformProducts | null = null;

/**
 * Installs the product facts that url_config.ts, userdata.ts and intro.ts
 * read. Called once by the entry point before any URL or pak function runs.
 */
export function productsSet(products: PlatformProducts | null): void {
  _products = products;
}

/** Returns the installed product facts, or throws if productsSet wasn't called. */
export function productsGet(): PlatformProducts {
  if (_products === null) {
    throw new Error(
      "Products_Get: product data not installed; call Products_Set first",
    );
  }
  return _products;
}
