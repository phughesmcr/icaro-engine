// Origin: Icaro; WinQuake/keys.h; QuakeSpasm Quake/keys.h; Ironwail Quake/keys.h
// The key codes (K_*), key destinations (key_*) and CSQC input event types
// (CSIE_*) that console/, ui/, client/ and the browser drivers share.
// gamepadAltKey traces to Ironwail Quake/keys.c. ca_connected is here for the
// browser drivers, which may not import host/.

/** CSQC_InputEvent's types for a key (progs.h) */
export const CSIE_KEYDOWN = 0;
/** @see Quakespasm-Spiked Quake/progs.h CSIE_KEYUP */
export const CSIE_KEYUP = 1;

/**
 * CSQC_InputEvent's types for the mouse (progs.h): its movement, and the
 * cursor's position while the program holds it
 * @see Quakespasm-Spiked Quake/progs.h CSIE_MOUSEDELTA
 */
export const CSIE_MOUSEDELTA = 2;
/** @see Quakespasm-Spiked Quake/progs.h CSIE_MOUSEABS */
export const CSIE_MOUSEABS = 3;

// KEY CONSTANTS (WinQuake/keys.h + QuakeSpasm/Ironwail extensions)

/** Key code for Tab (`WinQuake/keys.h`). */
export const K_TAB = 9;
/** Key code for Enter / Return (`WinQuake/keys.h`). */
export const K_ENTER = 13;
/** Key code for Escape (`WinQuake/keys.h`). */
export const K_ESCAPE = 27;
/** Key code for Space (`WinQuake/keys.h`). */
export const K_SPACE = 32;

/** Key code for Backspace (`WinQuake/keys.h`). */
export const K_BACKSPACE = 127;
/** Key code for Up Arrow (`WinQuake/keys.h`). */
export const K_UPARROW = 128;
/** Key code for Down Arrow (`WinQuake/keys.h`). */
export const K_DOWNARROW = 129;
/** Key code for Left Arrow (`WinQuake/keys.h`). */
export const K_LEFTARROW = 130;
/** Key code for Right Arrow (`WinQuake/keys.h`). */
export const K_RIGHTARROW = 131;

/** Key code for Alt (`WinQuake/keys.h`). */
export const K_ALT = 132;
/** Key code for Ctrl (`WinQuake/keys.h`). */
export const K_CTRL = 133;
/** Key code for Shift (`WinQuake/keys.h`). */
export const K_SHIFT = 134;
/** Key code for F1 (`WinQuake/keys.h`). */
export const K_F1 = 135;
/** Key code for F2 (`WinQuake/keys.h`). */
export const K_F2 = 136;
/** Key code for F3 (`WinQuake/keys.h`). */
export const K_F3 = 137;
/** Key code for F4 (`WinQuake/keys.h`). */
export const K_F4 = 138;
/** Key code for F5 (`WinQuake/keys.h`). */
export const K_F5 = 139;
/** Key code for F6 (`WinQuake/keys.h`). */
export const K_F6 = 140;
/** Key code for F7 (`WinQuake/keys.h`). */
export const K_F7 = 141;
/** Key code for F8 (`WinQuake/keys.h`). */
export const K_F8 = 142;
/** Key code for F9 (`WinQuake/keys.h`). */
export const K_F9 = 143;
/** Key code for F10 (`WinQuake/keys.h`). */
export const K_F10 = 144;
/** Key code for F11 (`WinQuake/keys.h`). */
export const K_F11 = 145;
/** Key code for F12 (`WinQuake/keys.h`). */
export const K_F12 = 146;
/** Key code for Insert (`WinQuake/keys.h`). */
export const K_INS = 147;
/** Key code for Delete (`WinQuake/keys.h`). */
export const K_DEL = 148;
/** Key code for Page Down (`WinQuake/keys.h`). */
export const K_PGDN = 149;
/** Key code for Page Up (`WinQuake/keys.h`). */
export const K_PGUP = 150;
/** Key code for Home (`WinQuake/keys.h`). */
export const K_HOME = 151;
/** Key code for End (`WinQuake/keys.h`). */
export const K_END = 152;
/** Key code for Print Screen (`Ironwail Quake/keys.h`). */
export const K_PRINTSCREEN = 173;

