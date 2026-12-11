use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

pub const DEFAULT_API_PORT: u16 = 49152;
pub const DEFAULT_CHAT_BACKEND: &str = "agy_cli";
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-3.5-flash-lite";

pub fn normalize_chat_backend(raw: &str) -> String {
    match raw.trim() {
        "gemini_api" => "gemini_api".to_string(),
        _ => DEFAULT_CHAT_BACKEND.to_string(),
    }
}

pub fn normalize_gemini_model(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "gemini-2.5-flash"
        || trimmed == "models/gemini-2.5-flash"
    {
        DEFAULT_GEMINI_MODEL.to_string()
    } else {
        trimmed.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    pub window_x: Option<i32>,
    pub window_y: Option<i32>,
    pub api_port: u16,
    pub chat_backend: String,
    pub agy_model: Option<String>,
    pub gemini_api_key: Option<String>,
    pub gemini_model: String,
    pub live2d_model_path: Option<String>,
    pub show_debug_overlay: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            window_x: None,
            window_y: None,
            api_port: DEFAULT_API_PORT,
            chat_backend: DEFAULT_CHAT_BACKEND.to_string(),
            agy_model: None,
            gemini_api_key: None,
            gemini_model: DEFAULT_GEMINI_MODEL.to_string(),
            live2d_model_path: None,
            show_debug_overlay: false,
        }
    }
}

impl AppConfig {
    /// Returns the effective local API port, allowing `VIRTUAL_GEMINI_PORT` to override config.
    pub fn effective_port(&self) -> u16 {
        if let Ok(raw) = std::env::var("VIRTUAL_GEMINI_PORT") {
            if let Ok(port) = raw.trim().parse::<u16>() {
                if port >= 1024 {
                    return port;
                }
            }
        }
        if self.api_port >= 1024 {
            self.api_port
        } else {
            DEFAULT_API_PORT
        }
    }

    /// Returns the effective Gemini API key (saved config takes precedence over `GEMINI_API_KEY`).
    pub fn effective_api_key(&self) -> Option<String> {
        if let Some(ref key) = self.gemini_api_key {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        std::env::var("GEMINI_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub fn has_env_api_key() -> bool {
        std::env::var("GEMINI_API_KEY")
            .ok()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    }

    pub fn load_from_path(path: &PathBuf) -> Self {
        let mut cfg = match fs::read_to_string(path) {
            Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
            Err(_) => Self::default(),
        };
        cfg.chat_backend = normalize_chat_backend(&cfg.chat_backend);
        cfg.agy_model = cfg
            .agy_model
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty());
        cfg.gemini_model = normalize_gemini_model(&cfg.gemini_model);
        cfg
    }

    pub fn save_to_path(&self, path: &PathBuf) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create config dir: {e}"))?;
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed to serialize config: {e}"))?;
        fs::write(path, json).map_err(|e| format!("Failed to write config: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_values() {
        let cfg = AppConfig::default();
        assert_eq!(cfg.api_port, DEFAULT_API_PORT);
        assert_eq!(cfg.chat_backend, DEFAULT_CHAT_BACKEND);
        assert!(cfg.agy_model.is_none());
        assert_eq!(cfg.gemini_model, DEFAULT_GEMINI_MODEL);
        assert!(cfg.window_x.is_none());
        assert!(!cfg.show_debug_overlay);
    }

    #[test]
    fn save_and_load_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "virtual_gemini_cfg_test_{}",
            std::process::id()
        ));
        let path = dir.join("config.json");
        let cfg = AppConfig {
            window_x: Some(1200),
            window_y: Some(640),
            api_port: 49200,
            chat_backend: "gemini_api".to_string(),
            agy_model: Some("gemini-4-hydrogen-low".to_string()),
            gemini_api_key: Some("test-key".to_string()),
            gemini_model: "gemini-3.5-flash-lite".to_string(),
            live2d_model_path: Some("/models/custom.model3.json".to_string()),
            show_debug_overlay: true,
        };
        cfg.save_to_path(&path).expect("save config");
        let loaded = AppConfig::load_from_path(&path);
        assert_eq!(loaded.window_x, Some(1200));
        assert_eq!(loaded.window_y, Some(640));
        assert_eq!(loaded.api_port, 49200);
        assert_eq!(loaded.chat_backend, "gemini_api");
        assert_eq!(loaded.agy_model.as_deref(), Some("gemini-4-hydrogen-low"));
        assert_eq!(loaded.gemini_api_key.as_deref(), Some("test-key"));
        assert_eq!(loaded.gemini_model, "gemini-3.5-flash-lite");
        assert!(loaded.show_debug_overlay);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_deprecated_default_model_on_load() {
        let dir = std::env::temp_dir().join(format!(
            "virtual_gemini_cfg_migrate_test_{}",
            std::process::id()
        ));
        let path = dir.join("config.json");
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::write(&path, r#"{"gemini_model":"gemini-2.5-flash"}"#).expect("write legacy config");

        let loaded = AppConfig::load_from_path(&path);
        assert_eq!(loaded.chat_backend, DEFAULT_CHAT_BACKEND);
        assert_eq!(loaded.gemini_model, DEFAULT_GEMINI_MODEL);

        let _ = fs::remove_dir_all(&dir);
    }
}
