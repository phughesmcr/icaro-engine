// Origin: WinQuake/host_cmd.c
// Both realms. startdemos, demos and stopdemo.

import { conPrintf } from "../../console/print.ts";
import { cbufAddText, cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { comFirstMap } from "../../fs/game_settings.ts";
import { localServer } from "../local_server.ts";
import { clientHostState, MAX_DEMOS } from "../client_port.ts";
import { hostDedicated } from "./local_view.ts";

/** @see WinQuake/host_cmd.c Host_Startdemos_f */
export function hostStartdemosF() {
  if (hostDedicated()) {
    if (!localServer().active) {
      // Deviation: C runs "map start"; a game's icaro.json may name another
      cbufAddText("map " + comFirstMap() + "\n");
    }
    return;
  }

  let c = cmdArgc() - 1;
  if (c > MAX_DEMOS) {
    conPrintf("Max %i demos in demoloop\n", MAX_DEMOS);
    c = MAX_DEMOS;
  }

  conPrintf("%i demo(s) in loop\n", c);

  const clhost = clientHostState.host;
  const cls = clhost!.cls;

  for (let i = 1; i < c + 1; i++) {
    cls.demos[i - 1] = cmdArgv(i);
  }

  if (!localServer().active && cls.demonum !== -1 && !cls.demoplayback) {
    cls.demonum = 0;
    clhost!.clNextDemo();
  } else {
    cls.demonum = -1;
  }
}

/** @see WinQuake/host_cmd.c Host_Demos_f */
export function hostDemosF() {
  if (hostDedicated()) {
    return;
  }
  const clhost = clientHostState.host;
  if (clhost!.cls.demonum === -1) {
    clhost!.cls.demonum = 1;
  }
  clhost!.clDisconnect();
  clhost!.clNextDemo();
}

/** @see WinQuake/host_cmd.c Host_Stopdemo_f */
export function hostStopdemoF() {
  if (hostDedicated()) {
    return;
  }
  const clhost = clientHostState.host;
  if (!clhost!.cls.demoplayback) {
    return;
  }
  clhost!.clStopPlayback();
  clhost!.clDisconnect();
}
