pub mod config;
pub mod cursor_tracker;
pub mod state_server;

use config::AppConfig;
use cursor_tracker::{CursorTracker, HitRect};
use serde::Serialize;
use state_server::{spawn_local_server, StateHub, StateSnapshot, StateUpdateRequest};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, Position, State, WebviewWindow,
};

struct AppRuntime {
    config_path: PathBuf,
    config: Mutex<AppConfig>,
    tracker: CursorTracker,
    hub: StateHub,
}

#[derive(Debug, Clone, Serialize)]
struct RuntimeInfo {
    api_port: u16,
    has_env_api_key: bool,
    effective_api_key: Option<String>,
    config: AppConfig,
}

#[tauri::command]
async fn get_runtime_info(runtime: State<'_, Arc<AppRuntime>>) -> Result<RuntimeInfo, String> {
    let cfg = runtime
        .config
        .lock()
        .map_err(|_| "config lock poisoned".to_string())?
        .clone();
    let port = runtime.hub.bound_port().await;
    Ok(RuntimeInfo {
        api_port: if port > 0 { port } else { cfg.effective_port() },
        has_env_api_key: AppConfig::has_env_api_key(),
        effective_api_key: cfg.effective_api_key(),
        config: cfg,
    })
}

#[tauri::command]
fn save_config(
    new_config: AppConfig,
    runtime: State<'_, Arc<AppRuntime>>,
) -> Result<AppConfig, String> {
    let mut guard = runtime
        .config
        .lock()
        .map_err(|_| "config lock poisoned".to_string())?;
    // Preserve persisted window coordinates if the settings payload omits them.
    let mut merged = new_config;
    if merged.window_x.is_none() {
        merged.window_x = guard.window_x;
    }
    if merged.window_y.is_none() {
        merged.window_y = guard.window_y;
    }
    merged.save_to_path(&runtime.config_path)?;
    *guard = merged.clone();
    Ok(merged)
}

#[tauri::command]
fn update_interactive_rects(rects: Vec<HitRect>, runtime: State<'_, Arc<AppRuntime>>) {
    runtime.tracker.update_rects(rects);
}

#[tauri::command]
fn set_pointer_capture(active: bool, runtime: State<'_, Arc<AppRuntime>>) {
    runtime.tracker.set_pointer_capture(active);
}

#[tauri::command]
fn start_window_drag(
    window: WebviewWindow,
    runtime: State<'_, Arc<AppRuntime>>,
) -> Result<(), String> {
    runtime.tracker.start_window_drag(&window)
}

