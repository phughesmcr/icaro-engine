// Whether a fork's own game directory may ship with the client build
// (build.js --game <game>), and its paks if so: the paks of
// <data>/icaro/<game>/, the one thing ever copied from the data folder, to
// static/icaro/<game>/pakN.pak (Client_GamePakPath), and the game named in
// dist/index.html so the page plays it by default (join.js Client_GamePage).
// Client_GameDenyReason refuses the names of id's, commercial and
// LibreQuake's folders and the reserved ones; Client_GamePaks takes only
// pak0.pak, pak1.pak, ... in order, never a symlink; and
// Client_CommercialMatches refuses a pak holding a file of id's or commercial
// data found in the same data folder (CLIENT_COMMERCIAL_DIRS). Loose files in
// the game directory don't ship, but for what its icaro.json asks of the page
// (game_settings.js): the pictures and font it names.
//
// The pak reader here is the build's own, a pure function: src/fs/game_files.ts
// COM_LoadPackDirectory writes comModified, prints and records the pack.

import {
  Client_CheckIcon,
  Client_CheckStyleFile,
  Client_GameSettings,
  Client_PngSize,
  CLIENT_SETTINGS_FILE,
} from "./game_settings.js";
import { quakeProducts } from "../../src/games/quake/products.ts";
import { MAX_FILES_IN_PACK } from "../../src/fs/pak_format.ts";
import { comGameDirIsValid } from "../../src/platform/sys.ts";
import {
  CLIENT_CLOUDFLARE_LIMIT,
  CLIENT_DATA_DIRS,
  Client_LimitText,
} from "./policy.js";

/**
 * The game named by --game <game> in args (the build's command line), or null
 * without --game. Throws if --game isn't followed by a name.
 */
export function Client_GameArg(args) {
  const at = args.indexOf("--game");
  if (at === -1) return null;
  const game = args[at + 1];
  if (game === undefined || game.startsWith("--")) {
    throw new Error("--game needs a game directory's name");
  }
  return game;
}

/** Where a game directory's paks go in dist/, beside Icaro's base. */
export const CLIENT_GAME_ROOT = "static/icaro/";

/** The path in dist/ (and on the site) of a game's pak number index. */
export function Client_GamePakPath(game, index) {
  return CLIENT_GAME_ROOT + game + "/pak" + index + ".pak";
}

/**
 * Why game can't be deployed as a game directory, or null if it may be: a
 * name the engine takes as a game directory (comGameDirIsValid, which also
 * refuses the reserved ones), and none of CLIENT_DATA_DIRS or the mission packs'
 * ?game= reads as a flag (quakeProducts.missionPacks), in any case.
 */
export function Client_GameDenyReason(game) {
  if (comGameDirIsValid(game) === false) {
    return "not a game directory name (1 to 32 letters, digits, _, - and ., " +
      "not a reserved one)";
  }
  const lower = game.toLowerCase();
  if (CLIENT_DATA_DIRS.some((row) => row.name === lower)) {
    return "registered data or CD rips (" + game + ")";
  }
  if (quakeProducts.missionPacks.includes(lower)) {
    return "a mission pack's name (" + game + ")";
  }
  return null;
}

/**
 * The paks to ship from a game directory's listing, entries as Deno.readDir
 * gives them ({ name, isFile, isDirectory, isSymlink }): { paks, skipped,
 * error }. paks are the names of pak0.pak, pak1.pak, ... in order (in any
 * case, as comAddPakSequence tries both), skipped what else is there, which
 * doesn't ship. error is set for a symlink, a missing pak0.pak, or a pak that
 * would never load because one before it is missing.
 */
export function Client_GamePaks(entries) {
  const byIndex = new Map();
  const skipped = [];
  for (const entry of entries) {
    if (entry.isSymlink === true) {
      return { paks: [], skipped, error: entry.name + " is a symlink" };
    }
    const m = /^pak(0|[1-9][0-9]*)\.pak$/i.exec(entry.name);
    if (m === null || entry.isFile !== true) {
      skipped.push(entry.name);
      continue;
    }
    const index = Number(m[1]);
    if (byIndex.has(index)) {
      return {
        paks: [],
        skipped,
        error: "two paks numbered " + index + ": " + byIndex.get(index) +
          " and " + entry.name,
      };
    }
    byIndex.set(index, entry.name);
  }
  const paks = [];
  while (byIndex.has(paks.length)) paks.push(byIndex.get(paks.length));
  if (paks.length === 0) {
    return { paks, skipped, error: "no pak0.pak" };
  }
  if (byIndex.size !== paks.length) {
    const stray = [...byIndex.values()].filter((n) =>
      paks.includes(n) === false
    );
    return {
      paks: [],
      skipped,
      error: stray.join(", ") + " would never load: pak" + paks.length +
        ".pak is missing",
    };
  }
  skipped.sort();
  return { paks, skipped, error: null };
}

