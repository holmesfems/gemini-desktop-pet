import * as PIXI from "pixi.js";
import { clamp } from "./spring";
import type { AvatarParamFrame, HitRect, HitZone, ParticleRequest } from "./types";

export interface IAvatarRenderer {
  readonly container: PIXI.Container;
  readonly name: string;
  setAnchor(x: number, y: number): void;
  update(frame: AvatarParamFrame, dtSec: number): void;
  hitTest(x: number, y: number): HitZone | null;
  getInteractiveRects(): HitRect[];
  setDebugVisible(visible: boolean): void;
  getBridgeStatus(): { renderer: string; customSupported: string[]; usedFallback: boolean };
  destroy(): void;
}

interface ZoneShape {
  zone: HitZone;
  /** Center relative to avatar root (x, y) */
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  label: string;
  color: number;
}

interface ActiveParticle {
  graphic: PIXI.Graphics;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  spin: number;
}

const OUTLINE = 0x3b3366;
const HAIR_MAIN = 0x8f96f8;
const HAIR_LIGHT = 0xb5b8ff;
const HAIR_TIP = 0xd7a8f7;
const HAIR_SHADOW = 0x6f73cf;
const SKIN = 0xfff1e8;
const SKIN_SHADOW = 0xf6dcd2;
const NAVY = 0x2f3670;
const NAVY_LIGHT = 0x454e96;
const GOLD = 0xf0cc7a;
const WHITE = 0xfafbff;
const EYE_LEFT_PINK = 0xe55598;
const EYE_RIGHT_AMBER = 0xe89e2a;

/**
 * High-craft procedural PixiJS mascot faithful to the Virtual Gemini chibi design:
 * lavender-pink wavy hair, fluffy cat/fox ears, heterochromia pink & amber eyes,
 * Gemini 4-point iridescent star hairpin & floating orbiting star, starry navy dress,
 * and fluffy lavender-pink tail — all driven by AvatarParamFrame & spring physics.
 */
export class ProceduralGeminiAvatar implements IAvatarRenderer {
  public readonly container = new PIXI.Container();
  public readonly name = "Procedural Virtual Gemini (Built-in)";

  private anchorX = 480;
  private anchorY = 275;
  private debugVisible = false;

  // Layered articulated rig containers
  private readonly root = new PIXI.Container();
  private readonly backHairLayer = new PIXI.Graphics();
  private readonly tailLayer = new PIXI.Graphics();
  private readonly bodyLayer = new PIXI.Graphics();
  private readonly headGroup = new PIXI.Container();
  private readonly earLLayer = new PIXI.Graphics();
  private readonly earRLayer = new PIXI.Graphics();
  private readonly faceLayer = new PIXI.Graphics();
  private readonly frontHairLayer = new PIXI.Graphics();
  private readonly starLayer = new PIXI.Graphics();
  private readonly auraLayer = new PIXI.Graphics();
  private readonly particleLayer = new PIXI.Container();
  private readonly debugLayer = new PIXI.Graphics();

  private readonly particles: ActiveParticle[] = [];

  // Hit zones in local coordinates relative to anchor (ordered highest priority first)
  private readonly zones: ZoneShape[] = [
    { zone: "ear_l", cx: -46, cy: -102, rx: 28, ry: 28, label: "EarL", color: 0xff77cc },
    { zone: "ear_r", cx: 46, cy: -102, rx: 28, ry: 28, label: "EarR", color: 0xff77cc },
    { zone: "cheek_l", cx: -32, cy: -34, rx: 18, ry: 15, label: "CheekL", color: 0xff9966 },
    { zone: "cheek_r", cx: 32, cy: -34, rx: 18, ry: 15, label: "CheekR", color: 0xff9966 },
    { zone: "star", cx: -78, cy: -10, rx: 25, ry: 25, label: "Star", color: 0x66e3ff },
    { zone: "tail", cx: -66, cy: 76, rx: 38, ry: 30, label: "Tail", color: 0xc084fc },
    { zone: "head", cx: 0, cy: -58, rx: 64, ry: 56, label: "Head", color: 0x818cf8 },
    { zone: "body", cx: 0, cy: 52, rx: 64, ry: 82, label: "Body", color: 0x34d399 },
  ];

