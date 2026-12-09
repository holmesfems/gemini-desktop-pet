import { describe, expect, it, vi } from "vitest";
import { GestureController } from "../gesture";
import { ALL_IDLE_MOTIONS, IdleMotionDirector } from "../idleBehaviors";
import { resolveLive2DHitZone } from "../live2dLoader";
import { applyFrameToLive2DCore, type Live2DCoreModelLike } from "../parameterBridge";
import { PettingEngine } from "../pettingEngine";

describe("GestureController", () => {
  it("toggles chat on short left click on head/body", () => {
    const onToggleChat = vi.fn();
    const onZoneTap = vi.fn();
    const gc = new GestureController({
      onToggleChat,
      onZoneTap,
      onPetStart: vi.fn(),
      onPetMove: vi.fn(),
      onPetEnd: vi.fn(),
      onWindowDragStart: vi.fn(),
      onWindowDragEnd: vi.fn(),
    });

    gc.pointerDown(0, false, "body", 500, 320, 100);
    gc.pointerUp(210);

    expect(onToggleChat).toHaveBeenCalledTimes(1);
    expect(onZoneTap).not.toHaveBeenCalled();
  });

  it("dispatches part-specific tap on cheek and tail", () => {
    const onToggleChat = vi.fn();
    const onZoneTap = vi.fn();
    const gc = new GestureController({
      onToggleChat,
      onZoneTap,
      onPetStart: vi.fn(),
      onPetMove: vi.fn(),
      onPetEnd: vi.fn(),
      onWindowDragStart: vi.fn(),
      onWindowDragEnd: vi.fn(),
    });

    gc.pointerDown(0, false, "cheek_l", 480, 260, 100);
    gc.pointerUp(180);
    gc.pointerDown(0, false, "tail", 440, 360, 300);
    gc.pointerUp(390);

    expect(onToggleChat).not.toHaveBeenCalled();
    expect(onZoneTap).toHaveBeenNthCalledWith(1, "cheek_l");
    expect(onZoneTap).toHaveBeenNthCalledWith(2, "tail");
  });

  it("promotes left drag on head/ear into petting mode", () => {
    const onPetStart = vi.fn();
    const onPetMove = vi.fn();
    const onPetEnd = vi.fn();
    const onToggleChat = vi.fn();
    const gc = new GestureController({
      onToggleChat,
      onZoneTap: vi.fn(),
      onPetStart,
      onPetMove,
      onPetEnd,
      onWindowDragStart: vi.fn(),
      onWindowDragEnd: vi.fn(),
    });

    gc.pointerDown(0, false, "head", 500, 220, 0);
    gc.pointerMove("head", 518, 222, 20);
    gc.pointerMove("ear_r", 540, 210, 40);
    gc.pointerUp(60);

    expect(onToggleChat).not.toHaveBeenCalled();
    expect(onPetStart).toHaveBeenCalledWith("head", 518, 222);
    expect(onPetMove).toHaveBeenCalledTimes(2);
    expect(onPetEnd).toHaveBeenCalledTimes(1);
  });

  it("starts desktop window drag on right-click or Alt+Left-click", () => {
    const onWindowDragStart = vi.fn();
    const onWindowDragEnd = vi.fn();
    const gc = new GestureController({
      onToggleChat: vi.fn(),
      onZoneTap: vi.fn(),
      onPetStart: vi.fn(),
      onPetMove: vi.fn(),
      onPetEnd: vi.fn(),
      onWindowDragStart,
      onWindowDragEnd,
    });

    gc.pointerDown(2, false, "body", 500, 300, 0);
    expect(gc.getMode()).toBe("window_drag");
    gc.pointerUp(100);

    gc.pointerDown(0, true, "head", 500, 220, 200);
    expect(gc.getMode()).toBe("window_drag");
    gc.pointerUp(300);

    expect(onWindowDragStart).toHaveBeenCalledTimes(2);
    expect(onWindowDragEnd).toHaveBeenCalledTimes(2);
  });
});

