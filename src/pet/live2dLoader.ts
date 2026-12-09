import * as PIXI from "pixi.js";
import { applyFrameToLive2DCore, type Live2DCoreModelLike } from "./parameterBridge";
import type { IAvatarRenderer } from "./proceduralAvatar";
import type { AvatarParamFrame, HitRect, HitZone } from "./types";

declare global {
  interface Window {
    Live2DCubismCore?: unknown;
    PIXI?: typeof PIXI;
  }
}

interface Live2DModelLike extends PIXI.Container {
  internalModel?: {
    coreModel?: Live2DCoreModelLike;
    hitAreas?: Record<string, { name?: string }>;
  };
  hitTest?: (x: number, y: number) => string[];
  width: number;
  height: number;
  anchor?: { set: (x: number, y: number) => void };
}

/**
 * Maps standard or custom Live2D HitArea names (e.g., `HitAreaHead`, `EarL`, `Cheek`, `Tail`)
 * to Virtual Gemini's unified HitZone taxonomy, with geometric fallback for generic models
 * that only expose `Head` and `Body`.
 */
export function resolveLive2DHitZone(
  hitAreaNames: string[],
  localNormX: number,
  localNormY: number,
): HitZone | null {
  const lower = hitAreaNames.map((s) => s.toLowerCase());

  if (lower.some((n) => n.includes("ear_l") || n.includes("earl") || n.includes("leftear"))) {
    return "ear_l";
  }
  if (lower.some((n) => n.includes("ear_r") || n.includes("earr") || n.includes("rightear"))) {
    return "ear_r";
  }
  if (lower.some((n) => n.includes("ear"))) {
    return localNormX < 0 ? "ear_l" : "ear_r";
  }
  if (lower.some((n) => n.includes("cheek"))) {
    return localNormX < 0 ? "cheek_l" : "cheek_r";
  }
  if (lower.some((n) => n.includes("tail"))) {
    return "tail";
  }
  if (lower.some((n) => n.includes("head") || n.includes("face"))) {
    if (localNormY < -0.58 && Math.abs(localNormX) > 0.28) {
      return localNormX < 0 ? "ear_l" : "ear_r";
    }
    if (localNormY > -0.25 && localNormY < 0.08 && Math.abs(localNormX) > 0.25) {
      return localNormX < 0 ? "cheek_l" : "cheek_r";
    }
    return "head";
  }
  if (lower.some((n) => n.includes("body"))) {
    return "body";
  }

  // Fallback geometric hit zones within model bounding box (-1..1)
  if (Math.abs(localNormX) <= 1 && Math.abs(localNormY) <= 1) {
    if (localNormY < -0.55 && Math.abs(localNormX) > 0.26) {
      return localNormX < 0 ? "ear_l" : "ear_r";
    }
    if (localNormY < -0.1) {
      if (localNormY > -0.32 && Math.abs(localNormX) > 0.26) {
        return localNormX < 0 ? "cheek_l" : "cheek_r";
      }
      return "head";
    }
    if (localNormX < -0.52 && localNormY > 0.25) {
      return "tail";
    }
    return "body";
  }
  return null;
}

/**
 * Ensures `window.Live2DCubismCore` is loaded if the user placed
 * `live2dcubismcore.min.js` inside `public/live2d/`.
 */
async function ensureCubismCoreLoaded(): Promise<boolean> {
  if (window.Live2DCubismCore) return true;

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-virtual-gemini-cubism="true"]',
    );
    if (existing) {
      resolve(Boolean(window.Live2DCubismCore));
      return;
    }

    const script = document.createElement("script");
    script.src = "/live2d/live2dcubismcore.min.js";
    script.async = true;
    script.dataset.virtualGeminiCubism = "true";
    script.onload = () => resolve(Boolean(window.Live2DCubismCore));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

/**
 * Wraps an external Cubism 4 `.model3.json` Live2D model behind the exact same
 * IAvatarRenderer interface & Custom->Standard Parameter Bridge.
 */
export class Live2DModelAdapter implements IAvatarRenderer {
  public readonly container = new PIXI.Container();
  public readonly name: string;

  private readonly model: Live2DModelLike;
  private anchorX = 480;
  private anchorY = 275;
  private lastBridge = {
    renderer: "Live2D Cubism 4",
    customSupported: [] as string[],
    usedFallback: true,
  };

  private constructor(model: Live2DModelLike, modelUrl: string) {
    this.model = model;
    this.name = `Live2D (${modelUrl.split("/").pop() ?? "model3.json"})`;
    this.container.addChild(model);
    this.fitModelScale();
    this.setAnchor(this.anchorX, this.anchorY);
  }

  public static async tryLoad(modelUrl: string): Promise<Live2DModelAdapter> {
    const hasCore = await ensureCubismCoreLoaded();
    if (!hasCore) {
      throw new Error(
        "Live2D Cubism Core (public/live2d/live2dcubismcore.min.js) が見つかりません。",
      );
    }

    // Expose PIXI globally as required by pixi-live2d-display
    window.PIXI = PIXI;

    // Optional runtime dependency: load pixi-live2d-display/cubism4 if installed
    const modName = "pixi-live2d-display/cubism4";
    const live2dModule = (await import(/* @vite-ignore */ modName)) as {
      Live2DModel?: { from: (url: string, opts?: Record<string, unknown>) => Promise<Live2DModelLike> };
    };
    if (!live2dModule?.Live2DModel) {
      throw new Error("pixi-live2d-display パッケージがインストールされていません。");
    }

    const model = await live2dModule.Live2DModel.from(modelUrl, {
      autoInteract: false,
      autoUpdate: true,
    });
    return new Live2DModelAdapter(model, modelUrl);
  }

  private fitModelScale(): void {
    const targetHeight = 295;
    if (this.model.height > 0) {
      const scale = targetHeight / this.model.height;
      this.model.scale.set(scale);
    }
    this.model.anchor?.set(0.5, 0.5);
  }

  public setAnchor(x: number, y: number): void {
    this.anchorX = x;
    this.anchorY = y;
    this.model.position.set(x, y);
  }

  public update(frame: AvatarParamFrame, _dtSec: number): void {
    const core = this.model.internalModel?.coreModel;
    if (core) {
      const info = applyFrameToLive2DCore(core, frame);
      this.lastBridge = {
        renderer: this.name,
        customSupported: info.customSupported,
        usedFallback: info.usedFallback,
      };
    }
  }

  public hitTest(x: number, y: number): HitZone | null {
    const bounds = this.model.getBounds();
    if (
      x < bounds.x ||
      x > bounds.x + bounds.width ||
      y < bounds.y ||
      y > bounds.y + bounds.height
    ) {
      return null;
    }

    const normX = ((x - (bounds.x + bounds.width / 2)) / (bounds.width / 2)) || 0;
    const normY = ((y - (bounds.y + bounds.height / 2)) / (bounds.height / 2)) || 0;
    const hitAreas = this.model.hitTest ? this.model.hitTest(x, y) : [];
    return resolveLive2DHitZone(hitAreas, normX, normY);
  }

  public getInteractiveRects(): HitRect[] {
    const b = this.model.getBounds();
    return [{ x: b.x, y: b.y, width: b.width, height: b.height }];
  }

  public setDebugVisible(_visible: boolean): void {
    // Debug parameter values are shown in the HUD overlay.
  }

  public getBridgeStatus(): {
    renderer: string;
    customSupported: string[];
    usedFallback: boolean;
  } {
    return this.lastBridge;
  }

  public destroy(): void {
    this.container.destroy({ children: true });
  }
}
