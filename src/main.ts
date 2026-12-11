import * as PIXI from "pixi.js";
import "./styles.css";
import { GestureController } from "./pet/gesture";
import { ALL_IDLE_MOTIONS, IDLE_MOTION_LABELS } from "./pet/idleBehaviors";
import { LayeredSpriteAvatar } from "./pet/layeredSpriteAvatar";
import { Live2DModelAdapter } from "./pet/live2dLoader";
import { PettingEngine } from "./pet/pettingEngine";
import { ProceduralGeminiAvatar, type IAvatarRenderer } from "./pet/proceduralAvatar";
import type {
  AntigravityState,
  AppConfig,
  AvatarParamFrame,
  ChatBackend,
  HitRect,
  StateSnapshot,
} from "./pet/types";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiChatService,
  type ChatTurn,
  formatGeminiError,
  normalizeGeminiModel,
} from "./services/geminiClient";
import {
  clearAgyChat,
  getRuntimeInfo,
  isTauriEnvironment,
  onAgyChatChunk,
  onAntigravityState,
  onGlobalCursor,
  onTrayOpenSettings,
  onTrayToggleChat,
  pushLocalState,
  saveConfig,
  sendAgyChat,
  setPointerCapture,
  startWindowDrag,
  stopWindowDrag,
  updateInteractiveRects,
} from "./services/tauriBridge";

const AVATAR_ANCHOR_X = 515;
const AVATAR_ANCHOR_Y = 268;

const STATE_LABELS: Record<AntigravityState, string> = {
  idle: "Virtual Gemini",
  thinking: "Thinking…",
  waiting_approval: "承認待ち",
  success: "完了！",
  error: "エラー",
};

class VirtualGeminiApp {
  private readonly canvas = document.getElementById("pet-canvas") as HTMLCanvasElement;
  private readonly speechBubble = document.getElementById("speech-bubble") as HTMLDivElement;
  private readonly speechStateDot = document.getElementById("speech-state-dot") as HTMLSpanElement;
  private readonly speechStateLabel = document.getElementById("speech-state-label") as HTMLSpanElement;
  private readonly speechContent = document.getElementById("speech-content") as HTMLDivElement;
  private readonly speechCloseBtn = document.getElementById("speech-close-btn") as HTMLButtonElement;

  private readonly chatPanel = document.getElementById("chat-panel") as HTMLDivElement;
  private readonly chatMessages = document.getElementById("chat-messages") as HTMLDivElement;
  private readonly chatForm = document.getElementById("chat-form") as HTMLFormElement;
  private readonly chatInput = document.getElementById("chat-input") as HTMLTextAreaElement;
  private readonly chatSendBtn = document.getElementById("chat-send-btn") as HTMLButtonElement;
  private readonly chatClearBtn = document.getElementById("chat-clear-btn") as HTMLButtonElement;
  private readonly chatCloseBtn = document.getElementById("chat-close-btn") as HTMLButtonElement;
  private readonly apiStatusBadge = document.getElementById("api-status-badge") as HTMLSpanElement;

  private readonly settingsOpenBtn = document.getElementById("settings-open-btn") as HTMLButtonElement;
  private readonly settingsPanel = document.getElementById("settings-panel") as HTMLDivElement;
  private readonly settingsCloseBtn = document.getElementById("settings-close-btn") as HTMLButtonElement;
  private readonly settingsSaveBtn = document.getElementById("settings-save-btn") as HTMLButtonElement;
  private readonly settingsTestBtn = document.getElementById("settings-test-btn") as HTMLButtonElement;
  private readonly settingsIdleBtn = document.getElementById("settings-idle-btn") as HTMLButtonElement;
  private readonly inputChatBackend = document.getElementById("setting-chat-backend") as HTMLSelectElement;
  private readonly fieldAgyModel = document.getElementById("field-agy-model") as HTMLLabelElement;
  private readonly fieldGeminiApiKey = document.getElementById("field-gemini-api-key") as HTMLLabelElement;
  private readonly fieldGeminiModel = document.getElementById("field-gemini-model") as HTMLLabelElement;
  private readonly inputAgyModel = document.getElementById("setting-agy-model") as HTMLInputElement;
  private readonly inputApiKey = document.getElementById("setting-api-key") as HTMLInputElement;
  private readonly inputModel = document.getElementById("setting-model") as HTMLInputElement;
  private readonly inputLive2dPath = document.getElementById("setting-live2d-path") as HTMLInputElement;
  private readonly inputApiPort = document.getElementById("setting-api-port") as HTMLInputElement;
  private readonly inputDebugOverlay = document.getElementById("setting-debug-overlay") as HTMLInputElement;
  private readonly agyCliHint = document.getElementById("agy-cli-hint") as HTMLElement;
  private readonly envKeyHint = document.getElementById("env-key-hint") as HTMLElement;
  private readonly localApiUrlHint = document.getElementById("local-api-url-hint") as HTMLDivElement;

