import * as PIXI from "pixi.js";
import "./promo.css";
import { LayeredSpriteAvatar } from "../pet/layeredSpriteAvatar";
import { PettingEngine } from "../pet/pettingEngine";
import type { AntigravityState } from "../pet/types";

export const PROMO_DURATION_SEC = 19.5;
const AVATAR_X = 1055;
const AVATAR_Y = 452;
const AVATAR_SCALE = 1.46;

declare global {
  interface Window {
    __PROMO__?: {
      ready: boolean;
      durationSec: number;
      stepTo: (targetSec: number) => void;
    };
  }
}

const STATE_LABELS: Record<AntigravityState, string> = {
  idle: "Virtual Gemini",
  thinking: "Thinking…",
  waiting_approval: "承認待ち",
  success: "完了！",
  error: "エラー",
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function easeInOut(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

class PromoDirector {
  private readonly canvas = document.getElementById("promo-canvas") as HTMLCanvasElement;
  private readonly ideWindow = document.getElementById("ide-window") as HTMLDivElement;
  private readonly ideTerminal = document.getElementById("ide-terminal") as HTMLDivElement;
  private readonly termBody = document.getElementById("term-body") as HTMLPreElement;
  private readonly promoChat = document.getElementById("promo-chat") as HTMLDivElement;
  private readonly chatPill = document.getElementById("chat-pill") as HTMLSpanElement;
  private readonly chatMsgs = document.getElementById("chat-msgs") as HTMLDivElement;
  private readonly chatInputBox = document.getElementById("chat-input-box") as HTMLDivElement;
  private readonly endCard = document.getElementById("end-card") as HTMLDivElement;
  private readonly bubble = document.getElementById("promo-bubble") as HTMLDivElement;
  private readonly bubbleDot = document.getElementById("bubble-dot") as HTMLSpanElement;
  private readonly bubbleLabel = document.getElementById("bubble-label") as HTMLSpanElement;
  private readonly bubbleText = document.getElementById("bubble-text") as HTMLDivElement;
  private readonly captionWrap = document.getElementById("caption-wrap") as HTMLDivElement;
  private readonly captionKicker = document.getElementById("caption-kicker") as HTMLDivElement;
  private readonly captionMain = document.getElementById("caption-main") as HTMLDivElement;
  private readonly progressFill = document.getElementById("progress-fill") as HTMLDivElement;
  private readonly cursorEl = document.getElementById("promo-cursor") as HTMLDivElement;
  private readonly rippleEl = document.getElementById("click-ripple") as HTMLDivElement;

  private readonly pixi: PIXI.Application;
  private readonly petting = new PettingEngine();
  private readonly avatarWrapper = new PIXI.Container();
  private avatar!: LayeredSpriteAvatar;

  private simTime = 0;
  private lastCursorX = 760;
  private lastCursorY = 380;
  private fired = new Set<string>();

  constructor() {
    this.pixi = new PIXI.Application({
      view: this.canvas,
      width: 1280,
      height: 720,
      backgroundAlpha: 0,
      antialias: true,
      autoStart: false,
      resolution: 1,
    });
    this.pixi.stage.addChild(this.avatarWrapper);
  }

  public async init(): Promise<void> {
    this.avatar = await LayeredSpriteAvatar.load();
    this.avatar.setAnchor(0, 0);
    this.avatarWrapper.addChild(this.avatar.container);
    this.avatarWrapper.position.set(AVATAR_X, AVATAR_Y);
    this.avatarWrapper.scale.set(AVATAR_SCALE);

    // Pre-warm first frame
    this.stepTo(0);

    window.__PROMO__ = {
      ready: true,
      durationSec: PROMO_DURATION_SEC,
      stepTo: (targetSec: number) => this.stepTo(targetSec),
    };

    // If opened manually in browser with ?play=1, play in real time for live preview!
    if (new URLSearchParams(window.location.search).get("play") === "1") {
      let t = 0;
      const tick = () => {
        t += 1 / 30;
        if (t > PROMO_DURATION_SEC) t = 0;
        this.stepTo(t);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  private once(key: string, cond: boolean, fn: () => void): void {
    if (cond && !this.fired.has(key)) {
      this.fired.add(key);
      fn();
    }
  }

  public stepTo(targetSec: number): void {
    const subDt = 1 / 60;
    if (targetSec === 0 && this.simTime === 0) {
      this.applyChoreography(0, subDt);
      const frame = this.petting.step(subDt);
      this.avatar.update(frame, subDt);
      this.pixi.render();
      return;
    }

    while (this.simTime < targetSec - 1e-4) {
      const dt = Math.min(subDt, targetSec - this.simTime);
      this.simTime += dt;
      this.applyChoreography(this.simTime, dt);
      const frame = this.petting.step(dt);
      this.avatar.update(frame, dt);
    }
    this.pixi.render();
  }

  private setBubble(state: AntigravityState, text: string | null): void {
    if (!text) {
      this.bubble.classList.add("hidden");
      return;
    }
    this.bubble.classList.remove("hidden");
    this.bubbleDot.className = `b-dot state-${state}`;
    this.bubbleLabel.textContent = STATE_LABELS[state];
    this.bubbleText.textContent = text;
  }

  private setCaption(kicker: string, main: string, visible = true): void {
    this.captionWrap.classList.toggle("hidden", !visible);
    this.captionKicker.textContent = kicker;
    this.captionMain.textContent = main;
  }

  private setCursor(x: number, y: number, visible: boolean): void {
    this.cursorEl.classList.toggle("hidden", !visible);
    this.cursorEl.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    this.lastCursorX = x;
    this.lastCursorY = y;
  }

  private setRipple(x: number, y: number, progress: number | null): void {
    if (progress === null || progress < 0 || progress > 1) {
      this.rippleEl.classList.add("hidden");
      return;
    }
    this.rippleEl.classList.remove("hidden");
    const s = 0.45 + progress * 1.15;
    this.rippleEl.style.left = `${x}px`;
    this.rippleEl.style.top = `${y}px`;
    this.rippleEl.style.transform = `scale(${s.toFixed(2)})`;
    this.rippleEl.style.opacity = `${(1 - progress).toFixed(2)}`;
  }

  private applyChoreography(t: number, dt: number): void {
    this.progressFill.style.width = `${Math.min(100, (t / PROMO_DURATION_SEC) * 100).toFixed(2)}%`;

    // Entrance pop animation in first 0.55s
    if (t < 0.55) {
      const p = easeInOut(t / 0.55);
      const overshoot = p < 0.8 ? lerp(0.55, 1.06, p / 0.8) : lerp(1.06, 1.0, (p - 0.8) / 0.2);
      this.avatarWrapper.scale.set(AVATAR_SCALE * overshoot);
      this.avatarWrapper.alpha = Math.min(1, t / 0.25);
    } else {
      this.avatarWrapper.scale.set(AVATAR_SCALE);
      this.avatarWrapper.alpha = 1;
    }

    // --- SCENE 0: HOOK (0.0 - 2.8s) ---
    if (t < 2.8) {
      this.ideWindow.classList.remove("dimmed");
      this.ideTerminal.classList.remove("highlight");
      this.promoChat.classList.add("hidden");
      this.endCard.classList.add("hidden");
      this.setCursor(740, 340, false);
      this.setRipple(0, 0, null);
      this.setCaption(
        "✦ VIRTUAL GEMINI  ·  TAURI v2 + 2.5D RIG",
        "デスクトップの隅に住む AI 相棒、作った",
      );
      this.once("hook_peek", t >= 0.45, () => {
        this.petting.triggerIdleMotion("peek_user");
      });
      if (t >= 0.55) {
        this.setBubble("idle", "こんにちは！デスクトップの隅でお手伝いするよ✦");
      } else {
        this.setBubble("idle", null);
      }
      this.petting.setGazeTarget(-0.35 + Math.sin(t * 1.6) * 0.2, -0.05);
      return;
    }

    // --- SCENE 1: TACTILE PETTING & CHEEK SQUISH (2.8 - 7.2s) ---
    if (t < 7.2) {
      this.promoChat.classList.add("hidden");
      this.endCard.classList.add("hidden");
      this.setCaption(
        "✦ FEATURE 01  ·  2.5D MESH & SPRING PHYSICS",
        "なでまわし特化のバネ物理 ＆ むにゅっと変形",
      );

      const headCenterX = AVATAR_X;
      const headCenterY = AVATAR_Y - 122;

      if (t < 3.12) {
        const p = easeInOut((t - 2.8) / 0.32);
        const cx = lerp(760, headCenterX - 30, p);
        const cy = lerp(320, headCenterY, p);
        this.setCursor(cx, cy, true);
        this.setRipple(0, 0, null);
        this.petting.setGazeTarget((cx - AVATAR_X) / 280, (cy - (AVATAR_Y - 70)) / 220);
      } else if (t < 5.65) {
        // Smooth rhythmic back-and-forth head petting!
        const pt = t - 3.12;
        const cx = headCenterX + Math.sin(pt * 6.8) * 58;
        const cy = headCenterY + Math.cos(pt * 13.6) * 7;
        const dx = cx - this.lastCursorX;
        const dy = cy - this.lastCursorY;
        const normX = (cx - headCenterX) / 70;
        const normY = (cy - headCenterY) / 70;

        this.once("pet_begin", true, () => {
          this.petting.beginPetting("head", normX, normY);
        });
        this.petting.movePetting("head", normX, normY, dx, dy, dt);
        this.setCursor(cx, cy, true);
        this.setRipple(0, 0, null);

        if (t >= 3.65) {
          this.setBubble("idle", "ん〜っ…なでなで最高…✦");
        }
      } else if (t < 5.95) {
        this.once("pet_end", true, () => this.petting.endPetting());
        const p = easeInOut((t - 5.65) / 0.3);
        const cx = lerp(headCenterX + 20, AVATAR_X + 46, p);
        const cy = lerp(headCenterY, AVATAR_Y - 48, p);
        this.setCursor(cx, cy, true);
        this.setRipple(0, 0, null);
      } else {
        // Cheek poke & gentle squish!
        const cheekX = AVATAR_X + 46;
        const cheekY = AVATAR_Y - 48;
        this.once("cheek_poke", true, () => {
          this.petting.triggerZoneReaction("cheek_r", "cheek_squish");
          this.petting.beginPetting("cheek_r", 0.5, 0.1);
        });
        this.once("cheek_end", t >= 6.8, () => {
          this.petting.endPetting();
        });
        const jiggle = t < 6.8 ? Math.sin((t - 5.95) * 14) * 5 : 0;
        this.setCursor(cheekX + jiggle, cheekY, true);
        this.setRipple(cheekX, cheekY, (t - 5.95) / 0.45);
        this.setBubble("idle", "むにゅっ…ほっぺやわらかい？");
      }
      return;
    }

    // --- SCENE 2: ONE-CLICK GEMINI STREAMING CHAT (7.2 - 11.6s) ---
    if (t < 11.6) {
      this.once("s2_cleanup", true, () => this.petting.endPetting());
      this.endCard.classList.add("hidden");
      this.setCaption(
        "✦ FEATURE 02  ·  @google/genai STREAMING",
        "ワンクリックで Gemini に即相談（リップシンク連動）",
      );

      const bodyX = AVATAR_X;
      const bodyY = AVATAR_Y + 35;

      if (t < 7.5) {
        const p = easeInOut((t - 7.2) / 0.3);
        this.setCursor(lerp(AVATAR_X + 46, bodyX, p), lerp(AVATAR_Y - 48, bodyY, p), true);
        this.setRipple(0, 0, null);
        this.promoChat.classList.add("hidden");
      } else {
        this.setCursor(bodyX, bodyY, t < 8.1);
        this.setRipple(bodyX, bodyY, (t - 7.5) / 0.4);
        this.promoChat.classList.remove("hidden");

        const userPrompt = "Rustの非同期テストがハングしないコツは？";
        const aiReply =
          "tokio::test と空きポート 127.0.0.1:0 を使い、タイムアウトを設定すると安定して速く回るよ✦";

        if (t < 9.1) {
          // Typing user question cleanly into input box
          const typedCount = Math.floor(
            Math.max(0, Math.min(1, (t - 7.75) / 1.2)) * userPrompt.length,
          );
          this.chatInputBox.textContent = userPrompt.slice(0, typedCount) + (typedCount < userPrompt.length ? "▌" : "");
          this.chatPill.textContent = "Ready";
          this.chatMsgs.innerHTML = "";
          this.setBubble("idle", "何でも聞いてね✦");
        } else if (t < 9.75) {
          // Pressed Enter -> Thinking state!
          this.once("s2_think", true, () => this.petting.setAntigravityState("thinking"));
          this.chatInputBox.textContent = "";
          this.chatPill.textContent = "Thinking…";
          this.chatMsgs.innerHTML = `<div class="p-msg user">${userPrompt}</div><div class="p-msg model">考え中…</div>`;
          this.setBubble("thinking", "考え中…");
        } else {
          // Streaming response with live lip-sync!
          const sp = Math.min(1, (t - 9.75) / 1.35);
          const chars = Math.max(1, Math.floor(sp * aiReply.length));
          const partial = aiReply.slice(0, chars);
          this.chatMsgs.innerHTML = `<div class="p-msg user">${userPrompt}</div><div class="p-msg model">${partial}</div>`;

          if (sp < 1) {
            this.petting.setAntigravityState("idle");
            this.petting.setSpeechMouth(Math.sin(t * 26) > -0.15 ? 0.55 : 0.12);
            this.chatPill.textContent = "Streaming…";
            this.setBubble("idle", partial);
          } else {
            this.once("s2_done", true, () => {
              this.petting.setSpeechMouth(0);
              this.petting.setAntigravityState("success");
            });
            this.chatPill.textContent = "Ready";
            this.setBubble("success", aiReply);
          }
        }
      }
      return;
    }

    // --- SCENE 3: ANTIGRAVITY LOCAL API STATE MACHINE (11.6 - 16.4s) ---
    if (t < 16.4) {
      this.promoChat.classList.add("hidden");
      this.endCard.classList.add("hidden");
      this.setCursor(0, 0, false);
      this.setRipple(0, 0, null);
      this.ideTerminal.classList.add("highlight");
      this.setCaption(
        "✦ FEATURE 03  ·  LOCAL HTTP / WEBSOCKET API",
        "Antigravity の状態にリアルタイム連動（POST /state）",
      );

      if (t < 12.9) {
        this.once("s3_think", true, () => this.petting.setAntigravityState("thinking"));
        this.termBody.textContent =
          `POST http://127.0.0.1:49152/state\n` +
          `{ "state": "thinking", "message": "テストを実行中…", "duration_ms": 5000 }\n` +
          `→ 200 OK  [WS broadcast synced]`;
        this.setBubble("thinking", "テストを実行中…");
      } else if (t < 14.1) {
        this.once("s3_wait", true, () => this.petting.setAntigravityState("waiting_approval"));
        this.termBody.textContent =
          `POST http://127.0.0.1:49152/state\n` +
          `{ "state": "waiting_approval", "message": "コマンド承認待ちだよ！" }\n` +
          `→ 200 OK  [Attention alert active]`;
        this.setBubble("waiting_approval", "コマンド承認待ちだよ！確認してね✦");
      } else if (t < 15.1) {
        this.once("s3_err", true, () => this.petting.setAntigravityState("error"));
        this.termBody.textContent =
          `POST http://127.0.0.1:49152/state\n` +
          `{ "state": "error", "message": "ビルドエラー検知…！" }\n` +
          `→ 200 OK  [Error reaction triggered]`;
        this.setBubble("error", "ビルドエラー検知…！確認してみて！");
      } else {
        this.once("s3_ok", true, () => this.petting.setAntigravityState("success"));
        this.termBody.textContent =
          `POST http://127.0.0.1:49152/state\n` +
          `{ "state": "success", "message": "テスト全件パス！おつかれさま✦" }\n` +
          `→ 200 OK  [Auto-revert timer armed]`;
        this.setBubble("success", "テスト全件パス！おつかれさま✦");
      }
      return;
    }

    // --- SCENE 4: STAR JUGGLE IDLE MOTION + END CARD (16.4 - 19.5s) ---
    this.promoChat.classList.add("hidden");
    this.ideTerminal.classList.remove("highlight");
    this.setCursor(0, 0, false);
    this.setRipple(0, 0, null);
    this.once("s4_juggle", true, () => {
      this.petting.setAntigravityState("idle");
      this.petting.triggerIdleMotion("star_juggle");
    });

    if (t < 17.35) {
      this.ideWindow.classList.remove("dimmed");
      this.endCard.classList.add("hidden");
      this.setBubble("idle", "待機モーションも6種類あるよ✦");
      this.setCaption(
        "✦ BONUS  ·  6 AMBIENT IDLE MOTIONS",
        "スター遊び・うとうと居眠り・首かしげ等 6種搭載",
      );
    } else {
      this.ideWindow.classList.add("dimmed");
      this.endCard.classList.remove("hidden");
      this.setBubble("idle", "デスクトップの隅で待ってるね✦");
      this.setCaption("", "", false);
    }
  }
}

const director = new PromoDirector();
void director.init();
