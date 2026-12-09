import { IdleMotionDirector, type IdleMotionId } from "./idleBehaviors";
import { applyFallbackStandardMapping } from "./parameterBridge";
import { clamp, expSmooth, Spring1D, Spring2D } from "./spring";
import type {
  AntigravityState,
  AvatarParamFrame,
  CustomPetParams,
  HitZone,
  ParticleRequest,
  StandardLive2DParams,
} from "./types";

export interface PettingReactionEvent {
  zone: HitZone;
  kind: "tap" | "pet_milestone" | "cheek_squish" | "tail_fluff";
  message: string;
}

const CHEEK_MESSAGES = [
  "むにゅっ…ほっぺやわらかい？",
  "ふにゃ〜、つつきすぎだよ〜",
  "えへへ、くすぐったい！",
];

const TAIL_MESSAGES = [
  "ひゃっ！？しっぽはびっくりするよ〜！",
  "もふもふ…しっぽ触るの好き？",
  "わわっ、しっぽ敏感なんだから〜",
];

const EAR_MESSAGES = [
  "ぴくっ…おみみ、気持ちいい〜",
  "そこそこ…もっと撫でて？",
];

const PET_MILESTONE_MESSAGES = [
  "ん〜っ…なでなで最高…✦",
  "えへへ、ごきげんになっちゃった♪",
  "作業の合間のなでなで、うれしいな〜",
];

/**
 * Core tactile petting & mascot animation state engine.
 * Converts raw pointer strokes, zone taps, global cursor tracking, and Antigravity states
 * into smoothed CustomPetParams + StandardLive2DParams every animation frame.
 */
export class PettingEngine {
  private time = 0;
  private state: AntigravityState = "idle";
  private pettingActive = false;
  private activeZone: HitZone | null = null;
  private petDurationSec = 0;
  private lastMilestoneAt = 0;
  private particleCooldown = 0;

  // Smoothed petting signals
  private rawPetTargetX = 0;
  private rawPetTargetY = 0;
  private petSpeed = 0;
  private lastStrokeDir = 0;
  private strokeReversals = 0;

  // Springs for organic tactile feel
  private readonly petSpring = new Spring2D(0, 0, 125, 14);
  private readonly pressureSpring = new Spring1D(0, 90, 13);
  private readonly earLSpring = new Spring1D(0, 210, 12);
  private readonly earRSpring = new Spring1D(0, 210, 12);
  private readonly tailSpring = new Spring1D(0, 110, 10);
  private readonly cheekLSpring = new Spring1D(0, 170, 14);
  private readonly cheekRSpring = new Spring1D(0, 170, 14);
  private readonly headLookSpring = new Spring2D(0, 0, 95, 14);

  // Mood & blink state
  private mood = 0.15;
  private targetEyeX = 0;
  private targetEyeY = 0;
  private blinkTimer = 2.6;
  private blinkProgress = 0;
  private speechMouth = 0;
  private errorShakeTime = 0;
  private successPopTime = 0;
  private pendingParticles: ParticleRequest[] = [];
  private msgIndex = 0;
  private readonly idleDirector = new IdleMotionDirector();

  public onReaction?: (event: PettingReactionEvent) => void;

  public triggerIdleMotion(motion: IdleMotionId): void {
    if (this.state === "idle" && !this.pettingActive) {
      this.idleDirector.trigger(motion);
    }
  }

  public getActiveIdleMotion(): IdleMotionId | null {
    return this.idleDirector.getActiveMotion();
  }

  public setAntigravityState(next: AntigravityState): void {
    const prev = this.state;
    this.state = next;
    if (next !== "idle") {
      this.idleDirector.cancel();
    }

    if (next !== prev) {
      if (next === "success") {
        this.mood = clamp(this.mood + 0.45, -1, 1);
        this.successPopTime = 1.2;
        this.earLSpring.impulse(10);
        this.earRSpring.impulse(10);
        this.tailSpring.impulse(16);
        this.emitParticles("star", 0, -70, 4);
      } else if (next === "error") {
        this.mood = clamp(this.mood - 0.55, -1, 1);
        this.errorShakeTime = 0.75;
        this.earLSpring.impulse(-8);
        this.earRSpring.impulse(-8);
        this.emitParticles("sweat", 52, -78, 2);
      } else if (next === "waiting_approval") {
        this.earLSpring.impulse(9);
        this.earRSpring.impulse(9);
        this.emitParticles("alert", 0, -112, 1);
      } else if (next === "thinking") {
        this.emitParticles("sparkle", -68, -20, 2);
      }
    }
  }