  private readonly debugPanel = document.getElementById("debug-panel") as HTMLDivElement;
  private readonly debugOutput = document.getElementById("debug-output") as HTMLPreElement;

  private readonly pixi: PIXI.Application;
  private readonly petting = new PettingEngine();
  private readonly gemini = new GeminiChatService();
  private readonly gestures: GestureController;

  private avatar: IAvatarRenderer;
  private config: AppConfig = {
    window_x: null,
    window_y: null,
    api_port: 49152,
    chat_backend: "agy_cli",
    agy_model: null,
    gemini_api_key: null,
    gemini_model: DEFAULT_GEMINI_MODEL,
    live2d_model_path: null,
    show_debug_overlay: false,
  };
  private hasAgyCli = false;
  private envHasKey = false;
  private effectiveApiKey: string | null = null;
  private activeApiPort = 49152;
  private chatHistory: ChatTurn[] = [];
  private activeAgyStream: {
    requestId: string;
    accumulated: string;
    onDelta: (accumulated: string) => void;
    onStatus: (label: string) => void;
  } | null = null;

  private isSending = false;
  private speechHideTimer: number | null = null;
  private testCycleIndex = 0;
  private idleCycleIndex = 0;
  private debugFrameCounter = 0;
  private rectsSyncTimer: number | null = null;

