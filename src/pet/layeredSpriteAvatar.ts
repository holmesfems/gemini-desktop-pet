import * as PIXI from "pixi.js";
import type { IAvatarRenderer } from "./proceduralAvatar";
import { clamp } from "./spring";
import type { AvatarParamFrame, HitRect, HitZone, ParticleRequest } from "./types";

interface ZoneShape {
  zone: HitZone;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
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

interface MeshLayer {
  plane: PIXI.SimplePlane;
  cols: number;
  rows: number;
  basePositions: Float32Array;
  width: number;
  height: number;
}

const RIG_SCALE = 0.54;

function getVertexData(buf: PIXI.Buffer): Float32Array {
  return buf.data as unknown as Float32Array;
}

function createMeshLayer(texture: PIXI.Texture, cols: number, rows: number): MeshLayer {
  const plane = new PIXI.SimplePlane(texture, cols, rows);
  const posAttr = plane.geometry.getBuffer("aVertexPosition");
  const basePositions = new Float32Array(getVertexData(posAttr));
  return {
    plane,
    cols,
    rows,
    basePositions,
    width: texture.width,
    height: texture.height,
  };
}

/**
 * 2.5D Live2D-style animated puppet powered by 12 Nano Banana 3 layered PNG sprites
 * and PixiJS `SimplePlane` real-time vertex mesh deformation.
 *
 * Features:
 * - Pixel-aligned 5-expression head switching (open / happy / blink / talk / error)
 * - Pseudo-3D face parallax turn + tactile head-pat squish + cheek pinch vertex deformation
 * - Fluid S-wave tail wagging & quadratic flowing back-hair physics
 * - Breathing torso & skirt sway, independent ear twitches, spring-bouncing ahoge
 * - Orbiting iridescent Gemini crystal star reacting to Antigravity states
 */
export class LayeredSpriteAvatar implements IAvatarRenderer {
  public readonly container = new PIXI.Container();
  public readonly name = "Virtual Gemini 2.5D Layered Rig (Nano Banana 3)";

  private anchorX = 515;
  private anchorY = 300;
  private debugVisible = false;

  private readonly root = new PIXI.Container();
  private readonly rig = new PIXI.Container();
  private readonly auraLayer = new PIXI.Graphics();
  private readonly headGroup = new PIXI.Container();
  private readonly starGroup = new PIXI.Container();
  private readonly starHalo = new PIXI.Graphics();
  private readonly blushOverlay = new PIXI.Graphics();
  private readonly particleLayer = new PIXI.Container();
  private readonly debugLayer = new PIXI.Graphics();

  private readonly tailMesh: MeshLayer;
  private readonly backHairMesh: MeshLayer;
  private readonly bodyMesh: MeshLayer;
  private readonly headMesh: MeshLayer;
  private readonly ahogeMesh: MeshLayer;
  private readonly earLSprite: PIXI.Sprite;
  private readonly earRSprite: PIXI.Sprite;
  private readonly starSprite: PIXI.Sprite;

  private readonly headTextures: {
    open: PIXI.Texture;
    happy: PIXI.Texture;
    blink: PIXI.Texture;
    talk: PIXI.Texture;
    error: PIXI.Texture;
  };
  private activeHeadKey: keyof LayeredSpriteAvatar["headTextures"] = "open";

  private readonly particles: ActiveParticle[] = [];

  // Hit zones in screen-space coordinates relative to anchor (calibrated to RIG_SCALE = 0.54)
  private readonly zones: ZoneShape[] = [
    { zone: "ear_l", cx: -46, cy: -102, rx: 30, ry: 30, color: 0xff77cc },
    { zone: "ear_r", cx: 46, cy: -102, rx: 30, ry: 30, color: 0xff77cc },
    { zone: "cheek_l", cx: -28, cy: -34, rx: 19, ry: 15, color: 0xff9966 },
    { zone: "cheek_r", cx: 28, cy: -34, rx: 19, ry: 15, color: 0xff9966 },
    { zone: "star", cx: -74, cy: -13, rx: 28, ry: 28, color: 0x66e3ff },
    { zone: "tail", cx: -72, cy: 64, rx: 46, ry: 36, color: 0xc084fc },
    { zone: "head", cx: 0, cy: -54, rx: 72, ry: 58, color: 0x818cf8 },
    { zone: "body", cx: 0, cy: 56, rx: 68, ry: 86, color: 0x34d399 },
  ];