  public getAntigravityState(): AntigravityState {
    return this.state;
  }

  public setSpeechMouth(level: number): void {
    this.speechMouth = clamp(level, 0, 1);
  }

  /** Updates eye & subtle head gaze using normalized coordinates (-1..1) relative to avatar center. */
  public setGazeTarget(normX: number, normY: number): void {
    this.targetEyeX = clamp(normX, -1, 1);
    this.targetEyeY = clamp(normY, -1, 1);
  }

  public beginPetting(zone: HitZone, normX: number, normY: number): void {
    this.idleDirector.cancel();
    this.pettingActive = true;
    this.activeZone = zone;
    this.rawPetTargetX = clamp(normX, -1, 1);
    this.rawPetTargetY = clamp(normY, -1, 1);
    this.pressureSpring.impulse(4.5);

    if (zone === "ear_l") this.earLSpring.impulse(11);
    if (zone === "ear_r") this.earRSpring.impulse(11);
  }

  public movePetting(
    zone: HitZone,
    normX: number,
    normY: number,
    dx: number,
    dy: number,
    dtSec: number,
  ): void {
    this.pettingActive = true;
    this.activeZone = zone;
    const safeDt = Math.max(dtSec, 0.004);
    const vx = dx / safeDt;
    const vy = dy / safeDt;
    const speed = Math.hypot(vx, vy);

    // Smoothly track speed in px/sec (ideal gentle petting ~80..650 px/s)
    this.petSpeed = expSmooth(this.petSpeed, clamp(speed, 0, 1400), 10, safeDt);

    // Detect rhythmic back-and-forth petting strokes
    if (Math.abs(dx) > 1.5) {
      const dir = Math.sign(dx);
      if (this.lastStrokeDir !== 0 && dir !== this.lastStrokeDir) {
        this.strokeReversals += 1;
        this.mood = clamp(this.mood + 0.035, -1, 1);
        this.tailSpring.impulse(dir * 7.5);
      }
      this.lastStrokeDir = dir;
    }

    this.rawPetTargetX = clamp(normX * 0.75 + clamp(vx / 600, -1, 1) * 0.65, -1, 1);
    this.rawPetTargetY = clamp(normY * 0.6 + clamp(vy / 700, -0.5, 0.5), -1, 1);

    if (zone === "ear_l") this.earLSpring.impulse(clamp(vx * 0.012, -8, 8));
    if (zone === "ear_r") this.earRSpring.impulse(clamp(vx * 0.012, -8, 8));
    if (zone === "cheek_l") this.cheekLSpring.impulse(clamp(Math.abs(dx) * 0.55, 0, 8));
    if (zone === "cheek_r") this.cheekRSpring.impulse(clamp(Math.abs(dx) * 0.55, 0, 8));
    if (zone === "tail") {
      this.tailSpring.impulse(clamp(vx * 0.025, -14, 14));
      this.mood = clamp(this.mood + 0.015, -1, 1);
    }

    // Spawn hearts / sparkles periodically during pleasant petting
    if (this.particleCooldown <= 0 && speed > 35) {
      this.particleCooldown = 0.26;
      const kind = this.mood > 0.45 ? "heart" : "sparkle";
      this.emitParticles(kind, normX * 48, -96 + normY * 18, 1);
    }
  }

  public endPetting(): void {
    this.pettingActive = false;
    this.activeZone = null;
    this.rawPetTargetX = 0;
    this.rawPetTargetY = 0;
    this.petSpeed = 0;
    this.lastStrokeDir = 0;
    this.petDurationSec = 0;
    this.lastMilestoneAt = 0;
  }

