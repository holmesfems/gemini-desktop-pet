# ✦ Virtual Gemini — Desktop AI Companion & Antigravity Plugin

デスクトップの隅に常駐し、マウスで **「なでまわす」** ことができる Tauri v2 + PixiJS 製の 2.5D / Live2D デスクトップマスコットアプリです。  
ワンクリックで **Google Gemini API (`@google/genai`)** に話しかけられるほか、**Antigravity プラグイン**として導入することでエージェントの実行状態（思考中・エラー・完了など）にリアルタイム連動します。

## 主な特徴

- **透過・最前面・クリックスルー制御 (Tauri v2 / Rust)**
  - 枠なし (`decorations: false`)・完全透過 (`transparent: true`)・最前面固定 (`alwaysOnTop: true`)。
  - Rust 側の 50Hz カーソル監視ループが、アバターや表示中 UI の矩形外で自動的に `set_ignore_cursor_events(true)` を切り替え、背面のエディタやブラウザ操作を一切阻害しません。
  - **右ドラッグ** または **Alt + 左ドラッグ** で自由に移動・位置保存できます。
- **「なでまわし特化」2.5D メッシュ変形 & Live2D パラメータ抽象レイヤー**
  - 12枚のパーツ・表情差分レイヤーを PixiJS `SimplePlane` でリアルタイム頂点変形（擬似 3D 首振り、頭頂むにゅっ沈み込み、ほっぺつつき変形、S字ウェーブ尻尾、波打つ後ろ髪、しなるアホ毛）。
  - 6種類の待機モーション（スター遊び・おみみぴくぴく・うとうと居眠り→ハッ！・ごきげん伸び・鼻歌揺れ・じーっと覗き込み）を搭載。
  - カスタムパラメータ (`ParamPetX/Y/Pressure`, `ParamMood` 等) と標準 Cubism 4 パラメータへの自動フォールバック層を備え、自作 Live2D モデル (`.model3.json`) へいつでも差し替え可能です。
- **ワンクリック Gemini クイック会話 (`@google/genai`)**
  - 左クリックでコンパクトな透過チャット UI を開閉。環境変数 `GEMINI_API_KEY` または設定画面 (`⚙`) のキーでストリーミング会話＆リップシンク連動します。
- **Antigravity プラグイン & ローカル HTTP / WebSocket API (`127.0.0.1:49152`)**
  - Rust (Axum) 製のローカルサーバーを内蔵。Antigravity プラグインとしてインストールすれば、ライフサイクルフック経由でエージェントの状態が自動でマスコットに反映されます。

---

## クイックスタート

### 1. デスクトップマスコットアプリを起動

```powershell
git clone https://github.com/holmesfems/gemini-desktop-pet.git
cd gemini-desktop-pet
npm install
npm run tauri dev
```

> **前提環境**: Node.js 22+、Rust (MSVC ツールチェーン / WebView2)。  
> Gemini 会話を使う場合は環境変数 `GEMINI_API_KEY` を設定するか、アプリ内設定 (`⚙`) から入力してください。

### 2. Antigravity プラグインとしてインストール

本リポジトリはネイティブ **Antigravity プラグイン**（`plugin.json` / `hooks.json` / `skills/` / `rules/`）を同梱しています。  
以下のコマンドで、`node_modules` やビルド成果物を除いた軽量プラグイン一式だけを `~/.gemini/config/plugins/virtual-gemini` に配置できます：

```powershell
npm run install:plugin
```

導入すると、Antigravity の実行ライフサイクルが自動で Virtual Gemini に連動します（アプリ未起動時は 300ms 以内に安全にスキップされるため作業を妨げません）：

| Antigravity フック | Virtual Gemini のリアクション |
| --- | --- |
| `SessionStart` | `idle` — 起動あいさつ吹き出し |
| `PreInvocation` | `thinking` — 考え中ポーズ＆シアン星回転（直近の作業報告がある場合は上書きせず維持） |
| `PreToolUse` (節目ツール) | `thinking` / `waiting_approval` — 編集・作成ファイル名、テスト／ビルド等の実行内容、フェーズ切替・確認待ちを一言報告 |
| `PostToolUse` (エラー時) | `error` — `> <` 困り顔＋汗＋エラー通知 |
| `Stop` (通常完了 / エラー / 中断) | `success` / `error` / `idle` — 完了ジャンプ＆キラキラ祝福 |

プラグインの検証：
```powershell
agy plugin validate ~/.gemini/config/plugins/virtual-gemini --strict
```

---

## 操作ガイド

| 操作 | 動作 |
| --- | --- |
| **頭・体の短い左クリック** | Gemini クイック会話 UI の表示 / 非表示 |
| **頭・耳の左ドラッグ** | なでなで（頭頂沈み込み・笑顔・ハート演出） |
| **ほっぺ / 尻尾 / おみみのクリック・ドラッグ** | 部位別リアクション |
| **手のひら上の星をクリック** | 待機モーション「スター遊び ✦」を即再生 |
| **右ドラッグ / `Alt` + 左ドラッグ** | デスクトップ上の位置移動＆自動保存 |
| **システムトレイアイコン** | チャット開閉 / 設定 / 位置リセット / 表示切替 / 終了 |

---

## ローカル連携 API (`127.0.0.1:49152`)

ポートは環境変数 `VIRTUAL_GEMINI_PORT` または設定画面から変更できます。

```powershell
# PowerShell からの状態送信例
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:49152/state" `
  -ContentType "application/json" `
  -Body '{"state":"waiting_approval","message":"コマンド承認待ちだよ！","duration_ms":5000}'
```

- `POST /state` — `state`: `idle | thinking | waiting_approval | success | error`, `message` (任意), `duration_ms` (任意・経過後に自動で `idle` 復帰)
- `GET /health` — 稼働確認・バインドポート確認
- `GET /state` — 現在状態スナップショット取得
- `WS /ws` — 双方向リアルタイム状態同期

---

## 自作 Live2D モデル (`.model3.json`) への差し替え

1. Live2D 公式 Cubism SDK から `live2dcubismcore.min.js` を取得し、`public/live2d/live2dcubismcore.min.js` に配置します。
2. `npm install pixi-live2d-display` を実行します。
3. モデル一式を `public/models/<モデル名>/` に配置し、アプリ設定 (`⚙`) の **Live2D Model Path** に `/models/<モデル名>/<model>.model3.json` を指定して保存します。
4. 設定の **Live2Dパラメータ & HitArea表示** をオンにすると、`ParamPet*` と標準パラメータの出力をリアルタイム確認できます。

---

## テスト

```powershell
# フロントエンド単体テスト & ビルド
npm test
npm run build

# Rust バックエンド単体・結合テスト (HTTP/WebSocket)
cargo test --manifest-path src-tauri/Cargo.toml
```

## License

[MIT](./LICENSE)