// Ironwail keys.h names that no WinQuake config has. The values are Icaro's.
/** CAPSLOCK (`Ironwail Quake/keys.h` `K_CAPSLOCK`). */
export const K_CAPSLOCK = 153;
/** NUMLOCK (`Ironwail Quake/keys.h` `K_NUMLOCK`). */
export const K_NUMLOCK = 154;
/** SCROLLLOCK (`Ironwail Quake/keys.h` `K_SCROLLLOCK`). */
export const K_SCROLLLOCK = 155;
/** COMMAND (`Ironwail Quake/keys.h` `K_COMMAND`). */
export const K_COMMAND = 156;
/** MISC1 (`Ironwail Quake/keys.h` `K_MISC1`). */
export const K_MISC1 = 157;
/** PADDLE1 (`Ironwail Quake/keys.h` `K_PADDLE1`). */
export const K_PADDLE1 = 158;
/** PADDLE2 (`Ironwail Quake/keys.h` `K_PADDLE2`). */
export const K_PADDLE2 = 159;
/** PADDLE3 (`Ironwail Quake/keys.h` `K_PADDLE3`). */
export const K_PADDLE3 = 160;
/** PADDLE4 (`Ironwail Quake/keys.h` `K_PADDLE4`). */
export const K_PADDLE4 = 161;
/** TOUCHPAD (`Ironwail Quake/keys.h` `K_TOUCHPAD`). */
export const K_TOUCHPAD = 162;
/** DPAD_UP (`Ironwail Quake/keys.h` `K_DPAD_UP`). */
export const K_DPAD_UP = 163;
/** DPAD_DOWN (`Ironwail Quake/keys.h` `K_DPAD_DOWN`). */
export const K_DPAD_DOWN = 164;
/** DPAD_LEFT (`Ironwail Quake/keys.h` `K_DPAD_LEFT`). */
export const K_DPAD_LEFT = 165;
/** DPAD_RIGHT (`Ironwail Quake/keys.h` `K_DPAD_RIGHT`). */
export const K_DPAD_RIGHT = 166;
/** DPAD_UP with +altmodifier held (`Ironwail Quake/keys.h` `K_DPAD_UP_ALT`). */
export const K_DPAD_UP_ALT = 167;
/** DPAD_DOWN with +altmodifier held (`Ironwail Quake/keys.h` `K_DPAD_DOWN_ALT`). */
export const K_DPAD_DOWN_ALT = 168;
/** DPAD_LEFT with +altmodifier held (`Ironwail Quake/keys.h` `K_DPAD_LEFT_ALT`). */
export const K_DPAD_LEFT_ALT = 169;
/** DPAD_RIGHT with +altmodifier held (`Ironwail Quake/keys.h` `K_DPAD_RIGHT_ALT`). */
export const K_DPAD_RIGHT_ALT = 170;
// A pad button pressed while +altmodifier is held. The first ten follow
// K_LTHUMB..K_RTRIGGER in order (web_input.ts gpGameKey).
/** LTHUMB with +altmodifier held (`Ironwail Quake/keys.h` `K_LTHUMB_ALT`). */
export const K_LTHUMB_ALT = 174;
/** RTHUMB with +altmodifier held (`Ironwail Quake/keys.h` `K_RTHUMB_ALT`). */
export const K_RTHUMB_ALT = 175;
/** LSHOULDER with +altmodifier held (`Ironwail Quake/keys.h` `K_LSHOULDER_ALT`). */
export const K_LSHOULDER_ALT = 176;
/** RSHOULDER with +altmodifier held (`Ironwail Quake/keys.h` `K_RSHOULDER_ALT`). */
export const K_RSHOULDER_ALT = 177;
/** ABUTTON with +altmodifier held (`Ironwail Quake/keys.h` `K_ABUTTON_ALT`). */
export const K_ABUTTON_ALT = 178;
/** BBUTTON with +altmodifier held (`Ironwail Quake/keys.h` `K_BBUTTON_ALT`). */
export const K_BBUTTON_ALT = 179;
/** XBUTTON with +altmodifier held (`Ironwail Quake/keys.h` `K_XBUTTON_ALT`). */
export const K_XBUTTON_ALT = 180;
/** YBUTTON with +altmodifier held (`Ironwail Quake/keys.h` `K_YBUTTON_ALT`). */
export const K_YBUTTON_ALT = 181;
/** LTRIGGER with +altmodifier held (`Ironwail Quake/keys.h` `K_LTRIGGER_ALT`). */
export const K_LTRIGGER_ALT = 182;
/** RTRIGGER with +altmodifier held (`Ironwail Quake/keys.h` `K_RTRIGGER_ALT`). */
export const K_RTRIGGER_ALT = 183;
/** MISC1 with +altmodifier held (`Ironwail Quake/keys.h` `K_MISC1_ALT`). */
export const K_MISC1_ALT = 184;
/** PADDLE1 with +altmodifier held (`Ironwail Quake/keys.h` `K_PADDLE1_ALT`). */
export const K_PADDLE1_ALT = 185;
/** PADDLE2 with +altmodifier held (`Ironwail Quake/keys.h` `K_PADDLE2_ALT`). */
export const K_PADDLE2_ALT = 186;
/** PADDLE3 with +altmodifier held (`Ironwail Quake/keys.h` `K_PADDLE3_ALT`). */
export const K_PADDLE3_ALT = 187;
/** PADDLE4 with +altmodifier held (`Ironwail Quake/keys.h` `K_PADDLE4_ALT`). */
export const K_PADDLE4_ALT = 188;
/** TOUCHPAD with +altmodifier held (`Ironwail Quake/keys.h` `K_TOUCHPAD_ALT`). */
export const K_TOUCHPAD_ALT = 189;
/** Key code for Pause (`WinQuake/keys.h`). */
export const K_PAUSE = 255;

