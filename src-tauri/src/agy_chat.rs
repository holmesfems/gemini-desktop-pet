use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;

const CHAT_PERSONA_PREFIX: &str = "\
[Virtual Gemini 会話設定]
あなたはデスクトップの隅に常駐するマスコット「Virtual Gemini」です。
親しみやすく知的で、少しだけお茶目なパートナーとして振る舞ってください。
吹き出しやコンパクトなチャット欄で読みやすいよう、特に長文を求められない限り簡潔（1〜4文程度）に回答してください。
ユーザーの言語（主に日本語）に合わせて返答してください。
【ツール方針】雑談や質問への回答が目的です。ローカルファイルの読み書き・コマンド実行・ブラウザ操作・サブエージェント起動は行わず、最新情報の確認が必要な場合のみ Web 検索（search_web）だけを使ってください。

ユーザー: ";

#[derive(Debug, Clone, Deserialize)]
pub struct AgyChatRequest {
    pub request_id: String,
    pub prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub reset: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgyChatChunkEvent {
    pub request_id: String,
    pub delta: String,
    pub status_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgyStreamEvent {
    Init {
        conversation_id: Option<String>,
    },
    TextDelta {
        conversation_id: Option<String>,
        delta: String,
    },
    StatusHint {
        label: String,
    },
    Result {
        conversation_id: Option<String>,
        status: String,
        response: Option<String>,
        error: Option<String>,
    },
}

pub fn build_prompt(user_text: &str, is_first_turn: bool) -> String {
    let trimmed = user_text.trim();
    if is_first_turn {
        format!("{CHAT_PERSONA_PREFIX}{trimmed}")
    } else {
        trimmed.to_string()
    }
}

pub fn find_agy_binary() -> Option<PathBuf> {
    #[cfg(windows)]
    let candidates = ["agy.exe", "agy.cmd", "agy"];
    #[cfg(not(windows))]
    let candidates = ["agy"];

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in &candidates {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    #[cfg(windows)]
    {
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            let fallback = PathBuf::from(local_app_data)
                .join("agy")
                .join("bin")
                .join("agy.exe");
            if fallback.is_file() {
                return Some(fallback);
            }
        }
    }

    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let fallback = PathBuf::from(home).join(".local").join("bin").join("agy");
            if fallback.is_file() {
                return Some(fallback);
            }
        }
        let usr_local = PathBuf::from("/usr/local/bin/agy");
        if usr_local.is_file() {
            return Some(usr_local);
        }
    }

    None
}

