import { clamp } from "./spring";
import type { ParticleRequest } from "./types";

export type IdleMotionId =
  | "star_juggle"
  | "ear_twitch_curious"
  | "drowsy_nod"
  | "tail_swish_stretch"
  | "star_gaze_hum"
  | "peek_user";

export const IDLE_MOTION_LABELS: Record<IdleMotionId, string> = {
  star_juggle: "スター遊び ✦",
  ear_twitch_curious: "おみみぴくぴく・首かしげ",
  drowsy_nod: "うとうと居眠り → ハッ！",
  tail_swish_stretch: "ごきげん伸び＆尻尾ふり",
  star_gaze_hum: "鼻歌ルンルン揺れ ♪",
  peek_user: "じーっと覗き込み",
};

export const ALL_IDLE_MOTIONS: readonly IdleMotionId[] = [
  "star_juggle",
  "ear_twitch_curious",
  "drowsy_nod",
  "tail_swish_stretch",
  "star_gaze_hum",
  "peek_user",
];

export interface IdleMotionEffect {
  activeMotion: IdleMotionId | null;
  angleX: number;
  angleY: number;
  angleZ: number;
  eyeOpenScale: number; // multiplies base eye open (1 = untouched, 0 = closed)
  eyeSmileAdd: number;
  eyeBallOverrideX: number | null;
  eyeBallOverrideY: number | null;
  mouthOpenAdd: number;
  mouthFormAdd: number;
  earLAdd: number;
  earRAdd: number;
  tailWagAdd: number;
  bodyAngleXAdd: number;
  bodyLiftY: number; // negative lifts upward
  bodyScaleAdd: number; // subtle lean-in / stretch
  starOffsetX: number; // extra rig-space offset for floating star
  starOffsetY: number;
  starSpinAdd: number;
  starScaleAdd: number;
  particles: ParticleRequest[];
}