const PAK_HEADER_BYTES = 12;
const PAK_ENTRY_BYTES = 64;
const PAK_NAME_BYTES = 56;

/** Whether header (a pak's first 12 bytes, or more) starts with "PACK". */
export function Client_IsPak(header) {
  return header.byteLength >= PAK_HEADER_BYTES &&
    String.fromCharCode(header[0], header[1], header[2], header[3]) === "PACK";
}

/**
 * A pak's directory from its 12-byte header, the directory's bytes (null to
 * get only where it is) and the file's size: { dirofs, dirlen, entries }, each
 * entry { name, offset, size }. Throws on anything that isn't a pak whose
 * entries all lie inside the file.
 */
export function Client_PakDirectory(header, dir, fileSize) {
  if (Client_IsPak(header) === false) throw new Error("not a pak");
  const view = new DataView(header.buffer, header.byteOffset, 12);
  const dirofs = view.getInt32(4, true);
  const dirlen = view.getInt32(8, true);
  if (
    dirofs < PAK_HEADER_BYTES || dirlen < 0 || dirlen % PAK_ENTRY_BYTES !== 0 ||
    dirofs + dirlen > fileSize
  ) {
    throw new Error("not a pak (bad directory)");
  }
  if (dir === null) return { dirofs, dirlen, entries: [] };
  const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entries = [];
  for (let pos = 0; pos + PAK_ENTRY_BYTES <= dirlen; pos += PAK_ENTRY_BYTES) {
    let name = "";
    for (let i = 0; i < PAK_NAME_BYTES && dir[pos + i] !== 0; i++) {
      name += String.fromCharCode(dir[pos + i]);
    }
    const offset = dv.getInt32(pos + PAK_NAME_BYTES, true);
    const size = dv.getInt32(pos + PAK_NAME_BYTES + 4, true);
    if (offset < 0 || size < 0 || offset + size > fileSize) {
      throw new Error("not a pak (" + name + " lies outside it)");
    }
    entries.push({ name, offset, size });
  }
  return { dirofs, dirlen, entries };
}

/** The directory of a pak held whole in bytes (Client_PakDirectory). */
export function Client_PakEntries(bytes) {
  const { dirofs, dirlen } = Client_PakDirectory(bytes, null, bytes.byteLength);
  return Client_PakDirectory(
    bytes,
    bytes.subarray(dirofs, dirofs + dirlen),
    bytes.byteLength,
  ).entries;
}

/**
 * The pak bytes with data added as name, in place of any file of that name.
 * The files keep their bytes and order: only the directory is written anew.
 */
export function Client_PakAdd(bytes, name, data) {
  const { dirofs, dirlen } = Client_PakDirectory(bytes, null, bytes.byteLength);
  const entries = Client_PakDirectory(
    bytes,
    bytes.subarray(dirofs, dirofs + dirlen),
    bytes.byteLength,
  ).entries;
  const kept = [];
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].name.toLowerCase() === name.toLowerCase()) continue;
    const at = dirofs + i * PAK_ENTRY_BYTES;
    kept.push(bytes.subarray(at, at + PAK_ENTRY_BYTES));
  }
  // the engine refuses to mount a pak of more
  if (kept.length >= MAX_FILES_IN_PACK) {
    throw new Error(
      "the pak already holds " + kept.length + " files, with no room for " +
        name + ": split it into more paks",
    );
  }
  const newDirofs = bytes.byteLength + data.byteLength;
  const newDirlen = (kept.length + 1) * PAK_ENTRY_BYTES;
  const out = new Uint8Array(newDirofs + newDirlen);
  out.set(bytes);
  out.set(data, bytes.byteLength);
  kept.forEach((record, i) => out.set(record, newDirofs + i * PAK_ENTRY_BYTES));
  const added = newDirofs + kept.length * PAK_ENTRY_BYTES;
  for (let i = 0; i < name.length; i++) out[added + i] = name.charCodeAt(i);
  const view = new DataView(out.buffer);
  view.setInt32(added + PAK_NAME_BYTES, bytes.byteLength, true);
  view.setInt32(added + PAK_NAME_BYTES + 4, data.byteLength, true);
  view.setInt32(4, newDirofs, true);
  view.setInt32(8, newDirlen, true);
  return out;
}

