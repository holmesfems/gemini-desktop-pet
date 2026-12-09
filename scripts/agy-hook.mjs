#!/usr/bin/env node
/**
 * Antigravity lifecycle hook -> Virtual Gemini local state API bridge.
 * Reads Antigravity hook JSON on stdin, pushes a non-blocking state update to
 * http://127.0.0.1:<VIRTUAL_GEMINI_PORT|49152>/state, and always outputs `{}`
 * (fail-open, <300ms timeout so it never slows down or blocks the agent).
 */

const PORT = Number.parseInt(process.env.VIRTUAL_GEMINI_PORT || "49152", 10) || 49152;
const ENDPOINT = `http://127.0.0.1:${PORT}/state`;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function mapHookToState(payload) {
  const event = payload.hookEventName || "";

  switch (event) {
    case "SessionStart":
      return {
        state: "idle",
        message: "Antigravity 起動！一緒にがんばろ✦",
        duration_ms: 3500,
      };

    case "PreInvocation": {
      const inv = typeof payload.invocationNum === "number" ? payload.invocationNum : 0;
      return {
        state: "thinking",
        message: inv === 0 ? "Antigravity が考え中…" : "次のステップを処理中…",
        duration_ms: 15000,
      };
    }

    case "PostToolUse": {
      if (payload.error && String(payload.error).trim().length > 0) {
        const toolName = payload.toolCall?.name || "ツール";
        return {
          state: "error",
          message: `${toolName} でエラーが出たみたい…！`,
          duration_ms: 4500,
        };
      }
      if (payload.toolCall?.name === "ask_question") {
        return {
          state: "thinking",
          message: "回答ありがとう！続きを進めるね✦",
          duration_ms: 12000,
        };
      }
      return null;
    }

    case "Stop": {
      const reason = payload.terminationReason || "";
      if (reason === "ERROR" || (payload.error && String(payload.error).trim().length > 0)) {
        return {
          state: "error",
          message: "エラーで停止したみたい…確認してみて！",
          duration_ms: 6000,
        };
      }
      if (reason === "USER_CANCELED") {
        return {
          state: "idle",
          message: "中断したよ！また呼んでね✦",
          duration_ms: 2500,
        };
      }
      return {
        state: "success",
        message: "完了したよ！おつかれさま✦",
        duration_ms: 5000,
      };
    }

    default:
      return null;
  }
}

async function main() {
  const payload = await readStdin();
  const update = mapHookToState(payload);

  if (update) {
    try {
      await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
        signal: AbortSignal.timeout(300),
      });
    } catch {
      // Fail-open silently when Virtual Gemini desktop app is not running.
    }
  }

  process.stdout.write("{}\n");
}

main().catch(() => {
  process.stdout.write("{}\n");
});
