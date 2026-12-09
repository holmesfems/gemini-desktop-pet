use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, PhysicalPosition, Position, WebviewWindow};

/// A logical-pixel rectangle inside the main transparent window that should capture cursor input.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl HitRect {
    pub fn contains(&self, px: f64, py: f64, padding: f64) -> bool {
        px >= self.x - padding
            && px <= self.x + self.width + padding
            && py >= self.y - padding
            && py <= self.y + self.height + padding
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct GlobalCursorPayload {
    /// Cursor X in window-local logical pixels (may be negative or > window width).
    pub x: f64,
    /// Cursor Y in window-local logical pixels.
    pub y: f64,
    /// True when the cursor is currently over any interactive rect.
    pub interactive: bool,
}

#[derive(Debug, Clone, Copy)]
struct DragAnchor {
    start_cursor_x: f64,
    start_cursor_y: f64,
    start_win_x: i32,
    start_win_y: i32,
}

#[derive(Default)]
struct TrackerInner {
    rects: Vec<HitRect>,
    /// True while petting drag or UI interaction is actively held.
    pointer_capture: bool,
    /// Active desktop window drag anchor (right-drag or Alt+drag).
    window_drag: Option<DragAnchor>,
}

#[derive(Clone, Default)]
pub struct CursorTracker {
    inner: Arc<Mutex<TrackerInner>>,
}

impl CursorTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update_rects(&self, rects: Vec<HitRect>) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.rects = rects;
        }
    }

    pub fn set_pointer_capture(&self, active: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.pointer_capture = active;
        }
    }

    pub fn start_window_drag(&self, window: &WebviewWindow) -> Result<(), String> {
        let cursor = window
            .cursor_position()
            .map_err(|e| format!("cursor_position failed: {e}"))?;
        let win_pos = window
            .outer_position()
            .map_err(|e| format!("outer_position failed: {e}"))?;

        if let Ok(mut guard) = self.inner.lock() {
            guard.window_drag = Some(DragAnchor {
                start_cursor_x: cursor.x,
                start_cursor_y: cursor.y,
                start_win_x: win_pos.x,
                start_win_y: win_pos.y,
            });
            guard.pointer_capture = true;
        }
        let _ = window.set_ignore_cursor_events(false);
        Ok(())
    }

    pub fn stop_window_drag(&self) -> bool {
        if let Ok(mut guard) = self.inner.lock() {
            let was_dragging = guard.window_drag.take().is_some();
            if was_dragging {
                guard.pointer_capture = false;
            }
            return was_dragging;
        }
        false
    }

    /// Spawns a lightweight background loop (~50Hz) that:
    /// 1. Toggles `set_ignore_cursor_events` dynamically when the cursor enters/leaves registered HitRects.
    /// 2. Drives jitter-free window movement during right-click drag.
    /// 3. Emits throttled `global-cursor` coordinates so the mascot's eyes track the mouse even when click-through is enabled.
    pub fn spawn(self, window: WebviewWindow) {
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(20));
            let mut last_ignore: Option<bool> = None;
            let mut last_emitted: Option<(f64, f64)> = None;
            let mut tick_count: u64 = 0;

            loop {
                interval.tick().await;
                tick_count = tick_count.wrapping_add(1);

                let Ok(cursor) = window.cursor_position() else {
                    continue;
                };
                let Ok(win_pos) = window.outer_position() else {
                    continue;
                };
                let scale = window.scale_factor().unwrap_or(1.0).max(0.5);

                let local_x = (cursor.x - win_pos.x as f64) / scale;
                let local_y = (cursor.y - win_pos.y as f64) / scale;

                let (should_ignore, drag_target, is_interactive) = {
                    let Ok(guard) = self.inner.lock() else {
                        continue;
                    };

                    if let Some(anchor) = guard.window_drag {
                        let nx = anchor.start_win_x + (cursor.x - anchor.start_cursor_x).round() as i32;
                        let ny = anchor.start_win_y + (cursor.y - anchor.start_cursor_y).round() as i32;
                        (false, Some((nx, ny)), true)
                    } else {
                        let pad = if last_ignore == Some(false) { 4.0 } else { 0.0 };
                        let hit = guard.rects.iter().any(|r| r.contains(local_x, local_y, pad));
                        let interactive = guard.pointer_capture || hit;
                        (!interactive, None, interactive)
                    }
                };

                if let Some((nx, ny)) = drag_target {
                    let _ = window.set_position(Position::Physical(PhysicalPosition::new(nx, ny)));
                }

                if last_ignore != Some(should_ignore) {
                    if window.set_ignore_cursor_events(should_ignore).is_ok() {
                        last_ignore = Some(should_ignore);
                    }
                }

                // Emit cursor coordinates at ~25Hz when cursor moved at least 1.5px for eye tracking.
                if tick_count % 2 == 0 {
                    let moved = match last_emitted {
                        None => true,
                        Some((px, py)) => (px - local_x).abs() >= 1.5 || (py - local_y).abs() >= 1.5,
                    };
                    if moved {
                        last_emitted = Some((local_x, local_y));
                        let _ = window.emit(
                            "global-cursor",
                            GlobalCursorPayload {
                                x: local_x,
                                y: local_y,
                                interactive: is_interactive,
                            },
                        );
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_rect_contains_with_padding() {
        let rect = HitRect {
            x: 100.0,
            y: 50.0,
            width: 200.0,
            height: 300.0,
        };
        assert!(rect.contains(150.0, 200.0, 0.0));
        assert!(!rect.contains(98.0, 200.0, 0.0));
        assert!(rect.contains(98.0, 200.0, 4.0));
        assert!(!rect.contains(305.0, 200.0, 4.0));
    }
}
