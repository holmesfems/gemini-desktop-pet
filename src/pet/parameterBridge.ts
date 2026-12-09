import { clamp } from "./spring";
import type { AvatarParamFrame, CustomPetParams, StandardLive2DParams } from "./types";

export const CUSTOM_PARAM_IDS: readonly (keyof CustomPetParams)[] = [
  "ParamPetX",
  "ParamPetY",
  "ParamPetPressure",
  "ParamMood",
  "ParamEarTwitchL",
  "ParamEarTwitchR",
  "ParamTailWag",
  "ParamCheekSquishL",
  "ParamCheekSquishR",
];

/**
 * Minimal Cubism 4 CoreModel interface compatible with `pixi-live2d-display` and Cubism SDK.
 */
export interface Live2DCoreModelLike {
  getParameterIndex?(id: string): number;
  setParameterValueById(id: string, value: number, weight?: number): void;
  addParameterValueById?(id: string, value: number, weight?: number): void;
}

/**
 * Maps Virtual Gemini's custom tactile petting parameters onto standard Cubism 4 Live2D parameters
 * so any off-the-shelf / WIP Live2D model responds smoothly to head-patting, cheek squishing,
 * and mood changes even before custom parameters are rigged.
 */
export function applyFallbackStandardMapping(
  base: StandardLive2DParams,
  custom: CustomPetParams,
  blendWeight = 1.0,
): StandardLive2DParams {
  const w = clamp(blendWeight, 0, 1);
  const p = custom.ParamPetPressure;
  const moodPos = Math.max(0, custom.ParamMood);
  const moodNeg = Math.max(0, -custom.ParamMood);
  const cheekSquish = custom.ParamCheekSquishR - custom.ParamCheekSquishL;
  const cheekTotal = Math.max(custom.ParamCheekSquishL, custom.ParamCheekSquishR);

  // Head tilts gently into the petting hand & nods downward slightly under pressure
  const petAngleX = custom.ParamPetX * (16 + p * 10) + cheekSquish * 14;
  const petAngleY = -p * 11 + custom.ParamPetY * 8;
  const petAngleZ = custom.ParamPetX * (12 + p * 12) + cheekSquish * 10;

  // Eyes close softly into happy crescents as pressure + mood increase
  const happyClose = clamp(p * 0.72 + moodPos * 0.25 + cheekTotal * 0.45, 0, 0.92);
  const eyeSmile = clamp(p * 0.85 + moodPos * 0.75 + cheekTotal * 0.5 - moodNeg * 0.8, 0, 1);

  return {
    ...base,
    ParamAngleX: clamp(base.ParamAngleX + petAngleX * w, -30, 30),
    ParamAngleY: clamp(base.ParamAngleY + petAngleY * w, -30, 30),
    ParamAngleZ: clamp(base.ParamAngleZ + petAngleZ * w, -30, 30),
    ParamEyeLOpen: clamp(base.ParamEyeLOpen * (1 - happyClose * w), 0, 1),
    ParamEyeROpen: clamp(base.ParamEyeROpen * (1 - happyClose * w), 0, 1),
    ParamEyeLSmile: clamp(Math.max(base.ParamEyeLSmile, eyeSmile * w), 0, 1),
    ParamEyeRSmile: clamp(Math.max(base.ParamEyeRSmile, eyeSmile * w), 0, 1),
    ParamBodyAngleX: clamp(base.ParamBodyAngleX + custom.ParamPetX * 6.5 * w, -10, 10),
    ParamBodyAngleY: clamp(base.ParamBodyAngleY - p * 3.5 * w, -10, 10),
    ParamBodyAngleZ: clamp(base.ParamBodyAngleZ + custom.ParamPetX * 5.0 * w, -10, 10),
    ParamCheek: clamp(Math.max(base.ParamCheek, (p * 0.65 + moodPos * 0.5 + cheekTotal * 0.9) * w), 0, 1),
    ParamMouthForm: clamp(base.ParamMouthForm + (moodPos * 0.5 + p * 0.35 - moodNeg * 0.6) * w, -1, 1),
    ParamHairFront: clamp(base.ParamHairFront + custom.ParamPetX * 0.75 * w, -1, 1),
    ParamHairSide: clamp(base.ParamHairSide + custom.ParamPetX * 0.9 * w, -1, 1),
    ParamHairBack: clamp(base.ParamHairBack + custom.ParamTailWag * 0.35 * w, -1, 1),
  };
}

/**
 * Inspects a Live2D CoreModel and writes custom parameters directly when defined,
 * falling back to standard Live2D parameters automatically when custom ones are absent.
 */
export function applyFrameToLive2DCore(
  coreModel: Live2DCoreModelLike,
  frame: AvatarParamFrame,
): { customSupported: string[]; usedFallback: boolean } {
  const customSupported: string[] = [];

  for (const key of CUSTOM_PARAM_IDS) {
    const idx = coreModel.getParameterIndex ? coreModel.getParameterIndex(key) : -1;
    if (idx >= 0) {
      customSupported.push(key);
      coreModel.setParameterValueById(key, frame.custom[key], 1.0);
    }
  }

  // If the custom model already implements ParamPetX + ParamPetPressure, apply a lighter
  // standard blend (0.25) for natural secondary motion; otherwise apply full fallback (1.0).
  const hasCoreCustomRig =
    customSupported.includes("ParamPetX") && customSupported.includes("ParamPetPressure");
  const fallbackWeight = hasCoreCustomRig ? 0.25 : 1.0;

  const standard = applyFallbackStandardMapping(frame.standard, frame.custom, fallbackWeight);
  for (const [id, val] of Object.entries(standard)) {
    coreModel.setParameterValueById(id, val, 1.0);
  }

  return {
    customSupported,
    usedFallback: !hasCoreCustomRig,
  };
}
