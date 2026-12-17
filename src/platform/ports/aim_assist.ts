// Origin: Icaro
// The touch aim assist's levels, shared by the Touch Controls slider and
// platform/browser/touch/touch_aim_assist.ts.

// sv_aim for each level, about 0, 14, 22, 30 and 37 degrees each side;
// level 2 is id's default (0.93). sv_aim itself defaults to 1, autoaim off,
// as QuakeSpasm-Spiked (server_init.ts)
const AIM_ASSIST_CONES = [1, 0.97, 0.93, 0.87, 0.8];

/** The widest touch_aimassist level */
export const AIM_ASSIST_MAX = AIM_ASSIST_CONES.length - 1;

/** touch_aimassist's value as a level, rounded and clamped */
export function touchAimAssistLevel(v: number): number {
  const level = Math.round(v);
  if (level < 0) return 0;
  return level > AIM_ASSIST_MAX ? AIM_ASSIST_MAX : level;
}

/** sv_aim for a touch_aimassist level */
export function touchAimAssistCone(level: number): number {
  return AIM_ASSIST_CONES[touchAimAssistLevel(level)];
}

/** The level whose cone is nearest to an sv_aim value */
export function touchAimAssistLevelOfCone(aim: number): number {
  let best = 0;
  for (let i = 1; i <= AIM_ASSIST_MAX; i++) {
    const d = Math.abs(AIM_ASSIST_CONES[i] - aim);
    if (d < Math.abs(AIM_ASSIST_CONES[best] - aim)) best = i;
  }
  return best;
}