  constructor() {
    this.container.addChild(this.root);
    this.root.addChild(
      this.auraLayer,
      this.tailLayer,
      this.backHairLayer,
      this.bodyLayer,
      this.headGroup,
      this.starLayer,
      this.particleLayer,
      this.debugLayer,
    );
    this.headGroup.addChild(
      this.earLLayer,
      this.earRLayer,
      this.faceLayer,
      this.frontHairLayer,
    );
    this.setAnchor(this.anchorX, this.anchorY);
  }

  public setAnchor(x: number, y: number): void {
    this.anchorX = x;
    this.anchorY = y;
    this.root.position.set(x, y);
  }

  public setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugLayer.visible = visible;
    if (visible) this.drawDebugZones();
  }

  public hitTest(x: number, y: number): HitZone | null {
    const lx = x - this.anchorX;
    const ly = y - this.anchorY;
    for (const z of this.zones) {
      const nx = (lx - z.cx) / z.rx;
      const ny = (ly - z.cy) / z.ry;
      if (nx * nx + ny * ny <= 1.0) {
        return z.zone;
      }
    }
    return null;
  }

  public getInteractiveRects(): HitRect[] {
    // Tight silhouette union covering ears, floating star, tail, hair & boots
    return [
      {
        x: this.anchorX - 108,
        y: this.anchorY - 142,
        width: 214,
        height: 282,
      },
    ];
  }

  public getBridgeStatus(): {
    renderer: string;
    customSupported: string[];
    usedFallback: boolean;
  } {
    return {
      renderer: this.name,
      customSupported: [
        "ParamPetX",
        "ParamPetY",
        "ParamPetPressure",
        "ParamMood",
        "ParamEarTwitchL",
        "ParamEarTwitchR",
        "ParamTailWag",
        "ParamCheekSquishL",
        "ParamCheekSquishR",
      ],
      usedFallback: false,
    };
  }

  public update(frame: AvatarParamFrame, dtSec: number): void {
    const { custom, standard, state, time } = frame;

    const bob =
      (standard.ParamBreath - 0.5) * 3.8 +
      (state === "waiting_approval" ? Math.abs(Math.sin(time * 4.5)) * -5 : 0) +
      (state === "success" ? Math.abs(Math.sin(time * 6.0)) * -6 : 0);

    // Subtle body squash & tilt when petted
    const pressSquash = custom.ParamPetPressure * 0.045;
    this.root.position.set(this.anchorX + standard.ParamBodyAngleX * 0.55, this.anchorY + bob);
    this.root.scale.set(1 + pressSquash * 0.65, 1 - pressSquash);

    // Head container transform driven by ParamAngleX/Y/Z & petting
    this.headGroup.position.set(
      standard.ParamAngleX * 0.34,
      -52 + standard.ParamAngleY * -0.25 + custom.ParamPetPressure * 4.5,
    );
    this.headGroup.rotation = (standard.ParamAngleZ * Math.PI) / 180 * 0.62;

    this.drawAura(frame);
    this.drawTail(frame);
    this.drawBackHair(frame);
    this.drawBody(frame);
    this.drawEars(frame);
    this.drawFace(frame);
    this.drawFrontHairAndHairpin(frame);
    this.drawFloatingStar(frame);

    for (const req of frame.particles) {
      this.spawnParticle(req);
    }
    this.updateParticles(dtSec);

    if (this.debugVisible) {
      this.drawDebugZones();
    }
  }

  private drawAura(frame: AvatarParamFrame): void {
    const g = this.auraLayer;
    g.clear();

    let color = 0x9aa4ff;
    let alpha = 0.08 + frame.custom.ParamPetPressure * 0.14;
    let radius = 92;

    if (frame.state === "thinking") {
      color = 0x7dd3fc;
      alpha = 0.16 + Math.sin(frame.time * 4) * 0.05;
      radius = 98 + Math.sin(frame.time * 3) * 4;
    } else if (frame.state === "waiting_approval") {
      color = 0xfbbf24;
      alpha = 0.2 + Math.sin(frame.time * 5.5) * 0.07;
      radius = 102;
    } else if (frame.state === "success") {
      color = 0x34d399;
      alpha = 0.22;
      radius = 104;
    } else if (frame.state === "error") {
      color = 0xfb7185;
      alpha = 0.2;
      radius = 96;
    }

    g.beginFill(color, alpha);
    g.drawEllipse(0, 6, radius, radius * 1.15);
    g.endFill();

    // Soft ground contact shadow under boots
    g.beginFill(0x1f1b3a, 0.22);
    g.drawEllipse(0, 128, 52, 11);
    g.endFill();
  }

  private drawTail(frame: AvatarParamFrame): void {
    const g = this.tailLayer;
    g.clear();

    const wag = frame.custom.ParamTailWag;
    const tipX = -88 + wag * 16;
    const tipY = 58 - Math.abs(wag) * 14;

    g.lineStyle(2.5, OUTLINE, 0.95);
    g.beginFill(HAIR_MAIN);
    g.moveTo(-22, 68);
    g.bezierCurveTo(-55, 86, -86, 98, tipX - 6, tipY);
    g.bezierCurveTo(tipX + 6, tipY - 14, -56, 56, -24, 54);
    g.closePath();
    g.endFill();

    // Fluffy pastel-pink tail tip highlight
    g.lineStyle(0);
    g.beginFill(HAIR_TIP, 0.92);
    g.drawEllipse(tipX + 2, tipY + 12, 15, 19);
    g.endFill();
  }

  private drawBackHair(frame: AvatarParamFrame): void {
    const g = this.backHairLayer;
    g.clear();

    const sway = frame.standard.ParamHairBack * 12 + frame.standard.ParamBodyAngleX * 0.8;

    g.lineStyle(2.5, OUTLINE, 0.95);
    g.beginFill(HAIR_SHADOW);
    // Voluminous wavy back hair silhouette
    g.moveTo(-58, -62);
    g.bezierCurveTo(-92, -16, -98 + sway, 45, -70 + sway, 76);
    g.bezierCurveTo(-40 + sway * 0.6, 88, 40 + sway * 0.6, 88, 70 + sway, 76);
    g.bezierCurveTo(98 + sway, 45, 92, -16, 58, -62);
    g.closePath();
    g.endFill();

    // Pastel lavender-pink lower wavy curls
    g.lineStyle(0);
    g.beginFill(HAIR_TIP, 0.85);
    g.drawEllipse(-62 + sway * 0.8, 56, 20, 26);
    g.drawEllipse(62 + sway * 0.8, 56, 20, 26);
    g.drawEllipse(0 + sway * 0.5, 66, 48, 22);
    g.endFill();

    // Side braided hair buns (left & right)
    g.lineStyle(2.3, OUTLINE, 0.95);
    g.beginFill(HAIR_MAIN);
    g.drawCircle(-62 + sway * 0.2, -74, 18);
    g.drawCircle(62 + sway * 0.2, -74, 18);
    g.endFill();
    g.lineStyle(1.5, HAIR_LIGHT, 0.8);
    g.arc(-62 + sway * 0.2, -74, 11, 0.4, 4.6);
    g.moveTo(62 + sway * 0.2 + Math.cos(1.4) * 11, -74 + Math.sin(1.4) * 11);
    g.arc(62 + sway * 0.2, -74, 11, 1.4, 5.6);
  }

  private drawBody(frame: AvatarParamFrame): void {
    const g = this.bodyLayer;
    g.clear();

    const tiltX = frame.standard.ParamBodyAngleX * 0.6;
    const breath = frame.standard.ParamBreath;

    // Legs & Boots
    g.lineStyle(2.2, OUTLINE, 0.95);
    // Left & right legs
    g.beginFill(SKIN);
    g.drawRoundedRect(-24, 72, 16, 36, 7);
    g.drawRoundedRect(8, 72, 16, 36, 7);
    g.endFill();

    // Left thigh navy strap detail
    g.lineStyle(0);
    g.beginFill(NAVY);
    g.drawRect(-24, 80, 16, 4.5);
    g.endFill();

    // White boot cuffs
    g.lineStyle(2.2, OUTLINE, 0.95);
    g.beginFill(WHITE);
    g.drawRoundedRect(-27, 94, 22, 17, 6);
    g.drawRoundedRect(5, 94, 22, 17, 6);
    g.endFill();

    // Platform boots (navy + lavender sole)
    g.beginFill(NAVY_LIGHT);
    g.drawRoundedRect(-27, 108, 22, 16, 6);
    g.drawRoundedRect(5, 108, 22, 16, 6);
    g.endFill();
    g.beginFill(HAIR_LIGHT);
    g.drawRoundedRect(-26, 119, 20, 6, 3);
    g.drawRoundedRect(6, 119, 20, 6, 3);
    g.endFill();

    // White frilled underskirt
    g.lineStyle(2.2, OUTLINE, 0.95);
    g.beginFill(WHITE);
    g.moveTo(-36 + tiltX * 0.3, 56);
    g.quadraticCurveTo(0, 86, 36 + tiltX * 0.3, 56);
    g.lineTo(24, 34);
    g.lineTo(-24, 34);
    g.closePath();
    g.endFill();

    // Starry navy coat-tails & flared sleeves
    // Right arm (viewer's left) raised gently toward floating Gemini star
    g.beginFill(NAVY);
    g.moveTo(-22, 6);
    g.lineTo(-64, 16);
    g.lineTo(-56, 42);
    g.lineTo(-22, 30);
    g.closePath();
    g.endFill();

    // Left arm (viewer's right) extended playfully
    g.beginFill(NAVY);
    g.moveTo(22, 6);
    g.lineTo(58, 36);
    g.lineTo(44, 52);
    g.lineTo(20, 30);
    g.closePath();
    g.endFill();

    // Cute hands
    g.beginFill(SKIN);
    g.drawCircle(-63, 18, 7.5);
    g.drawCircle(54, 44, 7.5);
    g.endFill();

    // Main navy bodice & starry over-skirt
    g.beginFill(NAVY);
    g.moveTo(-16, -2);
    g.lineTo(16, -2);
    g.lineTo(38 + tiltX * 0.4, 62 + breath * 1.5);
    g.lineTo(18, 56);
    g.lineTo(0, 62);
    g.lineTo(-18, 56);
    g.lineTo(-38 + tiltX * 0.4, 62 + breath * 1.5);
    g.closePath();
    g.endFill();

    // White sleeve ruffles & collar trim
    g.lineStyle(1.8, GOLD, 0.95);
    g.moveTo(-15, 2);
    g.lineTo(0, 14);
    g.lineTo(15, 2);
    g.moveTo(-26, 44);
    g.lineTo(0, 52);
    g.lineTo(26, 44);

    // Mini lavender ribbon sash at waist
    g.lineStyle(1.6, OUTLINE, 0.85);
    g.beginFill(HAIR_TIP);
    g.drawRoundedRect(-17, 25, 34, 8, 4);
    g.endFill();

    // Gold diamond charm at center of chest
    this.drawDiamond(g, 0, 16, 4.5, 6.5, 0xa5e6ff, GOLD);
    // Dangling diamond skirt charms
    this.drawDiamond(g, -36 + tiltX * 0.6, 72, 4, 6.5, 0xc4d4ff, GOLD);
    this.drawDiamond(g, 36 + tiltX * 0.6, 72, 4, 6.5, 0xc4d4ff, GOLD);
  }

  private drawEars(frame: AvatarParamFrame): void {
    const twitchL = frame.custom.ParamEarTwitchL;
    const twitchR = frame.custom.ParamEarTwitchR;

    // Left ear (viewer's left)
    this.earLLayer.clear();
    this.earLLayer.position.set(-40, -40);
    this.earLLayer.rotation = -0.32 - twitchL * 0.34;
    this.drawSingleEar(this.earLLayer, -1);

    // Right ear (viewer's right)
    this.earRLayer.clear();
    this.earRLayer.position.set(40, -40);
    this.earRLayer.rotation = 0.32 + twitchR * 0.34;
    this.drawSingleEar(this.earRLayer, 1);
  }

  private drawSingleEar(g: PIXI.Graphics, dir: -1 | 1): void {
    g.lineStyle(2.5, OUTLINE, 0.95);
    g.beginFill(HAIR_MAIN);
    g.moveTo(dir * -16, 6);
    g.quadraticCurveTo(dir * 2, -46, dir * 18, -36);
    g.quadraticCurveTo(dir * 22, -4, dir * 14, 12);
    g.closePath();
    g.endFill();

    // Inner pink ear
    g.lineStyle(0);
    g.beginFill(0xfad2e3);
    g.moveTo(dir * -9, 5);
    g.quadraticCurveTo(dir * 3, -32, dir * 12, -25);
    g.quadraticCurveTo(dir * 14, -4, dir * 9, 8);
    g.closePath();
    g.endFill();

    // White fluffy ear tuft
    g.beginFill(WHITE, 0.95);
    g.drawEllipse(dir * 2, 2, 7, 4.5);
    g.endFill();
  }

  private drawFace(frame: AvatarParamFrame): void {
    const g = this.faceLayer;
    g.clear();

    const { custom, standard, state } = frame;
    const lookX = standard.ParamEyeBallX * 4.5;
    const lookY = standard.ParamEyeBallY * -3.5;

    // Head base with slight cheek squish deformation
    const squishL = custom.ParamCheekSquishL * 5.5;
    const squishR = custom.ParamCheekSquishR * 5.5;

    g.lineStyle(2.4, OUTLINE, 0.95);
    g.beginFill(SKIN);
    g.moveTo(-48 + squishL, -4);
    g.bezierCurveTo(-50, -46, 50, -46, 48 - squishR, -4);
    g.bezierCurveTo(47 - squishR, 34, 24, 44, 0, 44);
    g.bezierCurveTo(-24, 44, -47 + squishL, 34, -48 + squishL, -4);
    g.closePath();
    g.endFill();

    // Soft forehead shadow under bangs
    g.lineStyle(0);
    g.beginFill(SKIN_SHADOW, 0.45);
    g.drawEllipse(0, -14, 42, 12);
    g.endFill();

    // Blush cheeks driven by ParamCheek + ParamCheekSquish
    const blushAlpha = clamp(0.18 + standard.ParamCheek * 0.55, 0.12, 0.78);
    g.beginFill(0xff7aa8, blushAlpha);
    g.drawEllipse(-30 + squishL * 0.5, 22, 11 + custom.ParamCheekSquishL * 4, 6.5);
    g.drawEllipse(30 - squishR * 0.5, 22, 11 + custom.ParamCheekSquishR * 4, 6.5);
    g.endFill();

    // Eyes: Left = Pink, Right = Amber (heterochromia!)
    this.drawEye(
      g,
      -21 + lookX * 0.3,
      9 + lookY * 0.3,
      EYE_LEFT_PINK,
      0xffb3da,
      standard.ParamEyeLOpen,
      standard.ParamEyeLSmile,
      lookX,
      lookY,
      state,
      true,
    );
    this.drawEye(
      g,
      21 + lookX * 0.3,
      9 + lookY * 0.3,
      EYE_RIGHT_AMBER,
      0xffe68a,
      standard.ParamEyeROpen,
      standard.ParamEyeRSmile,
      lookX,
      lookY,
      state,
      false,
    );

    // Mouth driven by ParamMouthForm & ParamMouthOpenY
    const mouthOpen = standard.ParamMouthOpenY;
    const mouthForm = standard.ParamMouthForm;
    g.lineStyle(2.1, 0x6b4557, 0.95);

    if (mouthOpen > 0.14) {
      g.beginFill(0xf28ba8);
      g.drawEllipse(0, 29, 5.5 + mouthForm * 2.2, 3.2 + mouthOpen * 6.5);
      g.endFill();
    } else if (mouthForm >= 0.45) {
      // Cat smile `:3` when happy / petted!
      g.moveTo(-7, 27);
      g.quadraticCurveTo(-3.5, 32, 0, 28);
      g.quadraticCurveTo(3.5, 32, 7, 27);
    } else if (mouthForm <= -0.35) {
      // Worried/flustered mouth on error
      g.moveTo(-6, 30);
      g.quadraticCurveTo(0, 25, 6, 30);
    } else {
      // Gentle default chibi smile
      g.moveTo(-5.5, 27.5);
      g.quadraticCurveTo(0, 31.5 + mouthForm * 2, 5.5, 27.5);
    }
  }

  private drawEye(
    g: PIXI.Graphics,
    cx: number,
    cy: number,
    irisMain: number,
    irisLight: number,
    open: number,
    smile: number,
    lookX: number,
    lookY: number,
    state: AvatarParamFrame["state"],
    isLeft: boolean,
  ): void {
    // Error `> <` expression
    if (state === "error") {
      g.lineStyle(3.0, OUTLINE, 0.95);
      if (isLeft) {
        g.moveTo(cx - 8, cy - 6);
        g.lineTo(cx + 6, cy);
        g.lineTo(cx - 8, cy + 6);
      } else {
        g.moveTo(cx + 8, cy - 6);
        g.lineTo(cx - 6, cy);
        g.lineTo(cx + 8, cy + 6);
      }
      return;
    }

    // Happy closed crescent eyes `^ ^` during deep petting / success
    if (open < 0.32 && smile > 0.45) {
      g.lineStyle(3.2, OUTLINE, 0.95);
      g.moveTo(cx - 11, cy + 3);
      g.quadraticCurveTo(cx, cy - 9, cx + 11, cy + 3);
      return;
    }

    // Regular blink closed line
    if (open < 0.16) {
      g.lineStyle(2.8, OUTLINE, 0.95);
      g.moveTo(cx - 10, cy + 2);
      g.quadraticCurveTo(cx, cy + 5, cx + 10, cy + 2);
      return;
    }

    const ry = Math.max(3, 12.5 * open);

    // Sclera
    g.lineStyle(0);
    g.beginFill(WHITE);
    g.drawEllipse(cx, cy, 11.5, ry);
    g.endFill();

    // Iris
    const ix = cx + lookX * 0.65;
    const iy = cy + lookY * 0.45;
    g.beginFill(irisMain);
    g.drawEllipse(ix, iy, 8.8, Math.min(ry * 0.92, 10.5));
    g.endFill();

    // Lower luminous crescent inside iris
    g.beginFill(irisLight, 0.85);
    g.drawEllipse(ix, iy + ry * 0.32, 6.2, Math.min(ry * 0.4, 4.2));
    g.endFill();

    // Deep pupil
    g.beginFill(0x2c2044);
    g.drawEllipse(ix, iy, 4.0, Math.min(ry * 0.45, 4.8));
    g.endFill();

    // Sparkling anime highlights
    g.beginFill(WHITE);
    g.drawCircle(ix - 3.2, iy - ry * 0.32, 2.9);
    g.drawCircle(ix + 3.4, iy + ry * 0.18, 1.5);
    g.endFill();

    // Upper thick curved eyelash
    g.lineStyle(3.2, OUTLINE, 0.98);
    g.moveTo(cx - 12.5, cy - ry * 0.25);
    g.quadraticCurveTo(cx, cy - ry * 1.18, cx + 12.5, cy - ry * 0.25);
  }

  private drawFrontHairAndHairpin(frame: AvatarParamFrame): void {
    const g = this.frontHairLayer;
    g.clear();

    const sway = frame.standard.ParamHairFront * 8;
    const sideSway = frame.standard.ParamHairSide * 10;
    const ahogeBounce = frame.custom.ParamPetX * 14 + Math.sin(frame.time * 3.1) * 3.5;

    // Top cute curved ahoge!
    g.lineStyle(2.4, OUTLINE, 0.95);
    g.beginFill(HAIR_MAIN);
    g.moveTo(-4, -46);
    g.bezierCurveTo(-16 + ahogeBounce * 0.5, -80, 14 + ahogeBounce, -86, 18 + ahogeBounce, -68);
    g.bezierCurveTo(6 + ahogeBounce * 0.7, -72, 2, -62, 6, -46);
    g.closePath();
    g.endFill();

    // Crown & framing side locks
    g.beginFill(HAIR_MAIN);
    g.moveTo(-54, -8);
    g.bezierCurveTo(-56, -54, 56, -54, 54, -8);
    // Right side framing hair lock
    g.bezierCurveTo(64 + sideSway * 0.4, 24, 58 + sideSway, 52, 46 + sideSway, 56);
    g.bezierCurveTo(46 + sideSway * 0.4, 28, 44, 10, 42, -4);
    // Front wispy bangs across forehead
    g.lineTo(30 + sway * 0.4, 8);
    g.lineTo(22 + sway * 0.3, -8);
    g.lineTo(10 + sway * 0.5, 11);
    g.lineTo(2 + sway * 0.4, -5);
    g.lineTo(-8 + sway * 0.5, 12);
    g.lineTo(-20 + sway * 0.3, -8);
    g.lineTo(-32 + sway * 0.4, 8);
    g.lineTo(-42, -4);
    // Left side framing hair lock
    g.bezierCurveTo(-44, 10, -46 + sideSway * 0.4, 28, -46 + sideSway, 56);
    g.bezierCurveTo(-58 + sideSway, 52, -64 + sideSway * 0.4, 24, -54, -8);
    g.closePath();
    g.endFill();

    // Glossy anime hair highlight arc
    g.lineStyle(0);
    g.beginFill(HAIR_LIGHT, 0.65);
    g.drawEllipse(-18, -26, 15, 5);
    g.drawEllipse(18, -26, 15, 5);
    g.endFill();

    // Pastel-pink gradient tips on side locks
    g.beginFill(HAIR_TIP, 0.75);
    g.drawEllipse(-49 + sideSway * 0.85, 42, 7.5, 13);
    g.drawEllipse(49 + sideSway * 0.85, 42, 7.5, 13);
    g.endFill();

    // Signature Gemini 4-point iridescent hairpin on viewer's right temple!
    const pinX = 43;
    const pinY = -18;
    this.drawFourPointStar(g, pinX, pinY, 17, 17, 0xb8dcff, GOLD);
    this.drawFourPointStar(g, pinX, pinY, 9, 9, WHITE, 0xffffff, 0);
    // Dangling hairpin star charm
    g.lineStyle(1.4, GOLD, 0.9);
    g.moveTo(pinX + 1, pinY + 15);
    g.lineTo(pinX + 2 + sideSway * 0.3, pinY + 30);
    this.drawDiamond(g, pinX + 2 + sideSway * 0.3, pinY + 35, 5, 8, 0xd9c2ff, GOLD);
  }

  private drawFloatingStar(frame: AvatarParamFrame): void {
    const g = this.starLayer;
    g.clear();

    const { state, time } = frame;
    const orbitSpeed = state === "thinking" ? 4.8 : state === "success" ? 3.8 : 1.7;
    const hoverY = -14 + Math.sin(time * orbitSpeed) * 7;
    const hoverX = -78 + Math.cos(time * orbitSpeed * 0.7) * 3.5;

    let fill = 0xbfe0ff;
    let glow = 0x818cf8;
    let scale = 1.0;

    if (state === "thinking") {
      fill = 0xa5f3fc;
      glow = 0x38bdf8;
      scale = 1.12 + Math.sin(time * 6) * 0.08;
    } else if (state === "waiting_approval") {
      fill = 0xfef08a;
      glow = 0xf59e0b;
      scale = 1.16 + Math.sin(time * 7) * 0.1;
    } else if (state === "success") {
      fill = 0xa7f3d0;
      glow = 0x34d399;
      scale = 1.2;
    } else if (state === "error") {
      fill = 0xfecdd3;
      glow = 0xf43f5e;
      scale = 0.96;
    }

    // Soft star glow halo
    g.beginFill(glow, 0.28);
    g.drawCircle(hoverX, hoverY, 24 * scale);
    g.endFill();

    // Main 4-point Gemini star
    this.drawFourPointStar(g, hoverX, hoverY, 21 * scale, 21 * scale, fill, OUTLINE);
    this.drawFourPointStar(g, hoverX, hoverY, 11 * scale, 11 * scale, WHITE, 0xffffff, 0);

    // Waiting approval exclamation badge above head
    if (state === "waiting_approval") {
      const bx = 0;
      const by = -128 + Math.sin(time * 6) * 4;
      g.lineStyle(2.2, OUTLINE, 0.95);
      g.beginFill(0xfbbf24);
      g.drawCircle(bx, by, 13);
      g.endFill();
      g.lineStyle(0);
      g.beginFill(0x271e42);
      g.drawRoundedRect(bx - 2, by - 7.5, 4, 9, 2);
      g.drawCircle(bx, by + 5.5, 2.3);
      g.endFill();
    }
  }

  private drawFourPointStar(
    g: PIXI.Graphics,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    fill: number,
    stroke: number,
    strokeWidth = 2.0,
  ): void {
    g.lineStyle(strokeWidth, stroke, strokeWidth > 0 ? 0.95 : 0);
    g.beginFill(fill);
    g.moveTo(cx, cy - ry);
    g.quadraticCurveTo(cx + rx * 0.2, cy - ry * 0.2, cx + rx, cy);
    g.quadraticCurveTo(cx + rx * 0.2, cy + ry * 0.2, cx, cy + ry);
    g.quadraticCurveTo(cx - rx * 0.2, cy + ry * 0.2, cx - rx, cy);
    g.quadraticCurveTo(cx - rx * 0.2, cy - ry * 0.2, cx, cy - ry);
    g.closePath();
    g.endFill();
  }

  private drawDiamond(
    g: PIXI.Graphics,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    fill: number,
    stroke: number,
  ): void {
    g.lineStyle(1.6, stroke, 0.95);
    g.beginFill(fill);
    g.moveTo(cx, cy - ry);
    g.lineTo(cx + rx, cy);
    g.lineTo(cx, cy + ry);
    g.lineTo(cx - rx, cy);
    g.closePath();
    g.endFill();
  }

  private spawnParticle(req: ParticleRequest): void {
    const g = new PIXI.Graphics();
    if (req.kind === "heart") {
      g.beginFill(0xff72b6, 0.95);
      g.drawCircle(-3.5, -2, 4);
      g.drawCircle(3.5, -2, 4);
      g.moveTo(-7.2, 0);
      g.lineTo(0, 8.5);
      g.lineTo(7.2, 0);
      g.closePath();
      g.endFill();
    } else if (req.kind === "star" || req.kind === "sparkle") {
      const col = req.kind === "star" ? 0xfef08a : 0xa5f3fc;
      this.drawFourPointStar(g, 0, 0, 8, 8, col, 0xffffff, 1);
    } else if (req.kind === "note") {
      g.beginFill(0xc084fc);
      g.drawCircle(-2, 4, 3.8);
      g.drawRect(0.5, -7, 2.4, 11);
      g.drawRect(0.5, -7, 6.5, 2.8);
      g.endFill();
    } else if (req.kind === "sweat") {
      g.beginFill(0x7dd3fc, 0.95);
      g.moveTo(0, -8);
      g.bezierCurveTo(6, 0, 6, 8, 0, 8);
      g.bezierCurveTo(-6, 8, -6, 0, 0, -8);
      g.closePath();
      g.endFill();
    } else {
      g.beginFill(0xfbbf24);
      g.drawCircle(0, 0, 5);
      g.endFill();
    }

    g.position.set(req.x, req.y);
    this.particleLayer.addChild(g);
    this.particles.push({
      graphic: g,
      vx: (Math.random() - 0.5) * 32,
      vy: -36 - Math.random() * 28,
      life: 0,
      maxLife: 0.95 + Math.random() * 0.35,
      spin: (Math.random() - 0.5) * 2.4,
    });
  }

  private updateParticles(dtSec: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dtSec;
      const t = p.life / p.maxLife;
      if (t >= 1) {
        this.particleLayer.removeChild(p.graphic);
        p.graphic.destroy();
        this.particles.splice(i, 1);
        continue;
      }
      p.graphic.x += p.vx * dtSec;
      p.graphic.y += p.vy * dtSec;
      p.graphic.rotation += p.spin * dtSec;
      p.graphic.alpha = 1 - t * t;
      const s = 0.7 + Math.sin(t * Math.PI) * 0.45;
      p.graphic.scale.set(s);
    }
  }

  private drawDebugZones(): void {
    const g = this.debugLayer;
    g.clear();
    for (const z of this.zones) {
      g.lineStyle(1.5, z.color, 0.85);
      g.beginFill(z.color, 0.14);
      g.drawEllipse(z.cx, z.cy, z.rx, z.ry);
      g.endFill();
    }
  }

  public destroy(): void {
    for (const p of this.particles) {
      p.graphic.destroy();
    }
    this.particles.length = 0;
    this.container.destroy({ children: true });
  }
}
