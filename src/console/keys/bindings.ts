/**
 * Keybinding table operations (`bind`, `unbind`, `unbindall`, `bindlist`,
 * `keySetBinding`, `keyWriteBindings`, and reverse command lookup). Operates
 * strictly on its injected binding table and callbacks with zero ambient
 * singleton imports.
 *
 * Origin: WinQuake/keys.c; QuakeSpasm Quake/keys.c
 *
 * @module
 */

import { keyLayerLookup, keyLayerSet } from "./layer.ts";
import {
  KEY_BINDMAPS,
  KEY_COUNT,
  keyKeynumToString,
  keyStringToKeynum,
} from "./tables.ts";

/** Command argument reader used by the `bind` and `unbind` console commands. */
export interface KeyBindingCommandArgs {
  /** Number of tokens on the current command line (including command name). */
  argc(): number;
  /** Returns token at `index`, or `""` when out of bounds. */
  argv(index: number): string;
}

/** Construction options for `KeyBindings`. */
interface KeyBindingsOptions {
  /** Backing `KEY_COUNT`-slot binding table (defaults to a fresh null-filled array). */
  bindings?: (string | null)[];
  /** Console output sink for command diagnostics (defaults to a no-op). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Client program bind maps (defaults to fresh empty ones). */
  layers?: (string | null)[][];
  /** The bind maps of `layers` looked up (defaults to `[0, 1]`). */
  layerMaps?: [number, number];
  /** Default command argument source for `bindCommand` / `unbindCommand`. */
  cmdArgs?: KeyBindingCommandArgs;
}

const emptyCmdArgs: KeyBindingCommandArgs = {
  argc: () => 0,
  argv: () => "",
};

/**
 * Isolated keybinding table manager implementing `WinQuake/keys.c` and
 * `QuakeSpasm Quake/keys.c` binding commands and serialization.
 */
export class KeyBindings {
  /** Backing `KEY_COUNT`-entry binding array (`null` or `""` when unbound). */
  readonly bindings: (string | null)[];
  /**
   * The client program's own binds, one table per bind map: never written to
   * the config, and cleared when the program unloads (`clearLayers`). A key
   * with a layer bind runs it in place of the player's. Deviation from
   * Quakespasm-Spiked, whose program rewrites the player's own maps.
   */
  readonly layers: (string | null)[][];
  /**
   * The bind maps looked up, in order, before the player's binds
   * @see Quakespasm-Spiked Quake/keys.c key_bindmap
   */
  readonly layerMaps: [number, number];
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #cmdArgs: KeyBindingCommandArgs;

  /** Creates a `KeyBindings` manager over a fresh or injected binding array. */
  constructor(options: KeyBindingsOptions = {}) {
    this.bindings = options.bindings ??
      new Array<string | null>(KEY_COUNT).fill(null);
    this.layers = options.layers ?? Array.from(
      { length: KEY_BINDMAPS },
      () => new Array<string | null>(this.bindings.length).fill(null),
    );
    this.layerMaps = options.layerMaps ?? [0, 1];
    this.#printf = options.printf ?? (() => {});
    this.#cmdArgs = options.cmdArgs ?? emptyCmdArgs;
  }

  /** Assigns `binding` to `keynum`, ignoring `-1` and out-of-range slots (`WinQuake/keys.c` `Key_SetBinding`). */
  setBinding(keynum: number, binding: string): void {
    if (keynum < 0 || keynum >= this.bindings.length) {
      return;
    }

    this.bindings[keynum] = binding;
  }

  /**
   * Returns what `keynum` runs: the client program's layer bind if it has one
   * (`keyLayerLookup`), else the player's, or `null` if unbound or out of range.
   */
  getBinding(keynum: number): string | null {
    if (keynum < 0 || keynum >= this.bindings.length) {
      return null;
    }
    return keyLayerLookup(keynum, this.bindings, this.layers, this.layerMaps);
  }

  /** Returns the player's own binding for `keynum`, whatever a layer says. */
  getPlayerBinding(keynum: number): string | null {
    if (keynum < 0 || keynum >= this.bindings.length) {
      return null;
    }
    return this.bindings[keynum];
  }

  /** Sets the client program's bind (`keyLayerSet`); false if refused. */
  setLayerBinding(keynum: number, binding: string, map: number): boolean {
    return keyLayerSet(keynum, binding, map, this.bindings, this.layers);
  }

  /** Drops every layer bind and the maps looked up, as when a program unloads. */
  clearLayers(): void {
    for (const layer of this.layers) layer.fill(null);
    this.layerMaps[0] = 0;
    this.layerMaps[1] = 1;
  }

