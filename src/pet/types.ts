export type AntigravityState =
  | "idle"
  | "thinking"
  | "waiting_approval"
  | "success"
  | "error";

export type HitZone =
  | "head"
  | "ear_l"
  | "ear_r"
  | "cheek_l"
  | "cheek_r"
  | "tail"
  | "body"
  | "star";

export interface StateSnapshot {
  state: AntigravityState;
  message: string | null;
  duration_ms: number | null;
  updated_at_ms: number;
}

export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CustomPetParams {
  /** Smoothed horizontal petting offset/velocity (-1..1) */
  ParamPetX: number;
  /** Smoothed vertical petting press/offset (-1..1) */
  ParamPetY: number;
  /** Continuous petting pressure / contact intensity (0..1) */
  ParamPetPressure: number;
  /** Affection / mood level (-1 upset/error .. 0 calm .. +1 blissful) */
  ParamMood: number;
  /** Left ear twitch/droop (-1..1) */
  ParamEarTwitchL: number;
  /** Right ear twitch/droop (-1..1) */
  ParamEarTwitchR: number;
  /** Tail wag displacement (-1..1) */
  ParamTailWag: number;
  /** Left cheek squish (0..1) */
  ParamCheekSquishL: number;
  /** Right cheek squish (0..1) */
  ParamCheekSquishR: number;
}

export interface StandardLive2DParams {
  ParamAngleX: number; // -30..30
  ParamAngleY: number; // -30..30
  ParamAngleZ: number; // -30..30
  ParamEyeLOpen: number; // 0..1
  ParamEyeROpen: number; // 0..1
  ParamEyeLSmile: number; // 0..1
  ParamEyeRSmile: number; // 0..1
  ParamEyeBallX: number; // -1..1
  ParamEyeBallY: number; // -1..1
  ParamMouthOpenY: number; // 0..1
  ParamMouthForm: number; // -1..1
  ParamBodyAngleX: number; // -10..10
  ParamBodyAngleY: number; // -10..10
  ParamBodyAngleZ: number; // -10..10
  ParamBreath: number; // 0..1
  ParamCheek: number; // 0..1
  ParamHairFront: number; // -1..1
  ParamHairSide: number; // -1..1
  ParamHairBack: number; // -1..1
}

export interface ParticleRequest {
  kind: "heart" | "sparkle" | "star" | "note" | "alert" | "sweat";
  x: number;
  y: number;
}

export interface IdleMotionFrameHint {
  activeMotion: string | null;
  bodyLiftY: number;
  bodyScaleAdd: number;
  starOffsetX: number;
  starOffsetY: number;
  starSpinAdd: number;
  starScaleAdd: number;
}

export interface AvatarParamFrame {
  time: number;
  state: AntigravityState;
  pettingActive: boolean;
  petDurationSec: number;
  activeZone: HitZone | null;
  custom: CustomPetParams;
  standard: StandardLive2DParams;
  particles: ParticleRequest[];
  idleMotion: IdleMotionFrameHint;
}

export type ChatBackend = "agy_cli" | "gemini_api";

export interface AppConfig {
  window_x: number | null;
  window_y: number | null;
  api_port: number;
  chat_backend: ChatBackend;
  agy_model: string | null;
  gemini_api_key: string | null;
  gemini_model: string;
  live2d_model_path: string | null;
  show_debug_overlay: boolean;
}

export interface RuntimeInfo {
  api_port: number;
  has_agy_cli: boolean;
  has_env_api_key: boolean;
  effective_api_key: string | null;
  config: AppConfig;
}