/**
 * The folders under the data folder whose paks hold id's or other commercial
 * data (CLIENT_DATA_DIRS rows marked commercial): a game's paks may not repeat a file
 * of theirs (Client_CommercialMatches).
 */
export const CLIENT_COMMERCIAL_DIRS = Object.freeze(
  CLIENT_DATA_DIRS.filter((row) => row.commercial).map((row) => row.name),
);

/**
 * Files smaller than this aren't compared: a few bytes of config could match
 * by chance.
 */
export const CLIENT_MATCH_MIN_BYTES = 1024;

/**
 * Where a game's paks repeat a file of id's or commercial data: a list of
 * "<game pak>: <entry> is <commercial pak>: <entry>". game is [{ path, bytes
 * }]; commercial is [{ path, entries, read(entry) }] with read resolving to an
 * entry's bytes (the paks found under CLIENT_COMMERCIAL_DIRS); own holds the
 * bytes of Icaro's own paks, whose files a game may repeat. Files are matched
 * by size, then SHA-256, whatever their names.
 */
export async function Client_CommercialMatches(game, commercial, own) {
  const bySize = new Map();
  for (const pak of commercial) {
    for (const entry of pak.entries) {
      if (entry.size < CLIENT_MATCH_MIN_BYTES) continue;
      const list = bySize.get(entry.size);
      if (list === undefined) bySize.set(entry.size, [{ pak, entry }]);
      else list.push({ pak, entry });
    }
  }
  const owned = new Set();
  for (const bytes of own) {
    for (const entry of Client_PakEntries(bytes)) {
      if (bySize.has(entry.size) === false) continue;
      owned.add(
        await Client_Sha256(
          bytes.subarray(entry.offset, entry.offset + entry.size),
        ),
      );
    }
  }
  const hashes = new Map();
  const matches = [];
  for (const { path, bytes } of game) {
    for (const entry of Client_PakEntries(bytes)) {
      const candidates = bySize.get(entry.size);
      if (candidates === undefined) continue;
      const hash = await Client_Sha256(
        bytes.subarray(entry.offset, entry.offset + entry.size),
      );
      if (owned.has(hash)) continue;
      for (const c of candidates) {
        const key = c.pak.path + "\0" + c.entry.offset;
        let theirs = hashes.get(key);
        if (theirs === undefined) {
          theirs = await Client_Sha256(await c.pak.read(c.entry));
          hashes.set(key, theirs);
        }
        if (theirs === hash) {
          matches.push(
            path + ": " + entry.name + " is " + c.pak.path + ": " +
              c.entry.name,
          );
          break;
        }
      }
    }
  }
  return matches;
}

/** Hex SHA-256 of bytes. */
export async function Client_Sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

// length bytes of file from offset
async function readAt(file, offset, length) {
  const out = new Uint8Array(length);
  await file.seek(offset, Deno.SeekMode.Start);
  let pos = 0;
  while (pos < length) {
    const n = await file.read(out.subarray(pos));
    if (n === null) throw new Error("short read");
    pos += n;
  }
  return out;
}

// The .pak files under dir, two folders deep (rerelease/<add-on>/). Symlinks
// are followed: id's data linked into the data folder is still id's data.
async function findPaks(dir, depth, out) {
  let entries;
  try {
    entries = await Array.fromAsync(Deno.readDir(dir));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return out;
    throw e;
  }
  for (const entry of entries) {
    const path = dir + "/" + entry.name;
    let info = entry;
    if (entry.isSymlink) {
      try {
        info = await Deno.stat(path);
      } catch {
        continue; // a broken link
      }
    }
    if (info.isDirectory && depth < 2) await findPaks(path, depth + 1, out);
    else if (info.isFile && /\.pak$/i.test(entry.name)) out.push(path);
  }
  return out;
}