describe("PettingEngine & Live2D Parameter Bridge", () => {
  it("builds pressure and mood smoothly during rhythmic petting and maps fallback params", () => {
    const engine = new PettingEngine();
    const initial = engine.step(0.016);
    const initialMood = initial.custom.ParamMood;

    engine.beginPetting("head", 0, 0);
    for (let i = 0; i < 30; i++) {
      const dir = i % 6 < 3 ? 1 : -1;
      engine.movePetting("head", dir * 0.5, -0.1, dir * 10, 0, 0.016);
      engine.step(0.016);
    }

    const active = engine.step(0.016);
    expect(active.custom.ParamPetPressure).toBeGreaterThan(0.3);
    expect(active.custom.ParamMood).toBeGreaterThan(initialMood);
    expect(engine.getStrokeReversals()).toBeGreaterThan(0);

    // Fallback model without custom parameters receives standard Cubism 4 angles & eye smile
    const written: Record<string, number> = {};
    const fallbackCore: Live2DCoreModelLike = {
      getParameterIndex: () => -1,
      setParameterValueById: (id, value) => {
        written[id] = value;
      },
    };

    const res = applyFrameToLive2DCore(fallbackCore, active);
    expect(res.usedFallback).toBe(true);
    expect(res.customSupported).toHaveLength(0);
    expect(written.ParamAngleY).toBeLessThan(0);
    expect(written.ParamEyeLSmile).toBeGreaterThan(0.2);
    expect(written.ParamCheek).toBeGreaterThan(0.2);
  });

  it("writes custom parameters directly when supported by a custom Live2D model", () => {
    const engine = new PettingEngine();
    engine.beginPetting("ear_l", -0.6, -0.3);
    engine.movePetting("ear_l", -0.5, -0.3, -12, 0, 0.016);
    const frame = engine.step(0.016);

    const written: Record<string, number> = {};
    const customIds = new Set(["ParamPetX", "ParamPetY", "ParamPetPressure", "ParamMood"]);
    const customCore: Live2DCoreModelLike = {
      getParameterIndex: (id) => (customIds.has(id) ? 1 : -1),
      setParameterValueById: (id, value) => {
        written[id] = value;
      },
    };

    const res = applyFrameToLive2DCore(customCore, frame);
    expect(res.usedFallback).toBe(false);
    expect(res.customSupported).toEqual([
      "ParamPetX",
      "ParamPetY",
      "ParamPetPressure",
      "ParamMood",
    ]);
    expect(written.ParamPetPressure).toBeCloseTo(frame.custom.ParamPetPressure, 5);
  });

  it("resolves Live2D HitArea names and geometric sub-zones", () => {
    expect(resolveLive2DHitZone(["HitAreaEarL"], -0.4, -0.8)).toBe("ear_l");
    expect(resolveLive2DHitZone(["HitAreaCheek"], 0.35, -0.1)).toBe("cheek_r");
    expect(resolveLive2DHitZone(["HitAreaTail"], -0.6, 0.5)).toBe("tail");
    // Generic model with only "Head" auto-splits ears and cheeks
    expect(resolveLive2DHitZone(["Head"], -0.45, -0.7)).toBe("ear_l");
    expect(resolveLive2DHitZone(["Head"], 0.35, -0.1)).toBe("cheek_r");
    expect(resolveLive2DHitZone(["Head"], 0, -0.4)).toBe("head");
  });
});

describe("IdleMotionDirector", () => {
  it("plays all 6 signature idle motions smoothly and cancels immediately on interaction", () => {
    const director = new IdleMotionDirector();

    for (const motion of ALL_IDLE_MOTIONS) {
      director.trigger(motion);
      expect(director.getActiveMotion()).toBe(motion);
      const mid = director.step(0.9, true);
      expect(mid.activeMotion).toBe(motion);
    }

    // Cancels cleanly when petting or non-idle state begins
    director.trigger("star_juggle");
    const playing = director.step(0.6, true);
    expect(playing.starOffsetY).toBeLessThan(0);

    const cancelled = director.step(0.016, false);
    expect(cancelled.activeMotion).toBeNull();
    expect(director.getActiveMotion()).toBeNull();
  });

  it("auto-triggers an ambient idle motion during quiet idle periods", () => {
    const engine = new PettingEngine();
    let sawMotion: string | null = null;
    for (let i = 0; i < 400; i++) {
      const frame = engine.step(0.03);
      if (frame.idleMotion.activeMotion) {
        sawMotion = frame.idleMotion.activeMotion;
        break;
      }
    }
    expect(sawMotion).not.toBeNull();
  });
});