  constructor() {
    this.pixi = new PIXI.Application({
      view: this.canvas,
      resizeTo: window,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });

    this.avatar = new ProceduralGeminiAvatar();
    this.avatar.setAnchor(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    this.pixi.stage.addChild(this.avatar.container);

    this.gestures = new GestureController({
      onToggleChat: () => this.toggleChatPanel(),
      onZoneTap: (zone) => {
        if (zone === "star" && this.petting.getAntigravityState() === "idle") {
          this.petting.triggerIdleMotion("star_juggle");
        } else {
          this.petting.triggerZoneReaction(zone);
        }
      },
      onPetStart: (zone, clientX, clientY) => {
        void setPointerCapture(true);
        const { normX, normY } = this.toAvatarNorm(clientX, clientY);
        this.petting.beginPetting(zone, normX, normY);
      },
      onPetMove: (zone, clientX, clientY, dx, dy, dtSec) => {
        const { normX, normY } = this.toAvatarNorm(clientX, clientY);
        this.petting.movePetting(zone, normX, normY, dx, dy, dtSec);
      },
      onPetEnd: () => {
        this.petting.endPetting();
        void setPointerCapture(false);
      },
      onWindowDragStart: () => {
        void startWindowDrag();
      },
      onWindowDragEnd: () => {
        void stopWindowDrag();
        this.scheduleSyncInteractiveRects();
      },
    });

    this.petting.onReaction = (event) => {
      // Only show gentle pet reaction bubbles when Antigravity isn't showing an urgent status
      if (this.petting.getAntigravityState() === "idle" && !this.isSending) {
        this.showSpeechBubble("idle", event.message, 2600);
      }
    };

    this.bindCanvasEvents();
    this.bindUiEvents();
    this.renderChatHistory();
  }

  public async init(): Promise<void> {
    const info = await getRuntimeInfo();
    this.config = {
      ...info.config,
      chat_backend: info.config.chat_backend === "gemini_api" ? "gemini_api" : "agy_cli",
      gemini_model: normalizeGeminiModel(info.config.gemini_model),
    };
    this.hasAgyCli = info.has_agy_cli;
    this.envHasKey = info.has_env_api_key;
    this.effectiveApiKey = info.effective_api_key;
    this.activeApiPort = info.api_port;

    this.gemini.configure(this.effectiveApiKey, this.config.gemini_model);
    this.syncSettingsForm();
    this.applyDebugOverlay(this.config.show_debug_overlay);

    if (this.config.live2d_model_path?.trim()) {
      await this.loadAvatarFromPath(this.config.live2d_model_path.trim());
    } else {
      await this.loadAvatarFromPath(null);
    }

    await onAgyChatChunk((chunk) => {
      const active = this.activeAgyStream;
      if (!active || active.requestId !== chunk.request_id) return;
      if (chunk.status_hint) {
        active.onStatus(chunk.status_hint);
      }
      if (chunk.delta) {
        active.accumulated += chunk.delta;
        active.onDelta(active.accumulated);
      }
    });
    await onAntigravityState((snapshot) => this.handleAntigravityState(snapshot));
    await onGlobalCursor((pos) => {
      const normX = (pos.x - AVATAR_ANCHOR_X) / 260;
      const normY = (pos.y - (AVATAR_ANCHOR_Y - 52)) / 220;
      this.petting.setGazeTarget(normX, normY);
    });
    await onTrayToggleChat(() => this.toggleChatPanel());
    await onTrayOpenSettings(() => this.openSettingsPanel());

    // Start 60fps animation & physics loop
    this.pixi.ticker.add(() => {
      const dtSec = this.pixi.ticker.deltaMS / 1000;
      const frame = this.petting.step(dtSec);
      this.avatar.update(frame, dtSec);
      this.updateDebugPanel(frame);
    });

    this.syncInteractiveRects();
    this.showSpeechBubble(
      "idle",
      "こんにちは！クリックで会話、頭なでなでや右ドラッグ移動もできるよ✦",
      4200,
    );
  }

  private async createDefaultAvatar(): Promise<IAvatarRenderer> {
    try {
      return await LayeredSpriteAvatar.load();
    } catch {
      return new ProceduralGeminiAvatar();
    }
  }

  private async loadAvatarFromPath(path: string | null): Promise<void> {
    const oldAvatar = this.avatar;
    let nextAvatar: IAvatarRenderer;

    if (path && path.trim()) {
      try {
        nextAvatar = await Live2DModelAdapter.tryLoad(path.trim());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showSpeechBubble(
          "error",
          `Live2D読込失敗 (内蔵2.5Dモデルで継続): ${msg}`,
          4500,
        );
        nextAvatar = await this.createDefaultAvatar();
      }
    } else {
      nextAvatar = await this.createDefaultAvatar();
    }

    nextAvatar.setAnchor(AVATAR_ANCHOR_X, AVATAR_ANCHOR_Y);
    nextAvatar.setDebugVisible(this.config.show_debug_overlay);

    this.pixi.stage.removeChild(oldAvatar.container);
    oldAvatar.destroy();

    this.avatar = nextAvatar;
    this.pixi.stage.addChild(this.avatar.container);
    this.scheduleSyncInteractiveRects();
  }

  private bindCanvasEvents(): void {
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    this.canvas.addEventListener("pointerdown", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const zone = this.avatar.hitTest(x, y);
      if (this.gestures.pointerDown(e.button, e.altKey, zone, x, y)) {
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // ignore pointer capture error
        }
      }
    });

