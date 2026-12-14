// Origin: Icaro
// What the client asks of the screen (ui/gl_screen.ts). client/ may not import
// ui/, so src/wire/client_calls.ts fills this record.

import type {
  conClearLastCenterString,
  conLogCenterPrint,
  scrBeginLoadingPlaque,
  scrCenterPrint,
  scrDrawCrosshair,
  scrEndLoadingPlaque,
  scrUpdateZoom,
} from "../ui/gl_screen.ts";

export interface ClientScreen {
  conClearLastCenterString: typeof conClearLastCenterString;
  conLogCenterPrint: typeof conLogCenterPrint;
  scrBeginLoadingPlaque: typeof scrBeginLoadingPlaque;
  scrCenterPrint: typeof scrCenterPrint;
  scrDrawCrosshair: typeof scrDrawCrosshair;
  scrEndLoadingPlaque: typeof scrEndLoadingPlaque;
  scrUpdateZoom: typeof scrUpdateZoom;
}

function unwired(name: string): never {
  throw new Error(`${name}: the client's screen calls are not wired`);
}

export const clientScreen: ClientScreen = {
  conClearLastCenterString: () => unwired("conClearLastCenterString"),
  conLogCenterPrint: () => unwired("conLogCenterPrint"),
  scrBeginLoadingPlaque: () => unwired("scrBeginLoadingPlaque"),
  scrCenterPrint: () => unwired("scrCenterPrint"),
  scrDrawCrosshair: () => unwired("scrDrawCrosshair"),
  scrEndLoadingPlaque: () => unwired("scrEndLoadingPlaque"),
  scrUpdateZoom: () => unwired("scrUpdateZoom"),
};

/** Fills clientScreen; the wiring calls it (src/wire/client_calls.ts). */
export function clientScreenInstall(calls: ClientScreen): void {
  Object.assign(clientScreen, calls);
}
