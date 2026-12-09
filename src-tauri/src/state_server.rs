use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, RwLock};
use tower_http::cors::{Any, CorsLayer};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MascotApiState {
    Idle,
    Thinking,
    WaitingApproval,
    Success,
    Error,
}

impl Default for MascotApiState {
    fn default() -> Self {
        Self::Idle
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StateUpdateRequest {
    pub state: MascotApiState,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct StateSnapshot {
    pub state: MascotApiState,
    pub message: Option<String>,
    pub duration_ms: Option<u64>,
    pub updated_at_ms: u64,
}

impl Default for StateSnapshot {
    fn default() -> Self {
        Self {
            state: MascotApiState::Idle,
            message: None,
            duration_ms: None,
            updated_at_ms: now_ms(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub state: MascotApiState,
    pub port: u16,
}

type StateListener = Arc<dyn Fn(&StateSnapshot) + Send + Sync>;

struct InnerState {
    snapshot: StateSnapshot,
    generation: u64,
}

#[derive(Clone)]
pub struct StateHub {
    inner: Arc<RwLock<InnerState>>,
    tx: broadcast::Sender<StateSnapshot>,
    listener: Option<StateListener>,
    bound_port: Arc<RwLock<u16>>,
}

impl StateHub {
    pub fn new(listener: Option<StateListener>) -> Self {
        let (tx, _rx) = broadcast::channel(64);
        Self {
            inner: Arc::new(RwLock::new(InnerState {
                snapshot: StateSnapshot::default(),
                generation: 0,
            })),
            tx,
            listener,
            bound_port: Arc::new(RwLock::new(0)),
        }
    }

    pub async fn set_bound_port(&self, port: u16) {
        *self.bound_port.write().await = port;
    }

    pub async fn bound_port(&self) -> u16 {
        *self.bound_port.read().await
    }

    pub async fn current(&self) -> StateSnapshot {
        self.inner.read().await.snapshot.clone()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<StateSnapshot> {
        self.tx.subscribe()
    }

    /// Updates state, notifies WebSocket subscribers + Tauri frontend, and schedules
    /// an auto-revert to `idle` if `duration_ms` is specified and > 0.
    pub async fn apply_update(&self, req: StateUpdateRequest) -> StateSnapshot {
        let snapshot = StateSnapshot {
            state: req.state,
            message: req.message.filter(|m| !m.trim().is_empty()),
            duration_ms: req.duration_ms,
            updated_at_ms: now_ms(),
        };

        let gen = {
            let mut guard = self.inner.write().await;
            guard.generation = guard.generation.wrapping_add(1);
            guard.snapshot = snapshot.clone();
            guard.generation
        };

        self.notify(&snapshot);

        if req.state != MascotApiState::Idle {
            if let Some(ms) = req.duration_ms {
                if ms > 0 {
                    let hub = self.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(ms)).await;
                        hub.revert_to_idle_if_generation(gen).await;
                    });
                }
            }
        }

        snapshot
    }

    async fn revert_to_idle_if_generation(&self, expected_gen: u64) {
        let maybe_snapshot = {
            let mut guard = self.inner.write().await;
            if guard.generation != expected_gen {
                return;
            }
            guard.generation = guard.generation.wrapping_add(1);
            let idle = StateSnapshot {
                state: MascotApiState::Idle,
                message: None,
                duration_ms: None,
                updated_at_ms: now_ms(),
            };
            guard.snapshot = idle.clone();
            Some(idle)
        };

        if let Some(snapshot) = maybe_snapshot {
            self.notify(&snapshot);
        }
    }

    fn notify(&self, snapshot: &StateSnapshot) {
        let _ = self.tx.send(snapshot.clone());
        if let Some(ref cb) = self.listener {
            cb(snapshot);
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn build_router(hub: StateHub) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/health", get(health_handler))
        .route("/state", get(get_state_handler))
        .route("/state", post(post_state_handler))
        .route("/ws", get(ws_handler))
        .layer(cors)
        .with_state(hub)
}

async fn health_handler(State(hub): State<StateHub>) -> Json<HealthResponse> {
    let current = hub.current().await;
    let port = hub.bound_port().await;
    Json(HealthResponse {
        status: "ok",
        state: current.state,
        port,
    })
}

async fn get_state_handler(State(hub): State<StateHub>) -> Json<StateSnapshot> {
    Json(hub.current().await)
}

async fn post_state_handler(
    State(hub): State<StateHub>,
    Json(payload): Json<StateUpdateRequest>,
) -> (StatusCode, Json<StateSnapshot>) {
    let snapshot = hub.apply_update(payload).await;
    (StatusCode::OK, Json(snapshot))
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(hub): State<StateHub>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_socket(socket, hub))
}

async fn handle_ws_socket(socket: WebSocket, hub: StateHub) {
    let (mut sender, mut receiver) = socket.split();
    let mut rx = hub.subscribe();

    // Send initial state immediately on connect.
    let initial = hub.current().await;
    if let Ok(json) = serde_json::to_string(&initial) {
        if sender.send(Message::Text(json.into())).await.is_err() {
            return;
        }
    }

    // Forward broadcast updates to this client.
    let send_task = tokio::spawn(async move {
        while let Ok(snapshot) = rx.recv().await {
            if let Ok(json) = serde_json::to_string(&snapshot) {
                if sender.send(Message::Text(json.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    // Also accept state updates sent by WebSocket clients.
    let hub_in = hub.clone();
    let recv_task = tokio::spawn(async move {
        while let Some(Ok(msg)) = receiver.next().await {
            match msg {
                Message::Text(text) => {
                    if let Ok(req) = serde_json::from_str::<StateUpdateRequest>(text.as_str()) {
                        let _ = hub_in.apply_update(req).await;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    });

    tokio::select! {
        _ = send_task => {},
        _ = recv_task => {},
    }
}

/// Binds strictly to `127.0.0.1:<port>` (falling back to an OS-assigned port if occupied)
/// and spawns the Axum server on the current Tokio runtime.
pub async fn spawn_local_server(hub: StateHub, preferred_port: u16) -> Result<SocketAddr, String> {
    let preferred_addr = SocketAddr::from(([127, 0, 0, 1], preferred_port));
    let listener = match TcpListener::bind(preferred_addr).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .map_err(|e| format!("Failed to bind local state API server: {e}"))?,
    };

    let local_addr = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect local server addr: {e}"))?;
    hub.set_bound_port(local_addr.port()).await;

    let app = build_router(hub);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(local_addr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn post_state_updates_and_auto_reverts() {
        let hub = StateHub::new(None);
        let app = build_router(hub.clone());

        let body = r#"{"state":"thinking","message":"解析中...","duration_ms":80}"#;
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/state")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let snap: StateSnapshot = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(snap.state, MascotApiState::Thinking);
        assert_eq!(snap.message.as_deref(), Some("解析中..."));
        assert_eq!(snap.duration_ms, Some(80));

        // After duration_ms elapses, state reverts to idle.
        tokio::time::sleep(Duration::from_millis(140)).await;
        let after = hub.current().await;
        assert_eq!(after.state, MascotApiState::Idle);
        assert!(after.message.is_none());
    }

    #[tokio::test]
    async fn newer_update_cancels_previous_revert_timer() {
        let hub = StateHub::new(None);
        hub.apply_update(StateUpdateRequest {
            state: MascotApiState::Thinking,
            message: Some("first".into()),
            duration_ms: Some(60),
        })
        .await;

        tokio::time::sleep(Duration::from_millis(20)).await;

        hub.apply_update(StateUpdateRequest {
            state: MascotApiState::WaitingApproval,
            message: Some("承認待ち".into()),
            duration_ms: None,
        })
        .await;

        tokio::time::sleep(Duration::from_millis(90)).await;
        let current = hub.current().await;
        assert_eq!(current.state, MascotApiState::WaitingApproval);
        assert_eq!(current.message.as_deref(), Some("承認待ち"));
    }

    #[tokio::test]
    async fn invalid_state_returns_422() {
        let hub = StateHub::new(None);
        let app = build_router(hub);

        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/state")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"state":"not_a_real_state"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn websocket_receives_initial_and_pushed_updates() {
        let hub = StateHub::new(None);
        let addr = spawn_local_server(hub.clone(), 0).await.unwrap();

        let url = format!("ws://{addr}/ws");
        let (mut ws_stream, _) = tokio_tungstenite::connect_async(&url).await.unwrap();

        // Receive initial idle state
        let first = ws_stream.next().await.unwrap().unwrap();
        let snap1: StateSnapshot = serde_json::from_str(first.to_text().unwrap()).unwrap();
        assert_eq!(snap1.state, MascotApiState::Idle);

        // Send state update over WS
        ws_stream
            .send(tokio_tungstenite::tungstenite::Message::Text(
                r#"{"state":"success","message":"ビルド完了！","duration_ms":5000}"#.into(),
            ))
            .await
            .unwrap();

        let second = ws_stream.next().await.unwrap().unwrap();
        let snap2: StateSnapshot = serde_json::from_str(second.to_text().unwrap()).unwrap();
        assert_eq!(snap2.state, MascotApiState::Success);
        assert_eq!(snap2.message.as_deref(), Some("ビルド完了！"));
    }
}