pub fn parse_stream_json_line(line: &str) -> Option<AgyStreamEvent> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }

    let val: Value = serde_json::from_str(trimmed).ok()?;
    let event = val.get("event")?.as_str()?;

    match event {
        "init" => {
            let conversation_id = val
                .get("conversation_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            Some(AgyStreamEvent::Init { conversation_id })
        }
        "step_update" => {
            let su = val.get("step_update")?;
            let step_type = su.get("step_type").and_then(Value::as_str).unwrap_or("");
            let conversation_id = su
                .get("conversation_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);

            if step_type == "agent_response" {
                let delta = su.get("text_delta").and_then(Value::as_str).unwrap_or("");
                if !delta.is_empty() {
                    return Some(AgyStreamEvent::TextDelta {
                        conversation_id,
                        delta: delta.to_string(),
                    });
                }
                return None;
            }

            let state = su.get("state").and_then(Value::as_str).unwrap_or("");
            let lower_type = step_type.to_ascii_lowercase();
            let tool_name = su
                .get("tool_name")
                .or_else(|| su.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();

            if (lower_type.contains("search_web") || tool_name.contains("search_web"))
                && matches!(state, "ACTIVE" | "PENDING" | "RUNNING")
            {
                return Some(AgyStreamEvent::StatusHint {
                    label: "Web検索中…".to_string(),
                });
            }

            None
        }
        "result" => {
            let res = val.get("result")?;
            let conversation_id = res
                .get("conversation_id")
                .or_else(|| val.get("conversation_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let status = res
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("SUCCESS")
                .to_string();
            let response = res
                .get("response")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let error = res
                .get("error")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);

            Some(AgyStreamEvent::Result {
                conversation_id,
                status,
                response,
                error,
            })
        }
        _ => None,
    }
}

pub struct AgyChatSession {
    sandbox_dir: PathBuf,
    conversation_id: Mutex<Option<String>>,
    turn_lock: Mutex<()>,
}

impl AgyChatSession {
    pub fn new(sandbox_dir: PathBuf) -> Self {
        Self {
            sandbox_dir,
            conversation_id: Mutex::new(None),
            turn_lock: Mutex::new(()),
        }
    }

    pub async fn clear(&self) {
        let mut guard = self.conversation_id.lock().await;
        *guard = None;
    }

    pub async fn send_message<F>(
        &self,
        req: AgyChatRequest,
        mut on_chunk: F,
    ) -> Result<String, String>
    where
        F: FnMut(AgyChatChunkEvent),
    {
        let trimmed_prompt = req.prompt.trim();
        if trimmed_prompt.is_empty() {
            return Ok(String::new());
        }

        let _turn_guard = self.turn_lock.lock().await;

        let agy_bin = find_agy_binary().ok_or_else(|| {
            "Antigravity CLI (agy) が見つかりません。PATH を確認するか、設定(⚙)で Gemini API モードに切り替えてください。".to_string()
        })?;

        ensure_sandbox_dir(&self.sandbox_dir)?;

        let resume_id = if req.reset {
            let mut guard = self.conversation_id.lock().await;
            *guard = None;
            None
        } else {
            self.conversation_id.lock().await.clone()
        };

        let is_first_turn = resume_id.is_none();
        let prompt_arg = build_prompt(trimmed_prompt, is_first_turn);

        let mut cmd = Command::new(&agy_bin);
        cmd.arg("-p")
            .arg(&prompt_arg)
            .arg("--output-format")
            .arg("stream-json")
            .arg("--disable-slash-commands")
            .arg("--effort")
            .arg("low")
            .arg("--sandbox")
            .arg("--print-timeout")
            .arg("90s");

        if let Some(model) = req.model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
            cmd.arg("--model").arg(model);
        }

        if let Some(ref conv_id) = resume_id {
            cmd.arg("--resume").arg(conv_id);
        }

        cmd.current_dir(&self.sandbox_dir)
            .env("VIRTUAL_GEMINI_SKIP_HOOK", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("agy CLI の起動に失敗しました: {e}"))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "agy CLI の標準出力を取得できませんでした".to_string())?;
        let mut stderr = child.stderr.take();

        let stderr_task = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(ref mut err) = stderr {
                let _ = err.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut reader = BufReader::new(stdout).lines();
        let mut accumulated = String::new();
        let mut final_result_text: Option<String> = None;
        let mut result_error: Option<String> = None;
        let mut learned_conv_id: Option<String> = resume_id.clone();

        while let Some(line) = reader
            .next_line()
            .await
            .map_err(|e| format!("agy 出力の読み取りに失敗しました: {e}"))?
        {
            if let Some(ev) = parse_stream_json_line(&line) {
                match ev {
                    AgyStreamEvent::Init { conversation_id } => {
                        if conversation_id.is_some() {
                            learned_conv_id = conversation_id;
                        }
                    }
                    AgyStreamEvent::TextDelta {
                        conversation_id,
                        delta,
                    } => {
                        if conversation_id.is_some() {
                            learned_conv_id = conversation_id;
                        }
                        accumulated.push_str(&delta);
                        on_chunk(AgyChatChunkEvent {
                            request_id: req.request_id.clone(),
                            delta,
                            status_hint: None,
                        });
                    }
                    AgyStreamEvent::StatusHint { label } => {
                        on_chunk(AgyChatChunkEvent {
                            request_id: req.request_id.clone(),
                            delta: String::new(),
                            status_hint: Some(label),
                        });
                    }
                    AgyStreamEvent::Result {
                        conversation_id,
                        status,
                        response,
                        error,
                    } => {
                        if conversation_id.is_some() {
                            learned_conv_id = conversation_id;
                        }
                        if let Some(resp) = response {
                            final_result_text = Some(resp);
                        }
                        if status != "SUCCESS" {
                            result_error = error.or_else(|| Some(format!("agy status: {status}")));
                        }
                    }
                }
            }
        }

        let exit_status = child
            .wait()
            .await
            .map_err(|e| format!("agy CLI の終了待機に失敗しました: {e}"))?;
        let stderr_text = stderr_task.await.unwrap_or_default();

        if !exit_status.success() || result_error.is_some() {
            if resume_id.is_some() {
                // Reset stale conversation ID so the next turn starts cleanly.
                let mut guard = self.conversation_id.lock().await;
                *guard = None;
            }
            let detail = result_error
                .or_else(|| {
                    let trimmed = stderr_text.trim();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    }
                })
                .unwrap_or_else(|| format!("agy CLI が終了コード {:?} で終了しました", exit_status.code()));
            return Err(detail);
        }

        if let Some(conv_id) = learned_conv_id {
            let mut guard = self.conversation_id.lock().await;
            *guard = Some(conv_id);
        }

        let reply = if !accumulated.trim().is_empty() {
            accumulated.trim().to_string()
        } else if let Some(resp) = final_result_text {
            let trimmed = resp.trim().to_string();
            if trimmed.is_empty() {
                "…（応答が空でした）".to_string()
            } else {
                trimmed
            }
        } else {
            "…（応答が空でした）".to_string()
        };

        Ok(reply)
    }
}

fn ensure_sandbox_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path)
        .map_err(|e| format!("agy チャット用作業フォルダの作成に失敗しました: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_prompt_includes_persona_only_on_first_turn() {
        let first = build_prompt("こんばんは！", true);
        assert!(first.contains("Virtual Gemini"));
        assert!(first.contains("search_web"));
        assert!(first.ends_with("ユーザー: こんばんは！"));

        let second = build_prompt("続きの話だよ", false);
        assert_eq!(second, "続きの話だよ");
    }

    #[test]
    fn parses_init_delta_search_and_result_lines() {
        let init_line = r#"{"event":"init","conversation_id":"conv-123","init":{"cwd":"."}}"#;
        assert_eq!(
            parse_stream_json_line(init_line),
            Some(AgyStreamEvent::Init {
                conversation_id: Some("conv-123".to_string())
            })
        );

        let delta_line = r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"こんば"}}"#;
        assert_eq!(
            parse_stream_json_line(delta_line),
            Some(AgyStreamEvent::TextDelta {
                conversation_id: Some("conv-123".to_string()),
                delta: "こんば".to_string()
            })
        );

        let search_line = r#"{"event":"step_update","step_update":{"conversation_id":"conv-123","step_index":2,"state":"ACTIVE","step_type":"search_web"}}"#;
        assert_eq!(
            parse_stream_json_line(search_line),
            Some(AgyStreamEvent::StatusHint {
                label: "Web検索中…".to_string()
            })
        );

        let result_line = r#"{"event":"result","result":{"conversation_id":"conv-123","status":"SUCCESS","response":"こんばんは！\n"}}"#;
        assert_eq!(
            parse_stream_json_line(result_line),
            Some(AgyStreamEvent::Result {
                conversation_id: Some("conv-123".to_string()),
                status: "SUCCESS".to_string(),
                response: Some("こんばんは！\n".to_string()),
                error: None
            })
        );

        assert_eq!(parse_stream_json_line("not json"), None);
    }
}