  /** Handles quick taps or deliberate interactions on specific character HitAreas. */
  public triggerZoneReaction(zone: HitZone, kind: "tap" | "cheek_squish" | "tail_fluff" = "tap"): void {
    this.idleDirector.cancel();
    this.activeZone = zone;
    switch (zone) {
      case "ear_l":
        this.earLSpring.impulse(16);
        this.petSpring.impulse(-3.5, 1.5);
        this.mood = clamp(this.mood + 0.08, -1, 1);
        this.emitParticles("note", -45, -108, 1);
        this.fireReaction(zone, kind, this.pickMessage(EAR_MESSAGES));
        break;
      case "ear_r":
        this.earRSpring.impulse(16);
        this.petSpring.impulse(3.5, 1.5);
        this.mood = clamp(this.mood + 0.08, -1, 1);
        this.emitParticles("note", 45, -108, 1);
        this.fireReaction(zone, kind, this.pickMessage(EAR_MESSAGES));
        break;
      case "cheek_l":
        this.cheekLSpring.impulse(15);
        this.petSpring.impulse(4.2, -1.5);
        this.mood = clamp(this.mood + 0.1, -1, 1);
        this.emitParticles("heart", -32, -45, 2);
        this.fireReaction(zone, "cheek_squish", this.pickMessage(CHEEK_MESSAGES));
        break;
      case "cheek_r":
        this.cheekRSpring.impulse(15);
        this.petSpring.impulse(-4.2, -1.5);
        this.mood = clamp(this.mood + 0.1, -1, 1);
        this.emitParticles("heart", 32, -45, 2);
        this.fireReaction(zone, "cheek_squish", this.pickMessage(CHEEK_MESSAGES));
        break;
      case "tail":
        this.tailSpring.impulse(24);
        this.earLSpring.impulse(12);
        this.earRSpring.impulse(12);
        this.mood = clamp(this.mood + 0.12, -1, 1);
        this.emitParticles("sparkle", -58, 72, 3);
        this.fireReaction(zone, "tail_fluff", this.pickMessage(TAIL_MESSAGES));
        break;
      case "star":
        this.successPopTime = 0.6;
        this.emitParticles("star", -72, -6, 4);
        break;
      default:
        break;
    }
  }