/** Key code for primary mouse button (`WinQuake/keys.h`). */
export const K_MOUSE1 = 200;
/** Key code for secondary mouse button (`WinQuake/keys.h`). */
export const K_MOUSE2 = 201;
/** Key code for middle mouse button (`WinQuake/keys.h`). */
export const K_MOUSE3 = 202;

/** Key code for joystick button 1 (`WinQuake/keys.h`). */
export const K_JOY1 = 203;
/** Key code for joystick button 2 (`WinQuake/keys.h`). */
export const K_JOY2 = 204;
/** Key code for joystick button 3 (`WinQuake/keys.h`). */
export const K_JOY3 = 205;
/** Key code for joystick button 4 (`WinQuake/keys.h`). */
export const K_JOY4 = 206;

/** Key code for auxiliary button 1 (`WinQuake/keys.h`). */
export const K_AUX1 = 207;
/** Key code for auxiliary button 2 (`WinQuake/keys.h`). */
export const K_AUX2 = 208;
/** Key code for auxiliary button 3 (`WinQuake/keys.h`). */
export const K_AUX3 = 209;
/** Key code for auxiliary button 4 (`WinQuake/keys.h`). */
export const K_AUX4 = 210;
/** Key code for auxiliary button 5 (`WinQuake/keys.h`). */
export const K_AUX5 = 211;
/** Key code for auxiliary button 6 (`WinQuake/keys.h`). */
export const K_AUX6 = 212;
/** Key code for auxiliary button 7 (`WinQuake/keys.h`). */
export const K_AUX7 = 213;
/** Key code for auxiliary button 8 (`WinQuake/keys.h`). */
export const K_AUX8 = 214;
/** Key code for auxiliary button 9 (`WinQuake/keys.h`). */
export const K_AUX9 = 215;
/** Key code for auxiliary button 10 (`WinQuake/keys.h`). */
export const K_AUX10 = 216;
/** Key code for auxiliary button 11 (`WinQuake/keys.h`). */
export const K_AUX11 = 217;
/** Key code for auxiliary button 12 (`WinQuake/keys.h`). */
export const K_AUX12 = 218;
/** Key code for auxiliary button 13 (`WinQuake/keys.h`). */
export const K_AUX13 = 219;
/** Key code for auxiliary button 14 (`WinQuake/keys.h`). */
export const K_AUX14 = 220;
/** Key code for auxiliary button 15 (`WinQuake/keys.h`). */
export const K_AUX15 = 221;
/** Key code for auxiliary button 16 (`WinQuake/keys.h`). */
export const K_AUX16 = 222;
/** Key code for auxiliary button 17 (`WinQuake/keys.h`). */
export const K_AUX17 = 223;
/** Key code for auxiliary button 18 (`WinQuake/keys.h`). */
export const K_AUX18 = 224;
/** Key code for auxiliary button 19 (`WinQuake/keys.h`). */
export const K_AUX19 = 225;
/** Key code for auxiliary button 20 (`WinQuake/keys.h`). */
export const K_AUX20 = 226;
/** Key code for auxiliary button 21 (`WinQuake/keys.h`). */
export const K_AUX21 = 227;
/** Key code for auxiliary button 22 (`WinQuake/keys.h`). */
export const K_AUX22 = 228;
/** Key code for auxiliary button 23 (`WinQuake/keys.h`). */
export const K_AUX23 = 229;
/** Key code for auxiliary button 24 (`WinQuake/keys.h`). */
export const K_AUX24 = 230;
/** Key code for auxiliary button 25 (`WinQuake/keys.h`). */
export const K_AUX25 = 231;
/** Key code for auxiliary button 26 (`WinQuake/keys.h`). */
export const K_AUX26 = 232;
/** Key code for auxiliary button 27 (`WinQuake/keys.h`). */
export const K_AUX27 = 233;
/** Key code for auxiliary button 28 (`WinQuake/keys.h`). */
export const K_AUX28 = 234;
/** Key code for auxiliary button 29 (`WinQuake/keys.h`). */
export const K_AUX29 = 235;
/** Key code for auxiliary button 30 (`WinQuake/keys.h`). */
export const K_AUX30 = 236;
/** Key code for auxiliary button 31 (`WinQuake/keys.h`). */
export const K_AUX31 = 237;
/** Key code for auxiliary button 32 (`WinQuake/keys.h`). */
export const K_AUX32 = 238;