export function neutralIdleEffect(): IdleMotionEffect {
  return {
    activeMotion: null,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    eyeOpenScale: 1,
    eyeSmileAdd: 0,
    eyeBallOverrideX: null,
    eyeBallOverrideY: null,
    mouthOpenAdd: 0,
    mouthFormAdd: 0,
    earLAdd: 0,
    earRAdd: 0,
    tailWagAdd: 0,
    bodyAngleXAdd: 0,
    bodyLiftY: 0,
    bodyScaleAdd: 0,
    starOffsetX: 0,
    starOffsetY: 0,
    starSpinAdd: 0,
    starScaleAdd: 0,
    particles: [],
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Smooth bell envelope 0 -> 1 -> 0 across normalized time p ∈ [0, 1]. */
function envelope(p: number, fadeIn = 0.16, fadeOut = 0.2): number {
  const up = smoothstep(0, fadeIn, p);
  const down = 1 - smoothstep(1 - fadeOut, 1, p);
  return up * down;
}

const MOTION_DURATIONS: Record<IdleMotionId, number> = {
  star_juggle: 3.4,
  ear_twitch_curious: 2.6,
  drowsy_nod: 4.4,
  tail_swish_stretch: 3.2,
  star_gaze_hum: 3.8,
  peek_user: 2.9,
};

/**
 * Orchestrates 6 signature ambient idle behaviors for Virtual Gemini.
 * Plays automatically during quiet idle moments and cancels cleanly the instant
 * the user pets/interacts or an Antigravity state update arrives.
 */
export class IdleMotionDirector {
  private active: IdleMotionId | null = null;
  private elapsed = 0;
  private duration = 0;
  private cooldown = 4.2;
  private sideSign: -1 | 1 = 1;
  private lastMotion: IdleMotionId | null = null;
  private firedBeats = new Set<string>();

  public getActiveMotion(): IdleMotionId | null {
    return this.active;
  }

  public cancel(): void {
    this.active = null;
    this.elapsed = 0;
    this.duration = 0;
    this.firedBeats.clear();
    // Wait a few seconds after user finishes petting/interacting before next ambient motion
    this.cooldown = Math.max(this.cooldown, 4.5);
  }

  public trigger(motion: IdleMotionId): void {
    this.active = motion;
    this.lastMotion = motion;
    this.elapsed = 0;
    this.duration = MOTION_DURATIONS[motion];
    this.sideSign = Math.random() < 0.5 ? -1 : 1;
    this.firedBeats.clear();
  }

  public step(dtSec: number, canPlayIdle: boolean): IdleMotionEffect {
    if (!canPlayIdle) {
      if (this.active !== null) {
        this.cancel();
      }
      return neutralIdleEffect();
    }

    if (this.active === null) {
      this.cooldown -= dtSec;
      if (this.cooldown <= 0) {
        this.trigger(this.pickNextMotion());
      } else {
        return neutralIdleEffect();
      }
    }

    this.elapsed += dtSec;
    const motion = this.active!;
    const p = clamp(this.elapsed / Math.max(this.duration, 0.01), 0, 1);
    const fx = this.evaluate(motion, p);

    if (this.elapsed >= this.duration) {
      this.active = null;
      this.elapsed = 0;
      this.firedBeats.clear();
      this.cooldown = 5.5 + Math.random() * 5.5;
    }

    return fx;
  }

  private pickNextMotion(): IdleMotionId {
    const pool = ALL_IDLE_MOTIONS.filter((m) => m !== this.lastMotion);
    return pool[Math.floor(Math.random() * pool.length)] ?? "star_juggle";
  }

  private once(beatKey: string, condition: boolean, fn: () => void): void {
    if (condition && !this.firedBeats.has(beatKey)) {
      this.firedBeats.add(beatKey);
      fn();
    }
  }

  private evaluate(motion: IdleMotionId, p: number): IdleMotionEffect {
    const fx = neutralIdleEffect();
    fx.activeMotion = motion;
    const env = envelope(p, 0.14, 0.18);

    switch (motion) {
      case "star_juggle": {
        // Looks playfully at her floating Gemini star while tossing it in a sparkling loop!
        const arc = Math.sin(p * Math.PI * 2);
        const lift = Math.sin(p * Math.PI);
        fx.angleX = -15 * env;
        fx.angleY = (5 + lift * 6) * env;
        fx.angleZ = (-9 + arc * 4) * env;
        fx.eyeBallOverrideX = -0.85;
        fx.eyeBallOverrideY = 0.25 + lift * 0.35;
        fx.earLAdd = (0.35 + lift * 0.2) * env;
        fx.earRAdd = (0.28 + lift * 0.18) * env;
        fx.tailWagAdd = Math.sin(p * Math.PI * 6) * 0.55 * env;
        fx.bodyLiftY = -Math.max(0, Math.sin(p * Math.PI * 2)) * 4.5 * env;
        fx.mouthFormAdd = 0.45 * env;
        // Star arcs gracefully upward in a figure-8 toss & spins!
        fx.starOffsetX = Math.sin(p * Math.PI * 2) * 28 * env;
        fx.starOffsetY = -Math.pow(lift, 0.85) * 62 * env;
        fx.starSpinAdd = p * Math.PI * 4 * env;
        fx.starScaleAdd = 0.14 * lift * env;

        this.once("toss1", p >= 0.25, () => {
          fx.particles.push({ kind: "sparkle", x: -76, y: -44 });
        });
        this.once("toss2", p >= 0.55, () => {
          fx.particles.push({ kind: "star", x: -64, y: -56 });
        });
        break;
      }

      case "ear_twitch_curious": {
        // Cute sudden double ear-twitch followed by a curious head tilt!
        const s = this.sideSign;
        const twitch1 = Math.exp(-Math.pow((p - 0.18) / 0.045, 2));
        const twitch2 = Math.exp(-Math.pow((p - 0.31) / 0.045, 2));
        const twitch = twitch1 * 0.95 + twitch2 * 0.72;
        const tiltEnv = envelope(clamp((p - 0.22) / 0.78, 0, 1), 0.22, 0.28);

        if (s < 0) {
          fx.earLAdd = twitch;
          fx.earRAdd = -0.12 * tiltEnv;
        } else {
          fx.earRAdd = twitch;
          fx.earLAdd = -0.12 * tiltEnv;
        }
        fx.angleZ = s * 13.5 * tiltEnv;
        fx.angleX = s * 9 * tiltEnv;
        fx.angleY = 3.5 * tiltEnv;
        fx.bodyAngleXAdd = s * 2.5 * tiltEnv;
        fx.tailWagAdd = s * 0.35 * tiltEnv;

        this.once("twitch_note", p >= 0.22, () => {
          fx.particles.push({ kind: "sparkle", x: s * 48, y: -116 });
        });
        break;
      }

      case "drowsy_nod": {
        // Two cozy sleepy head-bobs with closed eyelids -> cute startled wake-up!
        if (p < 0.76) {
          const sp = p / 0.76; // 0..1 sleepy phase
          const sleepEnv = envelope(sp, 0.18, 0.08);
          const nod1 = Math.sin(clamp((sp - 0.08) / 0.42, 0, 1) * Math.PI);
          const nod2 = Math.sin(clamp((sp - 0.48) / 0.46, 0, 1) * Math.PI);
          const droop = Math.max(nod1 * 0.75, nod2 * 1.0);

          fx.eyeOpenScale = 1 - sleepEnv * 0.92;
          fx.angleY = -(6 + droop * 14) * sleepEnv;
          fx.angleZ = Math.sin(sp * Math.PI * 2) * 6.5 * sleepEnv;
          fx.earLAdd = -0.42 * sleepEnv;
          fx.earRAdd = -0.42 * sleepEnv;
          fx.bodyLiftY = droop * 3.5 * sleepEnv;
          fx.tailWagAdd = -0.15 * sleepEnv;

          this.once("sleep_bubble", p >= 0.35, () => {
            fx.particles.push({ kind: "note", x: 34, y: -102 });
          });
        } else {
          // Cute "ハッ！" startled snap awake!
          const wp = (p - 0.76) / 0.24; // 0..1 wake phase
          const pop = Math.sin(wp * Math.PI) * Math.exp(-wp * 1.4);
          fx.eyeOpenScale = 1;
          fx.angleY = 10 * pop;
          fx.angleZ = -5 * Math.sin(wp * Math.PI * 2) * (1 - wp);
          fx.earLAdd = 0.75 * pop;
          fx.earRAdd = 0.75 * pop;
          fx.bodyLiftY = -7.5 * pop;
          fx.mouthOpenAdd = 0.45 * pop;
          fx.tailWagAdd = Math.sin(wp * Math.PI * 4) * 0.65;

          this.once("wake_spark", p >= 0.78, () => {
            fx.particles.push({ kind: "sparkle", x: 0, y: -124 });
          });
        }
        break;
      }

      case "tail_swish_stretch": {
        // Cozy upward stretch with blissful happy eyes & sweeping fluffy tail swish!
        const peak = Math.sin(p * Math.PI);
        const hold = smoothstep(0.12, 0.35, p) * (1 - smoothstep(0.68, 0.95, p));
        fx.bodyLiftY = -7.5 * hold;
        fx.bodyScaleAdd = 0.03 * hold;
        fx.angleY = 9 * hold;
        fx.angleZ = Math.sin(p * Math.PI * 2) * 5.5 * env;
        fx.eyeOpenScale = 1 - hold * 0.85;
        fx.eyeSmileAdd = hold * 0.95;
        fx.mouthFormAdd = 0.6 * hold;
        fx.earLAdd = -0.28 * hold;
        fx.earRAdd = -0.28 * hold;
        fx.tailWagAdd = Math.sin(p * Math.PI * 4) * 0.95 * env;
        fx.starOffsetY = -14 * peak;

        this.once("stretch_note", p >= 0.42, () => {
          fx.particles.push({ kind: "note", x: 38, y: -96 });
          fx.particles.push({ kind: "sparkle", x: -48, y: -88 });
        });
        break;
      }

      case "star_gaze_hum": {
        // Cheerful waltz sway & humming rhythm with star conducting in sync!
        const sway = Math.sin(p * Math.PI * 4);
        const bounce = Math.abs(Math.sin(p * Math.PI * 4));
        fx.angleZ = sway * 9.5 * env;
        fx.angleX = sway * 6.5 * env;
        fx.bodyAngleXAdd = sway * 4.5 * env;
        fx.bodyLiftY = -bounce * 4.0 * env;
        fx.earLAdd = sway * 0.25 * env;
        fx.earRAdd = -sway * 0.25 * env;
        fx.tailWagAdd = sway * 0.7 * env;
        fx.mouthFormAdd = 0.4 * env;
        fx.mouthOpenAdd = bounce > 0.65 ? 0.24 * env : 0;
        fx.starOffsetX = sway * 16 * env;
        fx.starOffsetY = -bounce * 18 * env;
        fx.starSpinAdd = sway * 0.45 * env;

        this.once("hum1", p >= 0.22, () => {
          fx.particles.push({ kind: "note", x: 42, y: -92 });
        });
        this.once("hum2", p >= 0.62, () => {
          fx.particles.push({ kind: "note", x: -38, y: -98 });
        });
        break;
      }

      case "peek_user": {
        // Curious lean-in toward the user with attentive double-blink!
        const hold = smoothstep(0.14, 0.34, p) * (1 - smoothstep(0.72, 0.96, p));
        const dblBlink =
          Math.exp(-Math.pow((p - 0.44) / 0.032, 2)) +
          Math.exp(-Math.pow((p - 0.57) / 0.032, 2));
        fx.bodyScaleAdd = 0.042 * hold;
        fx.bodyLiftY = -3.0 * hold;
        fx.angleY = 6.5 * hold;
        fx.angleZ = this.sideSign * 7.5 * hold;
        fx.eyeOpenScale = 1 - clamp(dblBlink, 0, 0.96);
        fx.earLAdd = 0.42 * hold;
        fx.earRAdd = 0.42 * hold;
        fx.tailWagAdd = Math.sin(p * Math.PI * 5) * 0.45 * hold;
        fx.mouthFormAdd = 0.35 * hold;

        this.once("peek_spark", p >= 0.36, () => {
          fx.particles.push({ kind: "sparkle", x: this.sideSign * 44, y: -86 });
        });
        break;
      }
    }

    return fx;
  }
}
