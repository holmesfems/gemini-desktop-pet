import type { HitZone } from "./types";

export type GestureMode =
  | "none"
  | "pending_left"
  | "petting"
  | "cheek_drag"
  | "tail_drag"
  | "window_drag";

export interface GestureCallbacks {
  onToggleChat: () => void;
  onZoneTap: (zone: HitZone) => void;
  onPetStart: (zone: HitZone, clientX: number, clientY: number) => void;
  onPetMove: (zone: HitZone, clientX: number, clientY: number, dx: number, dy: number, dtSec: number) => void;
  onPetEnd: () => void;
  onWindowDragStart: () => void;
  onWindowDragEnd: () => void;
}

const DRAG_THRESHOLD_PX = 6;
const SHORT_CLICK_MAX_MS = 260;

/**
 * Cleanly disambiguates mascot gestures:
 * - Right-drag or Alt+Left-drag -> Desktop window move
 * - Left drag on head/ears -> Tactile head-patting ("なでなで")
 * - Left click/drag on cheek/tail -> Body-part specific reactions
 * - Short left click on head/body -> Toggle Gemini quick-chat UI
 */
export class GestureController {
  private mode: GestureMode = "none";
  private downZone: HitZone | null = null;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;
  private downTime = 0;
  private lastMoveTime = 0;
  private readonly callbacks: GestureCallbacks;

  constructor(callbacks: GestureCallbacks) {
    this.callbacks = callbacks;
  }

  public getMode(): GestureMode {
    return this.mode;
  }

  public pointerDown(
    button: number,
    altKey: boolean,
    zone: HitZone | null,
    clientX: number,
    clientY: number,
    nowMs = performance.now(),
  ): boolean {
    if (!zone) return false;

    this.downZone = zone;
    this.downX = clientX;
    this.downY = clientY;
    this.lastX = clientX;
    this.lastY = clientY;
    this.downTime = nowMs;
    this.lastMoveTime = nowMs;

    // Right click (button 2) or Alt + Left click initiates desktop window dragging
    if (button === 2 || (button === 0 && altKey)) {
      this.mode = "window_drag";
      this.callbacks.onWindowDragStart();
      return true;
    }

    if (button === 0) {
      this.mode = "pending_left";
      return true;
    }

    return false;
  }

  public pointerMove(
    currentZone: HitZone | null,
    clientX: number,
    clientY: number,
    nowMs = performance.now(),
  ): void {
    if (this.mode === "none" || this.mode === "window_drag") return;

    const dx = clientX - this.lastX;
    const dy = clientY - this.lastY;
    const distFromStart = Math.hypot(clientX - this.downX, clientY - this.downY);
    const dtSec = Math.max((nowMs - this.lastMoveTime) / 1000, 0.004);

    if (this.mode === "pending_left" && distFromStart >= DRAG_THRESHOLD_PX) {
      const zone = this.downZone ?? currentZone ?? "head";
      if (zone === "cheek_l" || zone === "cheek_r") {
        this.mode = "cheek_drag";
        this.callbacks.onPetStart(zone, clientX, clientY);
      } else if (zone === "tail") {
        this.mode = "tail_drag";
        this.callbacks.onPetStart(zone, clientX, clientY);
      } else {
        // Head, ears, or general body drag promotes cleanly into head/body petting
        this.mode = "petting";
        const petZone: HitZone =
          zone === "ear_l" || zone === "ear_r" || zone === "head" ? zone : "head";
        this.callbacks.onPetStart(petZone, clientX, clientY);
      }
    }

    if (this.mode === "petting" || this.mode === "cheek_drag" || this.mode === "tail_drag") {
      const effectiveZone: HitZone =
        this.mode === "cheek_drag"
          ? this.downZone === "cheek_l" || this.downZone === "cheek_r"
            ? this.downZone
            : "cheek_r"
          : this.mode === "tail_drag"
            ? "tail"
            : currentZone === "ear_l" || currentZone === "ear_r" || currentZone === "head"
              ? currentZone
              : "head";
      this.callbacks.onPetMove(effectiveZone, clientX, clientY, dx, dy, dtSec);
    }

    this.lastX = clientX;
    this.lastY = clientY;
    this.lastMoveTime = nowMs;
  }

  public pointerUp(nowMs = performance.now()): void {
    if (this.mode === "none") return;

    const prevMode = this.mode;
    const zone = this.downZone;
    const elapsed = nowMs - this.downTime;

    this.mode = "none";
    this.downZone = null;

    if (prevMode === "window_drag") {
      this.callbacks.onWindowDragEnd();
      return;
    }

    if (prevMode === "petting" || prevMode === "cheek_drag" || prevMode === "tail_drag") {
      this.callbacks.onPetEnd();
      return;
    }

    if (prevMode === "pending_left" && elapsed <= SHORT_CLICK_MAX_MS && zone) {
      if (zone === "cheek_l" || zone === "cheek_r" || zone === "tail" || zone === "ear_l" || zone === "ear_r" || zone === "star") {
        this.callbacks.onZoneTap(zone);
      } else {
        // Short left click on head/body toggles Gemini quick-chat UI
        this.callbacks.onToggleChat();
      }
    }
  }
}
