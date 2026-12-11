---
name: virtual-gemini
description: Control and sync with the Virtual Gemini desktop mascot app over its local HTTP/WebSocket API (127.0.0.1:49152). Use when the user wants to launch Virtual Gemini, check its status, or push custom mascot reactions (idle, thinking, waiting_approval, success, error) and speech bubble messages.
---

# Virtual Gemini Companion Skill

Virtual Gemini is a transparent, always-on-top Tauri v2 + PixiJS 2.5D/Live2D desktop mascot that listens on `http://127.0.0.1:49152` (overridable via `VIRTUAL_GEMINI_PORT`).

When this plugin is enabled, lifecycle hooks (`hooks.json` -> `scripts/agy-hook.mjs`) automatically sync `SessionStart`, `PreInvocation`, `PreToolUse` milestone reports (file edits/writes, build/test/dev commands, `update_focus`/`update_steps`, `ask_question`), `PostToolUse` errors, and `Stop` completions to Virtual Gemini.

Use this skill when the user explicitly asks to launch Virtual Gemini, test the connection, or send custom reactions / approval alerts.

## Local API Endpoints

- `GET http://127.0.0.1:49152/health` — verify the desktop mascot is running and inspect bound port & current state.
- `GET http://127.0.0.1:49152/state` — read the active state snapshot.
- `POST http://127.0.0.1:49152/state` — update mascot expression, animation, and speech bubble:
  ```json
  {
    "state": "idle | thinking | waiting_approval | success | error",
    "message": "Optional short bubble text",
    "duration_ms": 5000
  }
  ```
- `WS ws://127.0.0.1:49152/ws` — real-time bidirectional state stream.

## Quick Commands

### Check Health (Windows PowerShell)
```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:49152/health"
```

### Push a Custom Reaction (Windows PowerShell)
```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:49152/state" `
  -ContentType "application/json" `
  -Body '{"state":"waiting_approval","message":"確認をお願いするよ！","duration_ms":6000}'
```

### Push a Custom Reaction (macOS / Linux)
```bash
curl -sS -X POST http://127.0.0.1:49152/state \
  -H "Content-Type: application/json" \
  -d '{"state":"success","message":"ビルド完了！","duration_ms":5000}'
```

## Notes
- Always fail gracefully if the desktop app is closed (`ECONNREFUSED`); never block the user's primary coding task because the mascot is not running.
- Keep `message` concise (under ~40 characters) so it reads cleanly in the floating speech bubble.