  private constructor(textures: Record<string, PIXI.Texture>) {
    this.headTextures = {
      open: textures.head_open,
      happy: textures.head_happy,
      blink: textures.head_blink,
      talk: textures.head_talk,
      error: textures.head_error,
    };

    // Build deformable mesh layers
    this.tailMesh = createMeshLayer(textures.tail, 8, 4);
    this.tailMesh.plane.pivot.set(textures.tail.width * 0.92, textures.tail.height * 0.55);
    this.tailMesh.plane.position.set(-42, 114);
    this.tailMesh.plane.scale.set(0.56);

    this.backHairMesh = createMeshLayer(textures.back_hair, 6, 8);
    this.backHairMesh.plane.pivot.set(textures.back_hair.width * 0.5, textures.back_hair.height * 0.1);
    this.backHairMesh.plane.position.set(0, -152);
    this.backHairMesh.plane.scale.set(0.72);

    this.bodyMesh = createMeshLayer(textures.body, 6, 8);
    this.bodyMesh.plane.pivot.set(textures.body.width * 0.5, textures.body.height * 0.04);
    this.bodyMesh.plane.position.set(0, -16);
    this.bodyMesh.plane.scale.set(0.54);

    // Head group pivots from neck joint (0, -20) in rig-local space
    this.headGroup.position.set(0, -20);

    this.earLSprite = new PIXI.Sprite(textures.ear_l);
    this.earLSprite.anchor.set(0.82, 0.92);
    this.earLSprite.position.set(-24, -88);
    this.earLSprite.scale.set(0.52);

    this.earRSprite = new PIXI.Sprite(textures.ear_r);
    this.earRSprite.anchor.set(0.18, 0.92);
    this.earRSprite.position.set(24, -88);
    this.earRSprite.scale.set(0.52);

    this.ahogeMesh = createMeshLayer(textures.ahoge, 4, 6);
    this.ahogeMesh.plane.pivot.set(textures.ahoge.width * 0.42, textures.ahoge.height * 0.92);
    this.ahogeMesh.plane.position.set(4, -162);
    this.ahogeMesh.plane.scale.set(0.34);

    this.headMesh = createMeshLayer(textures.head_open, 8, 8);
    this.headMesh.plane.pivot.set(textures.head_open.width * 0.5, textures.head_open.height * 0.5);
    this.headMesh.plane.position.set(0, -72);
    this.headMesh.plane.scale.set(0.58);

    this.headGroup.addChild(
      this.earLSprite,
      this.earRSprite,
      this.ahogeMesh.plane,
      this.headMesh.plane,
      this.blushOverlay,
    );

    // Floating Gemini crystal star
    this.starSprite = new PIXI.Sprite(textures.star);
    this.starSprite.anchor.set(0.5, 0.5);
    this.starSprite.scale.set(0.34);
    this.starGroup.position.set(-134, -24);
    this.starGroup.addChild(this.starHalo, this.starSprite);

    // Assemble rig hierarchy in exact painter's order
    this.rig.scale.set(RIG_SCALE);
    this.rig.addChild(
      this.tailMesh.plane,
      this.backHairMesh.plane,
      this.bodyMesh.plane,
      this.headGroup,
      this.starGroup,
    );

    this.root.addChild(this.auraLayer, this.rig, this.particleLayer, this.debugLayer);
    this.container.addChild(this.root);
    this.setAnchor(this.anchorX, this.anchorY);
  }