#[tauri::command]
fn stop_window_drag(
    window: WebviewWindow,
    runtime: State<'_, Arc<AppRuntime>>,
) -> Result<(), String> {
    if runtime.tracker.stop_window_drag() {
        if let Ok(pos) = window.outer_position() {
            if let Ok(mut guard) = runtime.config.lock() {
                guard.window_x = Some(pos.x);
                guard.window_y = Some(pos.y);
                let _ = guard.save_to_path(&runtime.config_path);
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn reset_window_position(
    window: WebviewWindow,
    runtime: State<'_, Arc<AppRuntime>>,
) -> Result<(), String> {
    position_bottom_right(&window);
    if let Ok(pos) = window.outer_position() {
        if let Ok(mut guard) = runtime.config.lock() {
            guard.window_x = Some(pos.x);
            guard.window_y = Some(pos.y);
            let _ = guard.save_to_path(&runtime.config_path);
        }
    }
    Ok(())
}

#[tauri::command]
async fn push_local_state(
    req: StateUpdateRequest,
    runtime: State<'_, Arc<AppRuntime>>,
) -> Result<StateSnapshot, String> {
    Ok(runtime.hub.apply_update(req).await)
}

#[tauri::command]
async fn get_current_state(runtime: State<'_, Arc<AppRuntime>>) -> Result<StateSnapshot, String> {
    Ok(runtime.hub.current().await)
}

fn position_bottom_right(window: &WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    if let Some(m) = monitor {
        let work = m.work_area();
        let win_size = window.outer_size().unwrap_or(tauri::PhysicalSize::new(660, 470));
        let margin = 12_i32;
        let x = work.position.x + work.size.width as i32 - win_size.width as i32 - margin;
        let y = work.position.y + work.size.height as i32 - win_size.height as i32 - margin;
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    }
}

fn restore_or_default_position(window: &WebviewWindow, cfg: &AppConfig) {
    if let (Some(x), Some(y)) = (cfg.window_x, cfg.window_y) {
        // Basic sanity clamp so a disconnected monitor doesn't strand the mascot off-screen.
        let clamped_x = x.clamp(-200, 7680);
        let clamped_y = y.clamp(-100, 4320);
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(
            clamped_x, clamped_y,
        )));
    } else {
        position_bottom_right(window);
    }
}

fn setup_tray(app: &AppHandle, runtime: Arc<AppRuntime>) -> tauri::Result<()> {
    let toggle_chat = MenuItemBuilder::with_id("toggle_chat", "Gemini チャットを開く / 閉じる").build(app)?;
    let open_settings = MenuItemBuilder::with_id("open_settings", "設定・Live2Dデバッグ").build(app)?;
    let reset_pos = MenuItemBuilder::with_id("reset_pos", "位置を右下にリセット").build(app)?;
    let show_hide = MenuItemBuilder::with_id("show_hide", "表示 / 非表示").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "終了").build(app)?;

    let menu = MenuBuilder::new(app)
        .items(&[&toggle_chat, &open_settings, &reset_pos, &show_hide, &quit])
        .build()?;

    let mut builder = TrayIconBuilder::new()
        .tooltip("Virtual Gemini - Desktop Mascot")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "toggle_chat" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.emit("tray-toggle-chat", ());
                }
            }
            "open_settings" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.emit("tray-open-settings", ());
                }
            }
            "reset_pos" => {
                if let Some(w) = app.get_webview_window("main") {
                    position_bottom_right(&w);
                    if let Ok(pos) = w.outer_position() {
                        if let Ok(mut guard) = runtime.config.lock() {
                            guard.window_x = Some(pos.x);
                            guard.window_y = Some(pos.y);
                            let _ = guard.save_to_path(&runtime.config_path);
                        }
                    }
                }
            }
            "show_hide" => {
                if let Some(w) = app.get_webview_window("main") {
                    if w.is_visible().unwrap_or(true) {
                        let _ = w.hide();
                    } else {
                        let _ = w.show();
                    }
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.emit("tray-toggle-chat", ());
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _ = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config_path = config_dir.join("config.json");
            let loaded_config = AppConfig::load_from_path(&config_path);
            let preferred_port = loaded_config.effective_port();

            let app_handle = app.handle().clone();
            let hub = StateHub::new(Some(Arc::new(move |snapshot: &StateSnapshot| {
                let _ = app_handle.emit("antigravity-state", snapshot);
            })));

            let tracker = CursorTracker::new();
            let runtime = Arc::new(AppRuntime {
                config_path,
                config: Mutex::new(loaded_config.clone()),
                tracker: tracker.clone(),
                hub: hub.clone(),
            });

            app.manage(runtime.clone());

            if let Some(window) = app.get_webview_window("main") {
                restore_or_default_position(&window, &loaded_config);
                // Start with click-through disabled until frontend reports exact mascot HitRects.
                let _ = window.set_ignore_cursor_events(false);
                tracker.spawn(window);
            }

            let hub_for_server = hub.clone();
            tauri::async_runtime::spawn(async move {
                match spawn_local_server(hub_for_server, preferred_port).await {
                    Ok(addr) => {
                        println!("[Virtual Gemini] Local Antigravity API listening on http://{addr}");
                    }
                    Err(err) => {
                        eprintln!("[Virtual Gemini] Failed to start local API server: {err}");
                    }
                }
            });

            let _ = setup_tray(app.handle(), runtime);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            save_config,
            update_interactive_rects,
            set_pointer_capture,
            start_window_drag,
            stop_window_drag,
            reset_window_position,
            push_local_state,
            get_current_state
        ])
        .run(tauri::generate_context!())
        .expect("error while running Virtual Gemini");
}
