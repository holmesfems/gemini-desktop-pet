import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { AntigravityState, AppConfig, HitRect, RuntimeInfo, StateSnapshot } from "../pet/types";

export interface GlobalCursorEvent {
  x: number;
  y: number;
  interactive: boolean;
}

const LOCAL_STORAGE_KEY = "virtual-gemini-config-v1";

export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function defaultBrowserConfig(): AppConfig {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      return {
        window_x: null,
        window_y: null,
        api_port: 49152,
        gemini_api_key: null,
        gemini_model: "gemini-2.5-flash",
        live2d_model_path: null,
        show_debug_overlay: false,
        ...JSON.parse(raw),
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    window_x: null,
    window_y: null,
    api_port: 49152,
    gemini_api_key: null,
    gemini_model: "gemini-2.5-flash",
    live2d_model_path: null,
    show_debug_overlay: false,
  };
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  if (isTauriEnvironment()) {
    return invoke<RuntimeInfo>("get_runtime_info");
  }
  const cfg = defaultBrowserConfig();
  const viteKey = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined)?.trim() || null;
  return {
    api_port: cfg.api_port,
    has_env_api_key: Boolean(viteKey),
    effective_api_key: cfg.gemini_api_key?.trim() || viteKey,
    config: cfg,
  };
}

export async function saveConfig(config: AppConfig): Promise<AppConfig> {
  if (isTauriEnvironment()) {
    return invoke<AppConfig>("save_config", { newConfig: config });
  }
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
  return config;
}

export async function updateInteractiveRects(rects: HitRect[]): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("update_interactive_rects", { rects });
}

export async function setPointerCapture(active: boolean): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("set_pointer_capture", { active });
}

export async function startWindowDrag(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("start_window_drag");
}

export async function stopWindowDrag(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("stop_window_drag");
}

export async function pushLocalState(
  state: AntigravityState,
  message?: string | null,
  durationMs?: number | null,
): Promise<StateSnapshot> {
  if (isTauriEnvironment()) {
    return invoke<StateSnapshot>("push_local_state", {
      req: {
        state,
        message: message ?? null,
        duration_ms: durationMs ?? null,
      },
    });
  }
  return {
    state,
    message: message ?? null,
    duration_ms: durationMs ?? null,
    updated_at_ms: Date.now(),
  };
}

export async function onAntigravityState(
  handler: (snapshot: StateSnapshot) => void,
): Promise<UnlistenFn> {
  if (!isTauriEnvironment()) return () => {};
  return listen<StateSnapshot>("antigravity-state", (e) => handler(e.payload));
}

export async function onGlobalCursor(
  handler: (payload: GlobalCursorEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriEnvironment()) return () => {};
  return listen<GlobalCursorEvent>("global-cursor", (e) => handler(e.payload));
}

export async function onTrayToggleChat(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriEnvironment()) return () => {};
  return listen("tray-toggle-chat", () => handler());
}

export async function onTrayOpenSettings(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriEnvironment()) return () => {};
  return listen("tray-open-settings", () => handler());
}
