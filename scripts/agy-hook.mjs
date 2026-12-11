#!/usr/bin/env node
/**
 * Antigravity lifecycle hook -> Virtual Gemini local state API bridge.
 * Reads Antigravity hook JSON on stdin, pushes a non-blocking state update to
 * http://127.0.0.1:<VIRTUAL_GEMINI_PORT|49152>/state, and always outputs
 * `{"decision":"allow"}` for `PreToolUse` or `{}` otherwise
 * (fail-open, <300ms timeout so it never slows down or blocks the agent).
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = 49152;
const THINKING_PRESERVE_MS = 8000;
const ERROR_PRESERVE_MS = 2500;
const MAX_BUBBLE_CHARS = 40;

export function getPort(env = process.env) {
  return Number.parseInt(env.VIRTUAL_GEMINI_PORT || String(DEFAULT_PORT), 10) || DEFAULT_PORT;
}

export function truncateBubble(text, maxLen = MAX_BUBBLE_CHARS) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const chars = Array.from(normalized);
  if (chars.length <= maxLen) return normalized;
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join("")}…`;
}

export function extractFileName(args) {
  if (!args || typeof args !== "object") return "";
  const raw =
    args.Path ||
    args.TargetFile ||
    args.AbsolutePath ||
    args.path ||
    args.file_path ||
    args.filePath ||
    "";
  const str = String(raw).trim();
  if (!str) return "";
  const parts = str.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || "";
}

function isPureInspectionCommand(cmd) {
  const trimmed = cmd.trim();
  if (!trimmed) return true;
  // Compound commands or redirections might mutate state; don't skip them.
  if (/[;&|><]/.test(trimmed)) return false;
  return /^(get-childitem|gci|ls|dir|pwd|get-location|git\s+(status|log|branch|show|diff))\b/i.test(
    trimmed,
  );
}

export function formatRunCommandMessage(args, port = DEFAULT_PORT) {
  if (!args || typeof args !== "object") return null;
  const cmd = String(args.CommandLine || args.command || "").trim();
  const summary = String(args.toolSummary || "").trim();

  // Skip self-notifications to Virtual Gemini and background agent-bridge listeners.
  if (
    cmd &&
    (cmd.includes(`127.0.0.1:${port}`) ||
      cmd.includes(`localhost:${port}`) ||
      /agent-bridge(\.exe)?\s+wait\b/i.test(cmd))
  ) {
    return null;
  }

  if (cmd && isPureInspectionCommand(cmd)) {
    return null;
  }

  if (cmd) {
    if (
      /\b(vitest|pytest|jest|playwright|cypress)\b|\b(npm|pnpm|yarn|cargo|go|dotnet)\s+(run\s+)?test\b/i.test(
        cmd,
      )
    ) {
      return "テストを実行して確認するよ✦";
    }
    if (
      /\b(vite|tsc|tauri|webpack|esbuild|cargo|dotnet)\s+build\b|\b(npm|pnpm|yarn)\s+run\s+build\b|\btsc\b.*--noemit/i.test(
        cmd,
      )
    ) {
      return "ビルドして確認するよ✦";
    }
    if (/install:plugin|install-agy-plugin|agy\s+plugin\s+validate/i.test(cmd)) {
      return "プラグインを反映・検証するよ✦";
    }
    if (/\b(eslint|prettier|biome|ruff|clippy)\b|\bcargo\s+(fmt|clippy)\b/i.test(cmd)) {
      return "コードチェックを実行するよ✦";
    }
    if (
      /\b(npm|pnpm|yarn)\s+(install|add|remove|update)\b|\b(pip|uv|cargo)\s+(install|add)\b/i.test(
        cmd,
      )
    ) {
      return "パッケージを更新するよ✦";
    }
    if (/\bgit\s+(commit|push|merge|rebase|checkout|switch|cherry-pick)\b/i.test(cmd)) {
      return "Git操作を実行するよ✦";
    }
  }

  if (summary) {
    return truncateBubble(`「${summary}」を実行するよ✦`);
  }

  if (cmd) {
    const firstToken = cmd.split(/\s+/)[0].replace(/^["']|["']$/g, "");
    const bin = firstToken.split(/[\\/]/).filter(Boolean).pop() || firstToken;
    if (bin) {
      return truncateBubble(`「${bin}」コマンドを実行するよ✦`);
    }
  }

  return "コマンドを実行するよ✦";
}

export function formatPreToolUseState(toolCall, port = DEFAULT_PORT) {
  const name = String(toolCall?.name || "").toLowerCase();
  const args = toolCall?.args && typeof toolCall.args === "object" ? toolCall.args : {};

  switch (name) {
    case "update_focus": {
      const focus = String(args.focus || "").trim();
      if (!focus) return null;
      const suffix = /[✦!！?？…]$/.test(focus) ? "" : "✦";
      return {
        state: "thinking",
        message: truncateBubble(`${focus}${suffix}`),
        duration_ms: 20000,
      };
    }

    case "update_steps": {
      const steps = Array.isArray(args.steps) ? args.steps : [];
      const active = steps.find((s) => s && s.status === "in_progress" && s.title);
      if (!active) return null;
      return {
        state: "thinking",
        message: truncateBubble(`次: ${String(active.title).trim()}✦`),
        duration_ms: 20000,
      };
    }

    case "edit_file":
    case "replace_file_content":
    case "multi_replace_file_content": {
      const file = extractFileName(args);
      return {
        state: "thinking",
        message: file ? truncateBubble(`${file} を編集するよ✦`) : "ファイルを編集するよ✦",
        duration_ms: 18000,
      };
    }

    case "write_file":
    case "write_to_file": {
      const file = extractFileName(args);
      const verb = args.Append ? "に追記" : args.Overwrite ? "を更新" : "を新規作成";
      return {
        state: "thinking",
        message: file ? truncateBubble(`${file} ${verb}するよ✦`) : "ファイルを作成するよ✦",
        duration_ms: 18000,
      };
    }

    case "run_command": {
      const message = formatRunCommandMessage(args, port);
      if (!message) return null;
      return {
        state: "thinking",
        message,
        duration_ms: 20000,
      };
    }

    case "ask_question": {
      const firstQuestion =
        Array.isArray(args.questions) && args.questions[0]?.question
          ? String(args.questions[0].question).trim()
          : "";
      return {
        state: "waiting_approval",
        message: firstQuestion
          ? truncateBubble(`確認だよ: ${firstQuestion}`)
          : "確認したいことがあるよ！教えてね✦",
        duration_ms: null,
      };
    }

    case "invoke_subagent": {
      const typeName = String(args.TypeName || "").toLowerCase();
      const role = String(args.Role || "").trim();
      let message;
      if (typeName === "browser") {
        message = "ブラウザで動作を確認するよ✦";
      } else if (typeName === "image-generator") {
        message = "画像を生成するよ✦";
      } else if (role) {
        message = truncateBubble(`${role} に作業を任せるよ✦`);
      } else {
        message = "サブエージェントで作業を進めるよ✦";
      }
      return {
        state: "thinking",
        message,
        duration_ms: 20000,
      };
    }

    case "run_workflow": {
      const desc = String(args.Description || "").trim();
      return {
        state: "thinking",
        message: desc ? truncateBubble(`ワークフロー: ${desc}`) : "ワークフローを実行するよ✦",
        duration_ms: 20000,
      };
    }

    default:
      return null;
  }
}

export function shouldSkipPreInvocation(currentSnapshot, nowMs = Date.now()) {
  if (!currentSnapshot || typeof currentSnapshot !== "object") return false;
  const ageMs =
    typeof currentSnapshot.updated_at_ms === "number"
      ? Math.max(0, nowMs - currentSnapshot.updated_at_ms)
      : Number.POSITIVE_INFINITY;

  if (currentSnapshot.state === "waiting_approval") {
    return true;
  }
  if (currentSnapshot.state === "thinking" && ageMs < THINKING_PRESERVE_MS) {
    return true;
  }
  if (currentSnapshot.state === "error" && ageMs < ERROR_PRESERVE_MS) {
    return true;
  }
  return false;
}

export function mapHookToState(payload, port = DEFAULT_PORT) {
  const event = payload?.hookEventName || "";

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
        message: inv === 0 ? "リクエストを確認してるよ…" : "次のステップを進めてるよ…",
        duration_ms: 18000,
      };
    }

    case "PreToolUse":
      return formatPreToolUseState(payload.toolCall, port);

    case "PostToolUse": {
      if (payload.error && String(payload.error).trim().length > 0) {
        const toolName = payload.toolCall?.name || "ツール";
        return {
          state: "error",
          message: truncateBubble(`${toolName} でエラーが出たみたい…！`),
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

async function fetchCurrentState(endpoint) {
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      signal: AbortSignal.timeout(150),
    });
    if (!res.ok) return { reachable: true, snapshot: null };
    return { reachable: true, snapshot: await res.json() };
  } catch {
    return { reachable: false, snapshot: null };
  }
}

export function formatHookOutput(payload) {
  return payload?.hookEventName === "PreToolUse" ? '{"decision":"allow"}\n' : "{}\n";
}

async function main() {
  let output = "{}\n";
  try {
    const payload = await readStdin();
    output = formatHookOutput(payload);

    if (process.env.VIRTUAL_GEMINI_SKIP_HOOK === "1") {
      return;
    }

    const port = getPort();
    const endpoint = `http://127.0.0.1:${port}/state`;
    const update = mapHookToState(payload, port);

    if (update) {
      const isFollowUpPreInvocation =
        payload?.hookEventName === "PreInvocation" &&
        typeof payload.invocationNum === "number" &&
        payload.invocationNum > 0;

      if (isFollowUpPreInvocation) {
        const current = await fetchCurrentState(endpoint);
        if (!current.reachable || shouldSkipPreInvocation(current.snapshot)) {
          return;
        }
      }

      try {
        await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(update),
          signal: AbortSignal.timeout(300),
        });
      } catch {
        // Fail-open silently when Virtual Gemini desktop app is not running.
      }
    }
  } catch {
    // Fail-open silently on unexpected hook runtime errors.
  } finally {
    process.stdout.write(output);
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  const argvPath = path.resolve(process.argv[1]);
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  if (process.platform === "win32") {
    return argvPath.toLowerCase() === selfPath.toLowerCase();
  }
  return argvPath === selfPath;
}

if (isExecutedDirectly()) {
  void main();
}
