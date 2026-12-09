# Virtual Gemini Plugin Rules

- Lifecycle hooks automatically mirror Antigravity `thinking`, `error`, and `success` states to the local Virtual Gemini desktop mascot (`http://127.0.0.1:49152/state`).
- If the user asks to notify or react through Virtual Gemini, send a concise `POST /state` JSON payload (`state`, optional short `message`, optional `duration_ms`) and treat connection-refused errors as non-fatal (the mascot app may simply be closed).