  public static async load(): Promise<LayeredSpriteAvatar> {
    const names = [
      "head_open",
      "head_happy",
      "head_blink",
      "head_talk",
      "head_error",
      "body",
      "back_hair",
      "ear_l",
      "ear_r",
      "ahoge",
      "tail",
      "star",
    ];

    const entries = await Promise.all(
      names.map(async (name) => {
        const tex = await PIXI.Assets.load<PIXI.Texture>(`/avatar/${name}.png`);
        return [name, tex] as const;
      }),
    );

    const textures: Record<string, PIXI.Texture> = {};
    for (const [name, tex] of entries) {
      textures[name] = tex;
    }
    return new LayeredSpriteAvatar(textures);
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
    return [
      {
        x: this.anchorX - 118,
        y: this.anchorY - 148,
        width: 226,
        height: 296,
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

    // 1. Whole-body gentle bob & tactile squash
    const stateJump =
      state === "waiting_approval"
        ? -Math.abs(Math.sin(time * 4.6)) * 6.5
        : state === "success"
          ? -Math.abs(Math.sin(time * 6.2)) * 8.0
          : 0;
    const breathBob = (standard.ParamBreath - 0.5) * 3.2;
    const squash = custom.ParamPetPressure * 0.036;
    const idleLiftY = frame.idleMotion.bodyLiftY;
    const idleScale = 1 + frame.idleMotion.bodyScaleAdd;

    this.root.position.set(
      this.anchorX + standard.ParamBodyAngleX * 0.48,
      this.anchorY + breathBob + stateJump + idleLiftY,
    );
    this.rig.scale.set(
      RIG_SCALE * idleScale * (1 + squash * 0.55),
      RIG_SCALE * idleScale * (1 - squash),
    );

    // 2. Select pixel-aligned expression head texture
    const nextHeadKey = this.selectHeadExpression(frame);
    if (nextHeadKey !== this.activeHeadKey) {
      this.activeHeadKey = nextHeadKey;
      this.headMesh.plane.texture = this.headTextures[nextHeadKey];
    }

    // 3. Head group pivot motion (neck rotation + head-pat pressure sink)
    const headX = standard.ParamAngleX * 0.44;
    const headDropY = standard.ParamAngleY * -0.36 + custom.ParamPetPressure * 9.5;
    const headY = -20 + headDropY;
    const headRot = ((standard.ParamAngleZ * Math.PI) / 180) * 0.65;
    this.headGroup.position.set(headX, headY);
    this.headGroup.rotation = headRot;

    // Keep back_hair crown locked behind the moving/tilting skull so it never peeks out!
    const localHairAnchorY = -126 + custom.ParamPetPressure * 14;
    const hairWorldX = headX - localHairAnchorY * Math.sin(headRot);
    const hairWorldY = headY + localHairAnchorY * Math.cos(headRot);
    this.backHairMesh.plane.position.set(hairWorldX, hairWorldY);
    this.backHairMesh.plane.rotation = headRot * 0.42;

    // 4. Independent spring ears + crown-squish attachment sync!
    // Move ears & ahoge down/sideways WITH the squishing headMesh crown so they never detach.
    const petPress = custom.ParamPetPressure;
    const crownShearX = custom.ParamPetX * (6 + petPress * 9);
    const earSinkY = petPress * 10;
    const earFold = petPress * 0.16;

    this.earLSprite.position.set(-24 + crownShearX * 0.65, -88 + earSinkY);
    this.earRSprite.position.set(24 + crownShearX * 0.65, -88 + earSinkY);
    this.ahogeMesh.plane.position.set(4 + crownShearX * 0.9, -158 + petPress * 13);

    const rotL = clamp(-custom.ParamEarTwitchL * 0.22 - earFold, -0.28, 0.22);
    const rotR = clamp(custom.ParamEarTwitchR * 0.22 + earFold, -0.22, 0.28);
    this.earLSprite.rotation = rotL;
    this.earRSprite.rotation = rotR;
    const earStretchL = 1 + clamp(custom.ParamEarTwitchL, -0.3, 0.6) * 0.07;
    const earStretchR = 1 + clamp(custom.ParamEarTwitchR, -0.3, 0.6) * 0.07;
    this.earLSprite.scale.set(0.52, 0.52 * earStretchL);
    this.earRSprite.scale.set(0.52, 0.52 * earStretchR);

    // 5. Real-time 2.5D vertex mesh deformations (body neck locks smoothly to headX/headDropY!)
    this.deformHeadMesh(frame);
    this.deformAhogeMesh(frame);
    this.deformBackHairMesh(frame);
    this.deformBodyMesh(frame, headX, headDropY, headRot);
    this.deformTailMesh(frame, headX, headDropY);

    // 6. Dynamic cheek squish blush & floating Gemini star following body lean
    this.drawBlushAndAura(frame);
    this.updateFloatingStar(frame, headX, headDropY);

    // 7. Particles & optional debug HitZone rings
    for (const req of frame.particles) {
      this.spawnParticle(req);
    }
    this.updateParticles(dtSec);

    if (this.debugVisible) {
      this.drawDebugZones();
    }
  }

  private selectHeadExpression(
    frame: AvatarParamFrame,
  ): keyof LayeredSpriteAvatar["headTextures"] {
    if (frame.state === "error") return "error";
    if (
      frame.state === "success" ||
      frame.custom.ParamPetPressure > 0.34 ||
      (frame.standard.ParamEyeLOpen < 0.42 && frame.standard.ParamEyeLSmile > 0.48)
    ) {
      return "happy";
    }
    if (frame.standard.ParamEyeLOpen < 0.28) return "blink";
    if (frame.standard.ParamMouthOpenY > 0.2) return "talk";
    return "open";
  }

  /**
   * Live2D-like 2.5D head mesh deformation:
   * - Smooth pseudo-3D face turn toward desktop cursor (inner face shifts inside hair silhouette)
   * - Tactile crown squish directly under petting pressure
   * - Localized left/right cheek squish when poking or dragging cheeks
   */
  private deformHeadMesh(frame: AvatarParamFrame): void {
    const { cols, rows, basePositions, plane } = this.headMesh;
    const posBuf = plane.geometry.getBuffer("aVertexPosition");
    const data = getVertexData(posBuf);
    const { custom, standard } = frame;

    const turnX = standard.ParamAngleX * 0.55 + standard.ParamEyeBallX * 4.5;
    const turnY = -standard.ParamAngleY * 0.4 + standard.ParamEyeBallY * -3.5;
    const petPress = custom.ParamPetPressure;
    const petX = custom.ParamPetX;
    const squishL = custom.ParamCheekSquishL;
    const squishR = custom.ParamCheekSquishR;

    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1);
        const i = (r * cols + c) * 2;
        const bx = basePositions[i];
        const by = basePositions[i + 1];

        // Bell-curve weight centered on the face (eyes/nose/mouth) for 2.5D head turn
        const faceMask =
          Math.exp(-Math.pow((u - 0.5) / 0.34, 2)) *
          Math.exp(-Math.pow((v - 0.6) / 0.34, 2));

        // Crown squish downward when petted on head
        const topMask = Math.max(0, 1 - v * 1.45);
        const crownDrop = topMask * topMask * petPress * 22;
        const crownShear = topMask * petX * (12 + petPress * 16);
        const sideBulge = Math.sin(v * Math.PI) * (u - 0.5) * petPress * 18;

        // Cheek pinch deformation (pushes left/right cheek gently inward & upward)
        const cheekLMask =
          Math.exp(-Math.pow((u - 0.3) / 0.16, 2)) *
          Math.exp(-Math.pow((v - 0.72) / 0.18, 2));
        const cheekRMask =
          Math.exp(-Math.pow((u - 0.7) / 0.16, 2)) *
          Math.exp(-Math.pow((v - 0.72) / 0.18, 2));

        const dx =
          turnX * faceMask +
          crownShear +
          sideBulge +
          cheekLMask * squishL * 18 -
          cheekRMask * squishR * 18;
        const dy =
          turnY * faceMask +
          crownDrop -
          (cheekLMask * squishL + cheekRMask * squishR) * 10;

        data[i] = bx + dx;
        data[i + 1] = by + dy;
      }
    }
    posBuf.update();
  }