    window.addEventListener("pointermove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // Also track eyes in browser preview mode where Rust global-cursor isn't active
      this.petting.setGazeTarget((x - AVATAR_ANCHOR_X) / 260, (y - (AVATAR_ANCHOR_Y - 52)) / 220);

      const zone = this.avatar.hitTest(x, y);
      this.canvas.style.cursor = zone
        ? this.gestures.getMode() === "petting"
          ? "grabbing"
          : "pointer"
        : "default";

      this.gestures.pointerMove(zone, x, y);
    });

    const finishGesture = () => {
      this.gestures.pointerUp();
    };
    window.addEventListener("pointerup", finishGesture);
    window.addEventListener("pointercancel", finishGesture);
    window.addEventListener("blur", finishGesture);
    window.addEventListener("resize", () => this.scheduleSyncInteractiveRects());
  }

  private bindUiEvents(): void {
    this.speechCloseBtn.addEventListener("click", () => this.hideSpeechBubble());
    this.chatCloseBtn.addEventListener("click", () => this.setChatVisible(false));
    this.chatClearBtn.addEventListener("click", () => {
      this.chatHistory = [];
      this.gemini.clearHistory();
      void clearAgyChat();
      this.renderChatHistory();
      this.showSpeechBubble("idle", "会話履歴をリセットしたよ！", 2000);
    });

    this.settingsOpenBtn.addEventListener("click", () => this.openSettingsPanel());
    this.settingsCloseBtn.addEventListener("click", () => this.setSettingsVisible(false));
    this.settingsSaveBtn.addEventListener("click", () => void this.handleSaveSettings());
    this.settingsTestBtn.addEventListener("click", () => void this.handleTestStateCycle());
    this.settingsIdleBtn.addEventListener("click", () => this.handlePreviewIdleMotion());
    this.inputChatBackend.addEventListener("change", () => this.syncBackendFieldVisibility());

    this.chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.chatForm.requestSubmit();
      }
    });

    this.chatForm.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.handleSendChat();
    });
  }

  private async handleSendChat(): Promise<void> {
    if (this.isSending) return;
    const text = this.chatInput.value.trim();
    if (!text) return;

    this.chatInput.value = "";
    this.isSending = true;
    this.chatSendBtn.disabled = true;
    this.apiStatusBadge.textContent = "Thinking…";

    this.appendChatBubble("user", text);
    const assistantBubble = this.appendChatBubble("model", "…");

    this.petting.setAntigravityState("thinking");
    this.showSpeechBubble("thinking", "考え中…", null);

    try {
      let lipPulse = 0;
      const onStreamText = (accumulated: string) => {
        assistantBubble.textContent = accumulated;
        this.speechContent.textContent = accumulated;
        this.scrollChatBottom();
        lipPulse = (lipPulse + 1) % 4;
        this.petting.setSpeechMouth(lipPulse === 0 ? 0.65 : 0.3);
      };

      let finalReply: string;
      if (this.config.chat_backend === "agy_cli" && isTauriEnvironment()) {
        const requestId = `agy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        this.activeAgyStream = {
          requestId,
          accumulated: "",
          onDelta: onStreamText,
          onStatus: (label) => {
            this.apiStatusBadge.textContent = label;
            if (!this.activeAgyStream?.accumulated) {
              assistantBubble.textContent = label;
              this.speechContent.textContent = label;
            }
          },
        };
        try {
          finalReply = await sendAgyChat(requestId, text, this.config.agy_model);
        } finally {
          this.activeAgyStream = null;
        }
      } else {
        finalReply = await this.gemini.sendMessageStream(text, (accumulated) => {
          onStreamText(accumulated);
        });
      }

      this.chatHistory.push({ role: "user", text });
      this.chatHistory.push({ role: "model", text: finalReply });
      if (this.chatHistory.length > 24) {
        this.chatHistory = this.chatHistory.slice(-24);
      }

      assistantBubble.textContent = finalReply;
      this.petting.setSpeechMouth(0);
      this.petting.setAntigravityState("success");
      this.showSpeechBubble("success", finalReply, 7000);
      window.setTimeout(() => {
        if (!this.isSending && this.petting.getAntigravityState() === "success") {
          this.petting.setAntigravityState("idle");
        }
      }, 1800);
    } catch (err) {
      const message = formatGeminiError(err);
      assistantBubble.className = "chat-msg error";
      assistantBubble.textContent = message;
      this.petting.setSpeechMouth(0);
      this.petting.setAntigravityState("error");
      this.showSpeechBubble("error", message, 6000);
    } finally {
      this.isSending = false;
      this.chatSendBtn.disabled = false;
      this.updateApiStatusBadge();
      this.scrollChatBottom();
      this.scheduleSyncInteractiveRects();
    }
  }

  private handleAntigravityState(snapshot: StateSnapshot): void {
    // Ignore background hook updates while actively streaming a direct chat reply
    if (this.isSending) return;
    this.petting.setAntigravityState(snapshot.state);

    if (snapshot.message) {
      this.showSpeechBubble(snapshot.state, snapshot.message, snapshot.duration_ms);
    } else if (snapshot.state === "idle") {
      this.hideSpeechBubble();
    } else {
      const defaultMsg: Record<AntigravityState, string> = {
        idle: "",
        thinking: "Antigravity が思考中…",
        waiting_approval: "承認を待っているよ！確認してね✦",
        success: "タスクが完了したよ！おつかれさま✦",
        error: "エラーが発生したみたい…確認してみて！",
      };
      this.showSpeechBubble(snapshot.state, defaultMsg[snapshot.state], snapshot.duration_ms);
    }
  }

  private handlePreviewIdleMotion(): void {
    const motion = ALL_IDLE_MOTIONS[this.idleCycleIndex % ALL_IDLE_MOTIONS.length];
    this.idleCycleIndex += 1;
    this.petting.setAntigravityState("idle");
    this.petting.triggerIdleMotion(motion);
    this.showSpeechBubble("idle", `待機モーション: ${IDLE_MOTION_LABELS[motion]}`, 2400);
  }

  private async handleTestStateCycle(): Promise<void> {
    const sequence: Array<{ state: AntigravityState; msg: string; dur: number | null }> = [
      { state: "thinking", msg: "Antigravity がコードを解析中…", dur: 4000 },
      { state: "waiting_approval", msg: "コマンド実行の承認待ちだよ！", dur: 5000 },
      { state: "success", msg: "テスト全件パス！おつかれさま✦", dur: 3500 },
      { state: "error", msg: "ビルドエラーを検知しました…！", dur: 3500 },
      { state: "idle", msg: "待機状態に戻ったよ♪", dur: 2000 },
    ];
    const next = sequence[this.testCycleIndex % sequence.length];
    this.testCycleIndex += 1;

    const snap = await pushLocalState(next.state, next.msg, next.dur);
    // In plain browser preview mode without Tauri event emit, reflect directly
    if (!("__TAURI_INTERNALS__" in window)) {
      this.handleAntigravityState(snap);
    }
  }

  private async handleSaveSettings(): Promise<void> {
    const prevLive2dPath = this.config.live2d_model_path ?? "";
    const prevAgyModel = this.config.agy_model ?? "";
    const parsedPort = Number.parseInt(this.inputApiPort.value, 10);
    const selectedBackend: ChatBackend =
      this.inputChatBackend.value === "gemini_api" ? "gemini_api" : "agy_cli";
    const updated: AppConfig = {
      ...this.config,
      chat_backend: selectedBackend,
      agy_model: this.inputAgyModel.value.trim() || null,
      gemini_api_key: this.inputApiKey.value.trim() || null,
      gemini_model: normalizeGeminiModel(this.inputModel.value),
      live2d_model_path: this.inputLive2dPath.value.trim() || null,
      api_port: Number.isFinite(parsedPort) && parsedPort >= 1024 ? parsedPort : 49152,
      show_debug_overlay: this.inputDebugOverlay.checked,
    };

    this.config = await saveConfig(updated);
    const info = await getRuntimeInfo();
    this.hasAgyCli = info.has_agy_cli;
    this.effectiveApiKey = info.effective_api_key;
    this.gemini.configure(this.effectiveApiKey, this.config.gemini_model);
    if ((this.config.agy_model ?? "") !== prevAgyModel) {
      await clearAgyChat();
    }
    this.updateApiStatusBadge();
    this.applyDebugOverlay(this.config.show_debug_overlay);

    if ((this.config.live2d_model_path ?? "") !== prevLive2dPath) {
      await this.loadAvatarFromPath(this.config.live2d_model_path);
    }

    this.setSettingsVisible(false);
    this.showSpeechBubble("success", "設定を保存したよ✦", 2400);
  }

  private updateApiStatusBadge(): void {
    if (this.config.chat_backend === "agy_cli" && isTauriEnvironment()) {
      this.apiStatusBadge.textContent = this.hasAgyCli ? "agy" : "No agy";
    } else {
      this.apiStatusBadge.textContent = this.gemini.hasApiKey() ? "Ready" : "No Key";
    }
  }

  private syncBackendFieldVisibility(): void {
    const isAgy = this.inputChatBackend.value === "agy_cli";
    this.fieldAgyModel.classList.toggle("hidden", !isAgy);
    this.fieldGeminiApiKey.classList.toggle("hidden", isAgy);
    this.fieldGeminiModel.classList.toggle("hidden", isAgy);
    this.scheduleSyncInteractiveRects();
  }

  private syncSettingsForm(): void {
    this.inputChatBackend.value = this.config.chat_backend || "agy_cli";
    this.inputAgyModel.value = this.config.agy_model ?? "";
    this.inputApiKey.value = this.config.gemini_api_key ?? "";
    this.inputModel.value = normalizeGeminiModel(this.config.gemini_model);
    this.inputLive2dPath.value = this.config.live2d_model_path ?? "";
    this.inputApiPort.value = String(this.config.api_port || 49152);
    this.inputDebugOverlay.checked = Boolean(this.config.show_debug_overlay);
    this.agyCliHint.textContent = this.hasAgyCli ? "(agy 検出済)" : "(agy 未検出)";
    this.envKeyHint.textContent = this.envHasKey ? "(環境変数 GEMINI_API_KEY 検出済)" : "";
    this.localApiUrlHint.innerHTML = `Local API: <code>http://127.0.0.1:${this.activeApiPort}/state</code> / <code>ws://127.0.0.1:${this.activeApiPort}/ws</code>`;
    this.syncBackendFieldVisibility();
    this.updateApiStatusBadge();
  }

  private applyDebugOverlay(visible: boolean): void {
    this.avatar.setDebugVisible(visible);
    this.debugPanel.classList.toggle("hidden", !visible);
  }

  private updateDebugPanel(frame: AvatarParamFrame): void {
    if (!this.config.show_debug_overlay) return;
    this.debugFrameCounter += 1;
    if (this.debugFrameCounter % 4 !== 0) return;

    const bridge = this.avatar.getBridgeStatus();
    const c = frame.custom;
    const s = frame.standard;
    this.debugOutput.textContent = [
      `Renderer: ${bridge.renderer}`,
      `State: ${frame.state} | Idle: ${frame.idleMotion.activeMotion ?? "-"}`,
      `Zone: ${frame.activeZone ?? "-"} | Fallback: ${bridge.usedFallback ? "ON" : "DIRECT"}`,
      `ParamPetX:        ${c.ParamPetX.toFixed(2)}`,
      `ParamPetY:        ${c.ParamPetY.toFixed(2)}`,
      `ParamPetPressure: ${c.ParamPetPressure.toFixed(2)}`,
      `ParamMood:        ${c.ParamMood.toFixed(2)}`,
      `ParamEarL/R:      ${c.ParamEarTwitchL.toFixed(2)} / ${c.ParamEarTwitchR.toFixed(2)}`,
      `ParamTailWag:     ${c.ParamTailWag.toFixed(2)}`,
      `Angle X/Y/Z:      ${s.ParamAngleX.toFixed(1)} / ${s.ParamAngleY.toFixed(1)} / ${s.ParamAngleZ.toFixed(1)}`,
      `EyeOpen L/R:      ${s.ParamEyeLOpen.toFixed(2)} / ${s.ParamEyeROpen.toFixed(2)}`,
      `BodyAngleX:       ${s.ParamBodyAngleX.toFixed(1)}`,
    ].join("\n");
  }

  private toggleChatPanel(): void {
    const isHidden = this.chatPanel.classList.contains("hidden");
    this.setChatVisible(isHidden);
  }

  private setChatVisible(visible: boolean): void {
    this.chatPanel.classList.toggle("hidden", !visible);
    if (visible) {
      this.setSettingsVisible(false);
      window.setTimeout(() => this.chatInput.focus(), 30);
    }
    this.scheduleSyncInteractiveRects();
  }

  private openSettingsPanel(): void {
    this.syncSettingsForm();
    this.setSettingsVisible(true);
  }

  private setSettingsVisible(visible: boolean): void {
    this.settingsPanel.classList.toggle("hidden", !visible);
    if (visible) {
      this.chatPanel.classList.add("hidden");
    }
    this.scheduleSyncInteractiveRects();
  }

  private showSpeechBubble(
    state: AntigravityState,
    text: string,
    durationMs: number | null,
  ): void {
    if (this.speechHideTimer !== null) {
      window.clearTimeout(this.speechHideTimer);
      this.speechHideTimer = null;
    }

    this.speechStateDot.className = `state-dot state-${state}`;
    this.speechStateLabel.textContent = STATE_LABELS[state];
    this.speechContent.textContent = text;
    this.speechBubble.classList.remove("hidden");
    this.scheduleSyncInteractiveRects();

    if (durationMs && durationMs > 0) {
      this.speechHideTimer = window.setTimeout(() => {
        this.hideSpeechBubble();
      }, durationMs);
    }
  }

  private hideSpeechBubble(): void {
    if (this.speechHideTimer !== null) {
      window.clearTimeout(this.speechHideTimer);
      this.speechHideTimer = null;
    }
    this.speechBubble.classList.add("hidden");
    this.scheduleSyncInteractiveRects();
  }

  private renderChatHistory(): void {
    this.chatMessages.innerHTML = "";
    const history = this.chatHistory;
    if (history.length === 0) {
      const empty = document.createElement("div");
      empty.className = "chat-empty";
      empty.textContent =
        "Virtual Gemini に何でも話しかけてね✦\n作業中のちょっとした質問や雑談にすぐ答えるよ！";
      this.chatMessages.appendChild(empty);
      return;
    }
    for (const turn of history) {
      this.appendChatBubble(turn.role, turn.text);
    }
  }

  private appendChatBubble(kind: "user" | "model" | "error", text: string): HTMLDivElement {
    const empty = this.chatMessages.querySelector(".chat-empty");
    if (empty) empty.remove();

    const el = document.createElement("div");
    el.className = `chat-msg ${kind}`;
    el.textContent = text;
    this.chatMessages.appendChild(el);
    this.scrollChatBottom();
    return el;
  }

  private scrollChatBottom(): void {
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  private toAvatarNorm(clientX: number, clientY: number): { normX: number; normY: number } {
    return {
      normX: (clientX - AVATAR_ANCHOR_X) / 85,
      normY: (clientY - (AVATAR_ANCHOR_Y - 58)) / 85,
    };
  }

  private scheduleSyncInteractiveRects(): void {
    if (this.rectsSyncTimer !== null) {
      window.clearTimeout(this.rectsSyncTimer);
    }
    this.rectsSyncTimer = window.setTimeout(() => {
      this.rectsSyncTimer = null;
      this.syncInteractiveRects();
    }, 24);
  }

  /**
   * Computes exact interactive DOM + avatar bounding rects and sends them to Rust
   * so all transparent empty space around the mascot remains 100% click-through.
   */
  private syncInteractiveRects(): void {
    const rects: HitRect[] = [...this.avatar.getInteractiveRects()];
    const overlays: HTMLElement[] = [this.speechBubble, this.chatPanel, this.settingsPanel];

    for (const el of overlays) {
      if (!el.classList.contains("hidden")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          rects.push({
            x: r.left,
            y: r.top,
            width: r.width,
            height: r.height,
          });
        }
      }
    }

    void updateInteractiveRects(rects);
  }
}

const app = new VirtualGeminiApp();
void app.init();