  public step(dtSec: number): AvatarParamFrame {
    const dt = clamp(dtSec, 0.001, 0.05);
    this.time += dt;
    this.particleCooldown = Math.max(0, this.particleCooldown - dt);
    this.errorShakeTime = Math.max(0, this.errorShakeTime - dt);
    this.successPopTime = Math.max(0, this.successPopTime - dt);

    // Update petting duration & gentle comfort accumulation
    if (this.pettingActive) {
      this.petDurationSec += dt;
      const speedFactor = clamp(this.petSpeed / 320, 0.25, 1.0);
      const targetPressure =
        this.activeZone === "head" || this.activeZone === "ear_l" || this.activeZone === "ear_r"
          ? 0.42 + speedFactor * 0.58
          : 0.3 + speedFactor * 0.45;
      this.pressureSpring.step(targetPressure, dt);
      this.mood = clamp(this.mood + dt * (0.14 + speedFactor * 0.12), -1, 1);

      if (
        (this.activeZone === "head" || this.activeZone === "ear_l" || this.activeZone === "ear_r") &&
        this.petDurationSec - this.lastMilestoneAt >= 2.2
      ) {
        this.lastMilestoneAt = this.petDurationSec;
        this.emitParticles("heart", 0, -110, 3);
        this.fireReaction(this.activeZone, "pet_milestone", this.pickMessage(PET_MILESTONE_MESSAGES));
      }
    } else {
      this.pressureSpring.step(0, dt);
      // Mood gently relaxes back toward warm baseline (+0.15)
      const baseline = this.state === "error" ? -0.45 : this.state === "success" ? 0.75 : 0.15;
      this.mood = expSmooth(this.mood, baseline, 0.16, dt);
    }

    const petVec = this.petSpring.step(this.rawPetTargetX, this.rawPetTargetY, dt);
    const lookVec = this.headLookSpring.step(this.targetEyeX, this.targetEyeY, dt);

    // Cheek squish springs decay back to 0 when not actively squished
    const cheekLTarget = this.pettingActive && this.activeZone === "cheek_l" ? 0.85 : 0;
    const cheekRTarget = this.pettingActive && this.activeZone === "cheek_r" ? 0.85 : 0;
    const cheekL = clamp(this.cheekLSpring.step(cheekLTarget, dt), 0, 1);
    const cheekR = clamp(this.cheekRSpring.step(cheekRTarget, dt), 0, 1);

    // Ambient idle motion director (active only when calm, idle, and not being petted/talking)
    const canPlayIdle = this.state === "idle" && !this.pettingActive && this.speechMouth <= 0.05;
    const idleFx = this.idleDirector.step(dt, canPlayIdle);

    // Ears perk on waiting_approval / happy, droop gently on error
    const earBase =
      this.state === "error"
        ? -0.55
        : this.state === "waiting_approval"
          ? 0.45
          : this.state === "success"
            ? 0.35
            : this.mood * 0.2;
    const earL = clamp(this.earLSpring.step(earBase + idleFx.earLAdd, dt), -1, 1);
    const earR = clamp(this.earRSpring.step(earBase + idleFx.earRAdd, dt), -1, 1);

    // Continuous lively tail wag scaled by mood & petting
    const wagFreq =
      this.state === "success"
        ? 6.2
        : this.pettingActive
          ? 5.0
          : this.state === "waiting_approval"
            ? 3.8
            : this.state === "error"
              ? 1.1
              : 2.1;
    const wagAmp =
      this.state === "error"
        ? 0.18
        : clamp(0.32 + Math.max(0, this.mood) * 0.45 + this.pressureSpring.value * 0.25, 0.2, 1.0);
    const tailTarget = clamp(Math.sin(this.time * wagFreq) * wagAmp + idleFx.tailWagAdd, -1, 1);
    const tailWag = clamp(this.tailSpring.step(tailTarget, dt), -1, 1);

    const custom: CustomPetParams = {
      ParamPetX: clamp(petVec.x, -1, 1),
      ParamPetY: clamp(petVec.y, -1, 1),
      ParamPetPressure: clamp(this.pressureSpring.value, 0, 1),
      ParamMood: clamp(this.mood, -1, 1),
      ParamEarTwitchL: earL,
      ParamEarTwitchR: earR,
      ParamTailWag: tailWag,
      ParamCheekSquishL: cheekL,
      ParamCheekSquishR: cheekR,
    };

    // Natural eye blink timer
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkProgress += dt * 7.5;
      if (this.blinkProgress >= Math.PI) {
        this.blinkProgress = 0;
        this.blinkTimer = 2.4 + Math.random() * 3.0;
      }
    }
    const blinkClosure = this.blinkProgress > 0 ? Math.sin(this.blinkProgress) : 0;

    // Breathing oscillation (0..1)
    const breath = 0.5 + 0.5 * Math.sin(this.time * 2.15);

    // State-driven base expressions
    let baseAngleX = lookVec.x * 13;
    let baseAngleY = -lookVec.y * 10;
    let baseAngleZ = lookVec.x * 4;
    let baseEyeOpen = 1 - blinkClosure * 0.96;
    let baseEyeSmile = 0;
    let baseMouthForm = 0.2;
    let baseMouthOpen = this.speechMouth;
    let baseCheek = Math.max(0, this.mood * 0.35);

    if (this.state === "thinking") {
      baseAngleX += Math.sin(this.time * 1.4) * 5 - 7;
      baseAngleY += 5;
      baseAngleZ += -9 + Math.sin(this.time * 1.2) * 2.5;
      baseMouthForm = -0.15;
    } else if (this.state === "waiting_approval") {
      baseAngleX = lookVec.x * 6;
      baseAngleY = 4 + Math.sin(this.time * 4.5) * 3.5;
      baseAngleZ = Math.sin(this.time * 3.0) * 5;
      baseEyeOpen = Math.max(0.85, baseEyeOpen);
      baseMouthForm = 0.35;
      baseMouthOpen = Math.max(baseMouthOpen, 0.18 + Math.sin(this.time * 5.0) * 0.08);
    } else if (this.state === "success") {
      baseAngleY += Math.sin(this.time * 6.0) * 4;
      baseAngleZ += Math.sin(this.time * 4.5) * 7;
      baseEyeOpen = 0.15;
      baseEyeSmile = 1.0;
      baseMouthForm = 1.0;
      baseMouthOpen = Math.max(baseMouthOpen, 0.35);
      baseCheek = Math.max(baseCheek, 0.72);
    } else if (this.state === "error") {
      const shake = this.errorShakeTime > 0 ? Math.sin(this.time * 38) * 14 * this.errorShakeTime : 0;
      baseAngleX += shake;
      baseAngleY -= 9;
      baseAngleZ -= 6;
      baseEyeOpen = 0.25;
      baseMouthForm = -0.85;
      baseMouthOpen = Math.max(baseMouthOpen, 0.22);
    }