  /** Springy curved ahoge bend (root anchored at v = 1, tip whips at v = 0). */
  private deformAhogeMesh(frame: AvatarParamFrame): void {
    const { cols, rows, basePositions, plane } = this.ahogeMesh;
    const posBuf = plane.geometry.getBuffer("aVertexPosition");
    const data = getVertexData(posBuf);
    const bend =
      frame.custom.ParamPetX * 36 +
      Math.sin(frame.time * 3.1) * 10 +
      frame.standard.ParamAngleZ * 1.1;
    const pressDown = frame.custom.ParamPetPressure * 24;

    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      const tipFactor = Math.pow(1 - v, 1.7);
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 2;
        data[i] = basePositions[i] + bend * tipFactor;
        data[i + 1] = basePositions[i + 1] + pressDown * tipFactor;
      }
    }
    posBuf.update();
  }

  /** Flowing quadratic wave back hair physics (anchored to skull crown at v = 0, curls sway freely at v = 1). */
  private deformBackHairMesh(frame: AvatarParamFrame): void {
    const { cols, rows, basePositions, plane, width } = this.backHairMesh;
    const posBuf = plane.geometry.getBuffer("aVertexPosition");
    const data = getVertexData(posBuf);

    const sway =
      frame.standard.ParamHairBack * 34 +
      frame.custom.ParamPetX * 26 +
      frame.standard.ParamBodyAngleX * 2.2 -
      frame.standard.ParamAngleZ * 1.4;
    const flare = (frame.standard.ParamBreath - 0.5) * 12 + frame.custom.ParamPetPressure * 14;
    const halfW = width * 0.5;

    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      const wave = Math.sin(frame.time * 2.2 - v * 2.4) * 10 * v * v;
      // Gently tuck the very top crown edge inward & slightly down under petting so it stays hidden behind front hair
      const crownPinch = v < 0.35 ? 1 - (1 - v / 0.35) * 0.14 : 1;
      const crownDrop = v < 0.3 ? (1 - v / 0.3) * frame.custom.ParamPetPressure * 18 : 0;

      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1);
        const i = (r * cols + c) * 2;
        const pinchedX = halfW + (basePositions[i] - halfW) * crownPinch;
        data[i] = pinchedX + sway * v * v + wave + (u - 0.5) * flare * v;
        data[i + 1] = basePositions[i + 1] + crownDrop + Math.abs(sway) * 0.08 * v * v;
      }
    }
    posBuf.update();
  }

  /**
   * Body mesh deformation with neck & shoulders locked directly to headGroup's movement
   * so the torso leans, compresses, and cushions naturally with the head while boots stay planted.
   */
  private deformBodyMesh(
    frame: AvatarParamFrame,
    headX: number,
    headDropY: number,
    headRot: number,
  ): void {
    const { cols, rows, basePositions, plane } = this.bodyMesh;
    const posBuf = plane.geometry.getBuffer("aVertexPosition");
    const data = getVertexData(posBuf);

    const bodyScale = 0.54;
    // Exact neck displacement in bodyMesh local vertex space so neck never separates from chin!
    const neckDx = headX / bodyScale;
    const neckDy = (headDropY * 0.92) / bodyScale;
    const breath = frame.standard.ParamBreath - 0.5;
    const skirtSway = Math.sin(frame.time * 1.9) * 5.5 + frame.custom.ParamPetX * 14;

    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      // Smooth kinematic falloff: 1.0 at neck (v=0) -> 0.0 at planted boots (v>=0.9)
      const follow = Math.pow(clamp((0.92 - v) / 0.92, 0, 1), 1.35);
      // Mid-torso & skirt band sways gracefully with the lean
      const skirtBand = Math.exp(-Math.pow((v - 0.62) / 0.18, 2));
      const torsoArc = Math.sin(clamp(v / 0.92, 0, 1) * Math.PI);

      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1);
        const i = (r * cols + c) * 2;
        const dx =
          neckDx * follow +
          headRot * 26 * torsoArc +
          skirtSway * skirtBand +
          (u - 0.5) * (breath * 10 + frame.custom.ParamPetPressure * 14) * follow;
        const dy = neckDy * follow - breath * 6.5 * follow;
        data[i] = basePositions[i] + dx;
        data[i + 1] = basePositions[i + 1] + dy;
      }
    }
    posBuf.update();
  }

  /** Fluid S-wave fox/cat tail wagging anchored cleanly behind the leaning torso. */
  private deformTailMesh(frame: AvatarParamFrame, headX: number, headDropY: number): void {
    const { cols, rows, basePositions, plane } = this.tailMesh;
    const posBuf = plane.geometry.getBuffer("aVertexPosition");
    const data = getVertexData(posBuf);
    const wag = frame.custom.ParamTailWag;

    // Follow lower torso lean slightly so tail root stays glued behind the skirt
    this.tailMesh.plane.position.set(-42 + headX * 0.32, 114 + headDropY * 0.25);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1);
        const tip = 1 - u; // 0 at base (right), 1 at fluffy tip (left)
        const i = (r * cols + c) * 2;
        const phaseLag = Math.sin(frame.time * 4.2 - tip * 2.2) * 10 * tip * tip;
        const dy = -wag * 44 * tip * tip + phaseLag;
        const dx = Math.abs(wag) * 14 * tip * tip;
        data[i] = basePositions[i] + dx;
        data[i + 1] = basePositions[i + 1] + dy;
      }
    }
    posBuf.update();
  }

  private drawBlushAndAura(frame: AvatarParamFrame): void {
    // Only add subtle cheek-skin blush during active cheek poke on open/talk faces
    // (head_happy already has full painted anime blush, and keeping radius tight avoids hair bleed!)
    const b = this.blushOverlay;
    b.clear();
    const squishL = frame.custom.ParamCheekSquishL;
    const squishR = frame.custom.ParamCheekSquishR;
    if (this.activeHeadKey !== "happy" && (squishL > 0.05 || squishR > 0.05)) {
      const faceShiftX = frame.standard.ParamAngleX * 0.32;
      const faceShiftY = -frame.standard.ParamAngleY * 0.24;
      if (squishL > 0.05) {
        const alpha = clamp(squishL * 0.34, 0, 0.34);
        b.beginFill(0xff7aa8, alpha * 0.55);
        b.drawEllipse(-38 + faceShiftX, -42 + faceShiftY, 13, 8);
        b.endFill();
        b.beginFill(0xff6b9e, alpha * 0.7);
        b.drawEllipse(-38 + faceShiftX, -42 + faceShiftY, 8, 5);
        b.endFill();
      }
      if (squishR > 0.05) {
        const alpha = clamp(squishR * 0.34, 0, 0.34);
        b.beginFill(0xff7aa8, alpha * 0.55);
        b.drawEllipse(38 + faceShiftX, -42 + faceShiftY, 13, 8);
        b.endFill();
        b.beginFill(0xff6b9e, alpha * 0.7);
        b.drawEllipse(38 + faceShiftX, -42 + faceShiftY, 8, 5);
        b.endFill();
      }
    }

    // Soft multi-ring ambient glow ONLY during active Antigravity states or active petting
    // (keeps idle background 100% transparent without a faint circle edge over dark editors)
    const a = this.auraLayer;
    a.clear();

    let color = 0x9aa4ff;
    let alpha = frame.custom.ParamPetPressure * 0.12;
    let radius = 88;

    if (frame.state === "thinking") {
      color = 0x7dd3fc;
      alpha = 0.14 + Math.sin(frame.time * 4) * 0.04;
      radius = 96 + Math.sin(frame.time * 3) * 4;
    } else if (frame.state === "waiting_approval") {
      color = 0xfbbf24;
      alpha = 0.18 + Math.sin(frame.time * 5.5) * 0.06;
      radius = 100;
    } else if (frame.state === "success") {
      color = 0x34d399;
      alpha = 0.18;
      radius = 102;
    } else if (frame.state === "error") {
      color = 0xfb7185;
      alpha = 0.16;
      radius = 94;
    }

    if (alpha > 0.01) {
      // Soft feathering via 3 concentric rings so there is no hard circular edge
      for (const [scale, mul] of [
        [1.08, 0.28],
        [0.88, 0.42],
        [0.65, 0.55],
      ] as const) {
        a.beginFill(color, alpha * mul);
        a.drawEllipse(0, 4, radius * scale, radius * 1.12 * scale);
        a.endFill();
      }
    }

    a.beginFill(0x1b1736, 0.16);
    a.drawEllipse(0, 140, 48, 9);
    a.endFill();

    // Waiting-approval alert badge above crown
    if (frame.state === "waiting_approval") {
      const bx = 0;
      const by = -134 + Math.sin(frame.time * 6) * 4.5;
      a.lineStyle(2.2, 0x3b3366, 0.95);
      a.beginFill(0xfbbf24);
      a.drawCircle(bx, by, 13);
      a.endFill();
      a.lineStyle(0);
      a.beginFill(0x271e42);
      a.drawRoundedRect(bx - 2, by - 7.5, 4, 9, 2);
      a.drawCircle(bx, by + 5.5, 2.3);
      a.endFill();
    }
  }

  private updateFloatingStar(frame: AvatarParamFrame, headX: number, headDropY: number): void {
    const { state, time, idleMotion } = frame;
    const speed = state === "thinking" ? 5.2 : state === "success" ? 4.0 : 1.9;
    const hoverX =
      -134 + headX * 0.62 + Math.cos(time * speed * 0.75) * 7 + idleMotion.starOffsetX;
    const hoverY =
      -24 + headDropY * 0.55 + Math.sin(time * speed) * 14 + idleMotion.starOffsetY;
    this.starGroup.position.set(hoverX, hoverY);

    // Gentle 3D-like twinkle & rotation (plus playful toss spin during star_juggle!)
    this.starSprite.rotation =
      (state === "thinking" ? time * 2.2 : Math.sin(time * 1.4) * 0.14) + idleMotion.starSpinAdd;
    const pulse =
      (state === "thinking"
        ? 1.1 + Math.sin(time * 6) * 0.09
        : state === "waiting_approval"
          ? 1.14 + Math.sin(time * 7) * 0.1
          : state === "success"
            ? 1.18
            : 1.0 + Math.sin(time * 2.6) * 0.04) + idleMotion.starScaleAdd;
    this.starSprite.scale.set(0.34 * pulse);

    // State-colored luminous aura behind the crystal star
    const h = this.starHalo;
    h.clear();
    let glow = 0x818cf8;
    let tint = 0xffffff;
    if (state === "thinking") {
      glow = 0x38bdf8;
      tint = 0xe0f7ff;
    } else if (state === "waiting_approval") {
      glow = 0xf59e0b;
      tint = 0xfff5cc;
    } else if (state === "success") {
      glow = 0x34d399;
      tint = 0xdffef0;
    } else if (state === "error") {
      glow = 0xf43f5e;
      tint = 0xffdde4;
    }
    this.starSprite.tint = tint;
    h.beginFill(glow, 0.28);
    h.drawCircle(0, 0, 46 * pulse);
    h.endFill();
    h.beginFill(0xffffff, 0.22);
    h.drawCircle(0, 0, 26 * pulse);
    h.endFill();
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
      g.lineStyle(1, 0xffffff, 0.9);
      g.beginFill(col);
      g.moveTo(0, -8);
      g.quadraticCurveTo(1.6, -1.6, 8, 0);
      g.quadraticCurveTo(1.6, 1.6, 0, 8);
      g.quadraticCurveTo(-1.6, 1.6, -8, 0);
      g.quadraticCurveTo(-1.6, -1.6, 0, -8);
      g.closePath();
      g.endFill();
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
      vy: -38 - Math.random() * 28,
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