  /** Unbinds the key named `keyName`, returning `false` when the name is unknown. */
  unbind(keyName: string): boolean {
    const keynum = keyStringToKeynum(keyName);
    if (keynum === -1) {
      this.#printf('"' + keyName + "\" isn't a valid key\n");
      return false;
    }

    this.setBinding(keynum, "");
    return true;
  }

  /** Clears every non-empty binding slot to `""` (`WinQuake/keys.c` `Key_Unbindall_f`). */
  unbindAll(): void {
    for (let i = 0; i < this.bindings.length; i++) {
      const existing = this.bindings[i];
      if (existing !== null && existing.length > 0) {
        this.setBinding(i, "");
      }
    }
  }

  /**
   * Binds `keyName` to `command`, or prints the current binding when `command`
   * is omitted. Returns `false` when `keyName` is unknown.
   */
  bind(keyName: string, command?: string): boolean {
    const keynum = keyStringToKeynum(keyName);
    if (keynum === -1) {
      this.#printf('"' + keyName + "\" isn't a valid key\n");
      return false;
    }

    if (command === undefined) {
      const existing = this.bindings[keynum];
      if (existing !== null && existing.length > 0) {
        this.#printf('"' + keyName + '" = "' + existing + '"\n');
      } else {
        this.#printf('"' + keyName + '" is not bound\n');
      }
      return true;
    }

    this.setBinding(keynum, command);
    return true;
  }

  /** Console command handler for `unbind <key>` (`WinQuake/keys.c` `Key_Unbind_f`). */
  unbindCommand(args?: KeyBindingCommandArgs): void {
    const cmdArgs = args ?? this.#cmdArgs;
    if (cmdArgs.argc() !== 2) {
      this.#printf("unbind <key> : remove commands from a key\n");
      return;
    }

    this.unbind(cmdArgs.argv(1));
  }

  /** Console command handler for `unbindall` (`WinQuake/keys.c` `Key_Unbindall_f`). */
  unbindAllCommand(): void {
    this.unbindAll();
  }

  /** Console command handler for `bindlist` (`QuakeSpasm Quake/keys.c` `Key_Bindlist_f`). */
  bindListCommand(): void {
    let count = 0;
    for (let i = 0; i < this.bindings.length; i++) {
      const binding = this.bindings[i];
      if (binding !== null && binding !== undefined && binding.length > 0) {
        this.#printf('   %s "%s"\n', keyKeynumToString(i), binding);
        count++;
      }
    }
    this.#printf("%i bindings\n", count);

    // the client program's, apart from the player's
    let program = 0;
    for (let map = 0; map < this.layers.length; map++) {
      for (let i = 0; i < this.layers[map].length; i++) {
        const binding = this.layers[map][i];
        if (binding !== null && binding.length > 0) {
          this.#printf(
            '   %s "%s" (program, map %i)\n',
            keyKeynumToString(i),
            binding,
            map,
          );
          program++;
        }
      }
    }
    if (program > 0) this.#printf("%i program bindings\n", program);
  }

  /** Console command handler for `bind <key> [command]` (`WinQuake/keys.c` `Key_Bind_f`). */
  bindCommand(args?: KeyBindingCommandArgs): void {
    const cmdArgs = args ?? this.#cmdArgs;
    const argc = cmdArgs.argc();

    if (argc !== 2 && argc !== 3) {
      this.#printf("bind <key> [command] : attach a command to a key\n");
      return;
    }

    const keyName = cmdArgs.argv(1);
    if (argc === 2) {
      this.bind(keyName);
      return;
    }

    let command = "";
    for (let i = 2; i < argc; i++) {
      if (i > 2) {
        command += " ";
      }
      command += cmdArgs.argv(i);
    }

    this.bind(keyName, command);
  }

  /**
   * Serializes all active bindings as `bind "<key>" "<value>"\n` lines, after
   * an `unbindall` line when `unbindall` is true (QuakeSpasm's `cfg_unbindall`),
   * so a key the player unbound stays unbound over the startup configs' binds.
   * @see QuakeSpasm Quake/keys.c Key_WriteBindings
   */
  writeBindings(unbindall = false): string {
    let result = unbindall ? "unbindall\n" : "";
    for (let i = 0; i < this.bindings.length; i++) {
      const binding = this.bindings[i];
      if (binding !== null && binding !== undefined && binding.length > 0) {
        result += 'bind "' + keyKeynumToString(i) + '" "' + binding + '"\n';
      }
    }

    return result;
  }

  /** Returns all key numbers currently bound to `command`, in ascending keynum order. */
  findKeysForCommand(command: string): number[] {
    const keys: number[] = [];
    for (let i = 0; i < this.bindings.length; i++) {
      if (this.bindings[i] === command) {
        keys.push(i);
      }
    }
    return keys;
  }
}