    const baseStandard: StandardLive2DParams = {
      ParamAngleX: clamp(baseAngleX + idleFx.angleX, -30, 30),
      ParamAngleY: clamp(baseAngleY + idleFx.angleY, -30, 30),
      ParamAngleZ: clamp(baseAngleZ + idleFx.angleZ, -30, 30),
      ParamEyeLOpen: clamp(baseEyeOpen * idleFx.eyeOpenScale, 0, 1),
      ParamEyeROpen: clamp(baseEyeOpen * idleFx.eyeOpenScale, 0, 1),
      ParamEyeLSmile: clamp(baseEyeSmile + idleFx.eyeSmileAdd, 0, 1),
      ParamEyeRSmile: clamp(baseEyeSmile + idleFx.eyeSmileAdd, 0, 1),
      ParamEyeBallX: clamp(idleFx.eyeBallOverrideX ?? lookVec.x, -1, 1),
      ParamEyeBallY: clamp(idleFx.eyeBallOverrideY ?? -lookVec.y, -1, 1),
      ParamMouthOpenY: clamp(baseMouthOpen + idleFx.mouthOpenAdd, 0, 1),
      ParamMouthForm: clamp(baseMouthForm + idleFx.mouthFormAdd, -1, 1),
      ParamBodyAngleX: clamp(
        lookVec.x * 4.5 + Math.sin(this.time * 1.1) * 1.2 + idleFx.bodyAngleXAdd,
        -10,
        10,
      ),
      ParamBodyAngleY: clamp((breath - 0.5) * 2.5, -10, 10),
      ParamBodyAngleZ: clamp(Math.sin(this.time * 1.5) * 1.8, -10, 10),
      ParamBreath: breath,
      ParamCheek: clamp(baseCheek, 0, 1),
      ParamHairFront: clamp(Math.sin(this.time * 1.9) * 0.12 - lookVec.x * 0.2, -1, 1),
      ParamHairSide: clamp(Math.sin(this.time * 1.7 + 0.8) * 0.18 - lookVec.x * 0.25, -1, 1),
      ParamHairBack: clamp(Math.sin(this.time * 1.4 + 1.5) * 0.22, -1, 1),
    };

    const standard = applyFallbackStandardMapping(baseStandard, custom, 1.0);
    const particles = [...this.pendingParticles, ...idleFx.particles];
    this.pendingParticles = [];

    return {
      time: this.time,
      state: this.state,
      pettingActive: this.pettingActive,
      petDurationSec: this.petDurationSec,
      activeZone: this.activeZone,
      custom,
      standard,
      particles,
      idleMotion: {
        activeMotion: idleFx.activeMotion,
        bodyLiftY: idleFx.bodyLiftY,
        bodyScaleAdd: idleFx.bodyScaleAdd,
        starOffsetX: idleFx.starOffsetX,
        starOffsetY: idleFx.starOffsetY,
        starSpinAdd: idleFx.starSpinAdd,
        starScaleAdd: idleFx.starScaleAdd,
      },
    };
  }

  private emitParticles(kind: ParticleRequest["kind"], x: number, y: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this.pendingParticles.push({
        kind,
        x: x + (Math.random() - 0.5) * 32,
        y: y + (Math.random() - 0.5) * 18,
      });
    }
  }

  private pickMessage(pool: readonly string[]): string {
    const msg = pool[this.msgIndex % pool.length];
    this.msgIndex += 1;
    return msg;
  }

  private fireReaction(
    zone: HitZone,
    kind: PettingReactionEvent["kind"],
    message: string,
  ): void {
    this.onReaction?.({ zone, kind, message });
  }

  public getStrokeReversals(): number {
    return this.strokeReversals;
  }
}