/** Key code for mouse wheel scroll up (`QuakeSpasm Quake/keys.h`). */
export const K_MWHEELUP = 239;
/** Key code for mouse wheel scroll down (`QuakeSpasm Quake/keys.h`). */
export const K_MWHEELDOWN = 240;

/** Key code for mouse button 4 (`QuakeSpasm Quake/keys.h`). */
export const K_MOUSE4 = 241;
/** Key code for mouse button 5 (`QuakeSpasm Quake/keys.h`). */
export const K_MOUSE5 = 242;

/** Key code for gamepad left thumbstick click (`QuakeSpasm Quake/keys.h`). */
export const K_LTHUMB = 243;
/** Key code for gamepad right thumbstick click (`QuakeSpasm Quake/keys.h`). */
export const K_RTHUMB = 244;
/** Key code for gamepad left shoulder button (`QuakeSpasm Quake/keys.h`). */
export const K_LSHOULDER = 245;
/** Key code for gamepad right shoulder button (`QuakeSpasm Quake/keys.h`). */
export const K_RSHOULDER = 246;
/** Key code for gamepad A button (`QuakeSpasm Quake/keys.h`). */
export const K_ABUTTON = 247;
/** Key code for gamepad B button (`QuakeSpasm Quake/keys.h`). */
export const K_BBUTTON = 248;
/** Key code for gamepad X button (`QuakeSpasm Quake/keys.h`). */
export const K_XBUTTON = 249;
/** Key code for gamepad Y button (`QuakeSpasm Quake/keys.h`). */
export const K_YBUTTON = 250;
/** Key code for gamepad left trigger (`QuakeSpasm Quake/keys.h`). */
export const K_LTRIGGER = 251;
/** Key code for gamepad right trigger (`QuakeSpasm Quake/keys.h`). */
export const K_RTRIGGER = 252;

/**
 * The key a pad button sends with +altmodifier held, or 0 for a key that has
 * none (keyboard and mouse keys, and the _ALT keys themselves).
 * @see Ironwail Quake/keys.c Key_EventWithKeycode
 */
export function gamepadAltKey(key: number): number {
  if (key >= K_LTHUMB && key <= K_RTRIGGER) {
    return key - K_LTHUMB + K_LTHUMB_ALT;
  }
  if (key >= K_DPAD_UP && key <= K_DPAD_RIGHT) {
    return key - K_DPAD_UP + K_DPAD_UP_ALT;
  }
  if (key >= K_MISC1 && key <= K_TOUCHPAD) {
    return key - K_MISC1 + K_MISC1_ALT;
  }
  return 0;
}

// KEY DESTINATION MODES
/** Key destination: in-game play (`WinQuake/keys.h` `key_game`). */
export const key_game = 0 as const;
/** Key destination: interactive developer console (`WinQuake/keys.h` `key_console`). */
export const key_console = 1 as const;
/** Key destination: chat message prompt (`WinQuake/keys.h` `key_message`). */
export const key_message = 2 as const;
/** Key destination: interactive game menu (`WinQuake/keys.h` `key_menu`). */
export const key_menu = 3 as const;

/**
 * Valid keyboard input destination modes.
 * @see WinQuake/keys.h keydest_t
 */
export type KeyDest =
  | typeof key_game
  | typeof key_console
  | typeof key_message
  | typeof key_menu;

/** `cls.state` with a valid netcon, talking to a server (host/client_port.ts) */
export const ca_connected = 2;
