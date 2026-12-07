/**
 * Keybinding table operations (`bind`, `unbind`, `unbindall`, `bindlist`,
 * `Key_SetBinding`, `Key_WriteBindings`, and reverse command lookup). Operates
 * strictly on its injected binding table and callbacks with zero ambient
 * singleton imports.
 *
 * Origin: WinQuake/keys.c; QuakeSpasm Quake/keys.c
 *
 * @module
 */

import {
  KEY_COUNT,
  Key_KeynumToString,
  Key_StringToKeynum,
} from "../key_tables.ts";

/** Command argument reader used by the `bind` and `unbind` console commands. */
export interface KeyBindingCommandArgs {
  /** Number of tokens on the current command line (including command name). */
  argc(): number;
  /** Returns token at `index`, or `""` when out of bounds. */
  argv(index: number): string;
}

/** Construction options for `KeyBindings`. */
export interface KeyBindingsOptions {
  /** Backing 256-slot binding table (defaults to a fresh null-filled array). */
  bindings?: (string | null)[];
  /** Console output sink for command diagnostics (defaults to a no-op). */
  printf?: (fmt: string, ...args: unknown[]) => void;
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
  /** Backing 256-entry binding array (`null` or `""` when unbound). */
  readonly bindings: (string | null)[];
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #cmdArgs: KeyBindingCommandArgs;

  /** Creates a `KeyBindings` manager over a fresh or injected binding array. */
  constructor(options: KeyBindingsOptions = {}) {
    this.bindings = options.bindings ??
      new Array<string | null>(KEY_COUNT).fill(null);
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

  /** Returns the binding string for `keynum`, or `null` if unbound or out of range. */
  getBinding(keynum: number): string | null {
    if (keynum < 0 || keynum >= this.bindings.length) {
      return null;
    }

    return this.bindings[keynum];
  }

  /** Unbinds the key named `keyName`, returning `false` when the name is unknown. */
  unbind(keyName: string): boolean {
    const keynum = Key_StringToKeynum(keyName);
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
    const keynum = Key_StringToKeynum(keyName);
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
        this.#printf('   %s "%s"\n', Key_KeynumToString(i), binding);
        count++;
      }
    }
    this.#printf("%i bindings\n", count);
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

  /** Serializes all active bindings as `bind "<key>" "<value>"\n` lines (`WinQuake/keys.c` `Key_WriteBindings`). */
  writeBindings(): string {
    let result = "";
    for (let i = 0; i < this.bindings.length; i++) {
      const binding = this.bindings[i];
      if (binding !== null && binding !== undefined && binding.length > 0) {
        result += 'bind "' + Key_KeynumToString(i) + '" "' + binding + '"\n';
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