// The paks of id's and commercial data in the data folder, for
// Client_CommercialMatches: only their directories are read, and an entry's
// bytes when a game's file has its size. Close each one's file after use.
async function commercialPaks(dataDir) {
  const paths = [];
  // the folders in any case (ID1/ on a case-sensitive disk)
  let names = [];
  try {
    names = (await Array.fromAsync(Deno.readDir(dataDir))).map((e) => e.name);
  } catch (e) {
    if ((e instanceof Deno.errors.NotFound) === false) throw e;
  }
  for (const name of names) {
    if (CLIENT_COMMERCIAL_DIRS.includes(name.toLowerCase())) {
      await findPaks(dataDir + name, 0, paths);
    }
  }
  // Only a file without a pak's magic is passed over. Any other failure (a
  // short read, a bad directory, a permissions error) stops the build: a pak
  // that isn't read can't be compared, so the check would pass it
  const paks = [];
  try {
    for (const path of paths) {
      const pak = await commercialPak(path);
      if (pak !== null) paks.push(pak);
    }
  } catch (e) {
    for (const pak of paks) pak.file.close();
    throw e;
  }
  return paks;
}

// One commercial pak opened for Client_CommercialMatches, or null for a file
// that isn't a pak at all (no "PACK" magic). Throws, naming path, on anything
// else that stops it being read.
async function commercialPak(path) {
  let file = null;
  try {
    file = await Deno.open(path);
    const size = (await file.stat()).size;
    if (size < PAK_HEADER_BYTES) {
      file.close();
      return null;
    }
    const header = await readAt(file, 0, PAK_HEADER_BYTES);
    if (Client_IsPak(header) === false) {
      file.close();
      return null;
    }
    const { dirofs, dirlen } = Client_PakDirectory(header, null, size);
    const { entries } = Client_PakDirectory(
      header,
      await readAt(file, dirofs, dirlen),
      size,
    );
    return {
      path,
      entries,
      read: (entry) => readAt(file, entry.offset, entry.size),
      file,
    };
  } catch (e) {
    if (file !== null) file.close();
    throw new Error(
      "can't read " + path + " to compare a game's paks with it: " +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

// The bytes of the file called name in dir, or null if there is none. Throws
// on anything but a plain file under the asset limit
async function readPlainFile(dir, name) {
  const path = dir + "/" + name;
  let info;
  try {
    info = await Deno.lstat(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
  if (info.isSymlink) throw new Error(path + " is a symlink");
  if (info.isFile === false) throw new Error(path + " is not a file");
  if (info.size > CLIENT_CLOUDFLARE_LIMIT.bytes) {
    throw new Error(
      path + " is over the " + Client_LimitText(CLIENT_CLOUDFLARE_LIMIT),
    );
  }
  return await Deno.readFile(path);
}

// What gameDir's icaro.json asks of the page: { settings, icon, shareImage,
// style }, the last three the files' bytes or null. Null without an icaro.json
async function readSettings(gameDir, game) {
  const bytes = await readPlainFile(gameDir, CLIENT_SETTINGS_FILE);
  if (bytes === null) return null;
  const path = gameDir + "/" + CLIENT_SETTINGS_FILE;
  let settings;
  try {
    settings = Client_GameSettings(new TextDecoder().decode(bytes), game);
  } catch (e) {
    throw new Error(path + ": " + e.message);
  }
  const image = async (name, check) => {
    if (name === undefined) return null;
    const file = await readPlainFile(gameDir, name);
    if (file === null) {
      throw new Error(path + " names " + name + ", which isn't there");
    }
    try {
      check(file);
    } catch (e) {
      throw new Error(gameDir + "/" + name + ": " + e.message);
    }
    return file;
  };
  const styled = (name) => (bytes) => Client_CheckStyleFile(name, bytes);
  const style = settings.style ?? {};
  return {
    settings,
    file: bytes,
    icon: await image(settings.icon, Client_CheckIcon),
    shareImage: await image(settings.shareImage, Client_PngSize),
    // the bytes of the files the style names, by the setting that names each
    style: settings.style === undefined ? null : {
      backdropWide: await image(style.backdropWide, styled(style.backdropWide)),
      backdropTall: await image(style.backdropTall, styled(style.backdropTall)),
      font: await image(style.font, styled(style.font)),
    },
  };
}

/**
 * A game directory's paks from <dataDir>/icaro/<game>/ (dataDir ending in
 * "/"), checked: the name (Client_GameDenyReason), the listing
 * (Client_GamePaks), no symlink on the way, each a pak under limit ({ bytes,
 * host }; Cloudflare's unless given; icaro.json and the images it names keep
 * Cloudflare's), and none repeating a file of id's or commercial data in the same data folder
 * (Client_CommercialMatches; own are Icaro's own paks). Its icaro.json, if it
 * has one, is checked with the files it names (game_settings.js). Resolves to
 * { paks, skipped, compared, page }: paks [{ path, from, bytes }] with path in
 * dist/, skipped the names left out, compared how many commercial paks were
 * read, page { settings, icon, shareImage } or null. Throws on a problem. Needs --allow-read for the data folder.
 */
export async function Client_ReadGame(
  dataDir,
  game,
  own,
  limit = CLIENT_CLOUDFLARE_LIMIT,
) {
  const reason = Client_GameDenyReason(game);
  if (reason !== null) {
    throw new Error(
      "won't deploy game " + JSON.stringify(game) + ": " + reason,
    );
  }
  const icaroDir = dataDir + "icaro";
  const gameDir = icaroDir + "/" + game;
  for (const dir of [icaroDir, gameDir]) {
    let info;
    try {
      info = await Deno.lstat(dir);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) {
        throw new Error(dir + "/ doesn't exist");
      }
      throw e;
    }
    if (info.isSymlink) {
      throw new Error(
        dir + " is a symlink: a game's paks must be in its own folder",
      );
    }
    if (info.isDirectory === false) throw new Error(dir + " is not a folder");
  }

  const { paks: names, skipped, error } = Client_GamePaks(
    await Array.fromAsync(Deno.readDir(gameDir)),
  );
  if (error !== null) throw new Error(gameDir + "/: " + error);

  const page = await readSettings(gameDir, game);
  const used = page === null ? [] : [
    CLIENT_SETTINGS_FILE,
    page.settings.icon,
    page.settings.shareImage,
    page.settings.style?.backdropWide,
    page.settings.style?.backdropTall,
    page.settings.style?.font,
  ];

  const paks = [];
  for (let i = 0; i < names.length; i++) {
    const from = gameDir + "/" + names[i];
    const info = await Deno.lstat(from);
    if (info.isFile === false) throw new Error(from + " is not a file");
    if (info.size > limit.bytes) {
      throw new Error(
        from + " is " + info.size + " bytes, over the " +
          Client_LimitText(limit) + ": split it into more paks",
      );
    }
    const bytes = await Deno.readFile(from);
    try {
      Client_PakEntries(bytes);
    } catch (e) {
      throw new Error(from + ": " + e.message);
    }
    paks.push({ path: Client_GamePakPath(game, i), from, bytes });
  }

  const commercial = await commercialPaks(dataDir);
  try {
    const matches = await Client_CommercialMatches(
      paks.map((p) => ({ path: p.from, bytes: p.bytes })),
      commercial,
      own,
    );
    if (matches.length > 0) {
      throw new Error(
        "refusing to deploy files of id's or commercial data:\n" +
          matches.map((m) => "  " + m).join("\n"),
      );
    }
  } finally {
    for (const pak of commercial) pak.file.close();
  }
  const firstMap = page?.settings.firstMap;
  if (firstMap !== undefined) {
    // the engine finds files whatever their case
    const bsp = ("maps/" + firstMap + ".bsp").toLowerCase();
    const found = [...paks.map((p) => p.bytes), ...own].some((bytes) =>
      Client_PakEntries(bytes).some((e) => e.name.toLowerCase() === bsp)
    );
    if (found === false) {
      throw new Error(
        gameDir + "/" + CLIENT_SETTINGS_FILE + ": firstMap " +
          JSON.stringify(firstMap) + " has no " + bsp +
          " in the game's paks or Icaro's",
      );
    }
  }
  // the engine reads the settings from the game's last pak, which wins over
  // the others
  const last = paks.at(-1);
  if (page !== null && last !== undefined) {
    try {
      last.bytes = Client_PakAdd(last.bytes, CLIENT_SETTINGS_FILE, page.file);
    } catch (e) {
      throw new Error(last.from + ": " + e.message);
    }
    if (last.bytes.byteLength > limit.bytes) {
      throw new Error(
        last.from + " with " + CLIENT_SETTINGS_FILE + " is over the " +
          Client_LimitText(limit) + ": split it into more paks",
      );
    }
  }
  return {
    paks,
    skipped: skipped.filter((name) => used.includes(name) === false),
    compared: commercial.length,
    page,
  };
}
