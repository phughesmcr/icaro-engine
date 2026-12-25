// perf.ts's remote-device mode (PERF_DEVICE=android): Chrome on a real phone,
// attached over USB with USB debugging on. `adb reverse` gives the phone this
// machine's dev server on the same 127.0.0.1 port (a secure context, so
// WebGPU works, and the local-LibreQuake check still matches), `adb forward`
// gives this machine Chrome's DevTools socket, and Playwright connects to it
// over CDP. See README.md.
//
// The phone's Chrome is the user's own: pages open in its default context (CDP
// on Android has no new contexts), only the pages a run opens are closed, the
// run's origin is cleared of storage, and disconnecting leaves Chrome open.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { type Browser, type BrowserContext, chromium } from "playwright";

/** $ADB, else the Android SDK's platform-tools, else adb on the PATH. */
function findAdb(): string {
  if (process.env.ADB !== undefined) return process.env.ADB;
  const sdks = [
    process.env.ANDROID_HOME,
    join(homedir(), "Library/Android/sdk"),
    join(homedir(), "Android/Sdk"),
  ];
  for (const sdk of sdks) {
    if (sdk === undefined) continue;
    const adb = join(sdk, "platform-tools", "adb");
    if (existsSync(adb)) return adb;
  }
  return "adb";
}

const ADB = findAdb();

/** adb's output (ANDROID_SERIAL picks the device when there are several). */
function adb(...args: string[]): string {
  return execFileSync(ADB, args, {
    encoding: "utf8",
    maxBuffer: 1 << 25,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export interface AndroidChrome {
  browser: Browser;
  /** its default context, the only one */
  context: BrowserContext;
  /** disconnects, and leaves Chrome open */
  close(): Promise<void>;
}

/** Connects to the phone's Chrome for the server at `origin`. */
export async function connectAndroid(origin: string): Promise<AndroidChrome> {
  const port = new URL(origin).port;
  requireUnlocked();
  adb(
    "shell",
    "am",
    "start",
    "-n",
    "com.android.chrome/com.google.android.apps.chrome.Main",
  );
  adb("reverse", `tcp:${port}`, `tcp:${port}`);
  // tcp:0 picks a free local port and prints it
  const cdp = adb("forward", "tcp:0", "localabstract:chrome_devtools_remote");
  const unforward = () => {
    for (
      const args of [
        ["forward", "--remove", `tcp:${cdp}`],
        ["reverse", "--remove", `tcp:${port}`],
      ]
    ) {
      try {
        adb(...args);
      } catch { /* the phone is gone */ }
    }
  };
  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, {
      timeout: 30_000,
    });
  } catch (e) {
    unforward();
    throw new Error(
      "can't reach Chrome on the phone: open Chrome, keep it in front and " +
        "check USB debugging is allowed\n" +
        (e instanceof Error ? e.message : String(e)),
      { cause: e },
    );
  }
  return {
    browser,
    context: browser.contexts()[0],
    close: async () => {
      await browser.close().catch(() => {});
      unforward();
    },
  };
}

/** A locked or sleeping phone draws no frames, so a pass would never end. */
export function requireUnlocked(): void {
  const window = adb("shell", "dumpsys", "window");
  const power = adb("shell", "dumpsys", "power");
  if (
    window.includes("isKeyguardShowing=true") ||
    !power.includes("mWakefulness=Awake")
  ) {
    throw new Error("unlock the phone and keep its screen on");
  }
}

export interface AndroidInfo {
  model: string;
  soc: string;
  android: string;
  screen: string;
  density: string;
}

/** The phone, for the report. */
export function androidInfo(): AndroidInfo {
  const prop = (name: string) => adb("shell", "getprop", name);
  return {
    model: prop("ro.product.model"),
    soc: `${prop("ro.soc.manufacturer")} ${prop("ro.soc.model")}`,
    android: prop("ro.build.version.release"),
    screen: adb("shell", "wm", "size").replace(/\n/g, "; "),
    density: adb("shell", "wm", "density").replace(/\n/g, "; "),
  };
}

export interface AndroidThermals {
  /** 0 none, 1 light, 2 moderate, 3 severe, ... */
  status: number;
  /** the HAL's current temperatures, °C, by sensor */
  celsius: Record<string, number>;
  batteryC: number;
  /** % */
  batteryLevel: number;
  charging: boolean;
}

/** The thermal state now. The dump's "cached" temperatures are old. */
export function androidThermals(): AndroidThermals {
  const dump = adb("shell", "dumpsys", "thermalservice");
  const status = Number(dump.match(/Thermal Status: (\d+)/)?.[1] ?? NaN);
  const current = dump.split("Current temperatures from HAL:")[1]
    ?.split("Current cooling devices")[0] ?? "";
  const celsius: Record<string, number> = {};
  for (
    const m of current.matchAll(/mValue=([\d.]+), mType=\d+, mName=(\w+)/g)
  ) {
    celsius[m[2]] = Number(m[1]);
  }
  const battery = adb("shell", "dumpsys", "battery");
  return {
    status,
    celsius,
    batteryC: Number(battery.match(/^\s*temperature: (\d+)/m)?.[1]) / 10,
    batteryLevel: Number(battery.match(/^\s*level: (\d+)/m)?.[1]),
    charging: /(AC|USB|Wireless) powered: true/.test(battery),
  };
}
