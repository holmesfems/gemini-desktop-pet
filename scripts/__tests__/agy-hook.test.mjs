import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  extractFileName,
  formatHookOutput,
  formatPreToolUseState,
  formatRunCommandMessage,
  mapHookToState,
  shouldSkipPreInvocation,
  truncateBubble,
} from "../agy-hook.mjs";

const hookScriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../agy-hook.mjs",
);

describe("agy-hook milestone reporting", () => {
  it("truncates long bubble messages cleanly by Unicode code points", () => {
    expect(truncateBubble("短いメッセージ", 40)).toBe("短いメッセージ");
    const long = "あ".repeat(45);
    const truncated = truncateBubble(long, 40);
    expect(Array.from(truncated)).toHaveLength(40);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("extracts basenames from Windows and POSIX paths", () => {
    expect(extractFileName({ Path: "g:\\repo\\scripts\\agy-hook.mjs" })).toBe("agy-hook.mjs");
    expect(extractFileName({ TargetFile: "/Users/dev/app/src/main.ts" })).toBe("main.ts");
    expect(extractFileName({})).toBe("");
  });

  it("formats PreToolUse messages for file edits and writes", () => {
    expect(
      mapHookToState({
        hookEventName: "PreToolUse",
        toolCall: {
          name: "edit_file",
          args: { Path: "g:\\repo\\src\\main.ts" },
        },
      }),
    ).toMatchObject({
      state: "thinking",
      message: "main.ts を編集するよ✦",
    });

    expect(
      mapHookToState({
        hookEventName: "PreToolUse",
        toolCall: {
          name: "write_file",
          args: { Path: "g:\\repo\\src\\newFeature.ts" },
        },
      }),
    ).toMatchObject({
      state: "thinking",
      message: "newFeature.ts を新規作成するよ✦",
    });

    expect(
      mapHookToState({
        hookEventName: "PreToolUse",
        toolCall: {
          name: "write_file",
          args: { Path: "g:\\repo\\src\\main.ts", Overwrite: true },
        },
      }),
    ).toMatchObject({
      state: "thinking",
      message: "main.ts を更新するよ✦",
    });
  });

  it("formats PreToolUse messages for update_focus, update_steps, and ask_question", () => {
    expect(
      formatPreToolUseState({
        name: "update_focus",
        args: { focus: "認証トークンの更新処理を調査中" },
      }),
    ).toMatchObject({
      state: "thinking",
      message: "認証トークンの更新処理を調査中✦",
    });

    expect(
      formatPreToolUseState({
        name: "update_steps",
        args: {
          steps: [
            { title: "調査", status: "done" },
            { title: "フック実装", status: "in_progress" },
            { title: "テスト実行", status: "pending" },
          ],
        },
      }),
    ).toMatchObject({
      state: "thinking",
      message: "次: フック実装✦",
    });

    expect(
      formatPreToolUseState({
        name: "update_steps",
        args: { steps: [{ title: "完了", status: "done" }] },
      }),
    ).toBeNull();

    expect(
      formatPreToolUseState({
        name: "ask_question",
        args: { questions: [{ question: "報告先はどこにしますか？" }] },
      }),
    ).toMatchObject({
      state: "waiting_approval",
      message: "確認だよ: 報告先はどこにしますか？",
      duration_ms: null,
    });
  });

  it("classifies run_command milestones and skips trivial inspection or self-notify commands", () => {
    expect(formatRunCommandMessage({ CommandLine: "npm test" })).toBe(
      "テストを実行して確認するよ✦",
    );
    expect(formatRunCommandMessage({ CommandLine: "npm run build" })).toBe(
      "ビルドして確認するよ✦",
    );
    expect(formatRunCommandMessage({ CommandLine: "npm run install:plugin" })).toBe(
      "プラグインを反映・検証するよ✦",
    );
    expect(
      formatRunCommandMessage({
        CommandLine: "node ./scripts/custom.mjs",
        toolSummary: "Generate sprite sheet",
      }),
    ).toBe("「Generate sprite sheet」を実行するよ✦");

    // Skips pure read-only inspection commands
    expect(formatRunCommandMessage({ CommandLine: "Get-ChildItem -Force" })).toBeNull();
    expect(formatRunCommandMessage({ CommandLine: "git status" })).toBeNull();

    // Skips self-notifications to Virtual Gemini & agent-bridge wait
    expect(
      formatRunCommandMessage(
        { CommandLine: 'Invoke-RestMethod -Uri "http://127.0.0.1:49152/state"' },
        49152,
      ),
    ).toBeNull();
    expect(
      formatRunCommandMessage({
        CommandLine: "agent-bridge.exe wait --client antigravity --timeout 1800",
      }),
    ).toBeNull();
  });

  it("preserves recent thinking/error/waiting_approval snapshots during follow-up PreInvocation", () => {
    const now = 100_000;
    expect(
      shouldSkipPreInvocation(
        { state: "thinking", message: "main.ts を編集するよ✦", updated_at_ms: now - 3000 },
        now,
      ),
    ).toBe(true);
    expect(
      shouldSkipPreInvocation(
        { state: "thinking", message: "main.ts を編集するよ✦", updated_at_ms: now - 10_000 },
        now,
      ),
    ).toBe(false);
    expect(
      shouldSkipPreInvocation(
        { state: "error", message: "error", updated_at_ms: now - 1000 },
        now,
      ),
    ).toBe(true);
    expect(
      shouldSkipPreInvocation(
        { state: "error", message: "error", updated_at_ms: now - 4000 },
        now,
      ),
    ).toBe(false);
    expect(
      shouldSkipPreInvocation(
        { state: "waiting_approval", message: "確認だよ", updated_at_ms: now - 60_000 },
        now,
      ),
    ).toBe(true);
    expect(
      shouldSkipPreInvocation({ state: "idle", message: null, updated_at_ms: now - 100 }, now),
    ).toBe(false);
  });

  it("ignores non-milestone tools in PreToolUse", () => {
    expect(
      mapHookToState({
        hookEventName: "PreToolUse",
        toolCall: { name: "read_file", args: { Path: "README.md" } },
      }),
    ).toBeNull();
  });

  it("outputs allow decision for PreToolUse and empty JSON otherwise", () => {
    expect(formatHookOutput({ hookEventName: "PreToolUse" })).toBe('{"decision":"allow"}\n');
    expect(formatHookOutput({ hookEventName: "PostToolUse" })).toBe("{}\n");
    expect(formatHookOutput({ hookEventName: "PreInvocation" })).toBe("{}\n");
    expect(formatHookOutput({ hookEventName: "SessionStart" })).toBe("{}\n");
    expect(formatHookOutput({ hookEventName: "Stop" })).toBe("{}\n");
    expect(formatHookOutput({})).toBe("{}\n");
    expect(formatHookOutput(null)).toBe("{}\n");
  });

  it("emits allow decision on stdout when invoked via CLI for PreToolUse", () => {
    const preToolNormal = spawnSync(process.execPath, [hookScriptPath], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { name: "read_file", args: { Path: "README.md" } },
      }),
      encoding: "utf8",
    });
    expect(preToolNormal.status).toBe(0);
    expect(preToolNormal.stdout).toBe('{"decision":"allow"}\n');

    const preToolSkip = spawnSync(process.execPath, [hookScriptPath], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { name: "run_command", args: { CommandLine: "npm test" } },
      }),
      env: { ...process.env, VIRTUAL_GEMINI_SKIP_HOOK: "1" },
      encoding: "utf8",
    });
    expect(preToolSkip.status).toBe(0);
    expect(preToolSkip.stdout).toBe('{"decision":"allow"}\n');

    const stopSkip = spawnSync(process.execPath, [hookScriptPath], {
      input: JSON.stringify({
        hookEventName: "Stop",
        terminationReason: "NO_TOOL_CALL",
      }),
      env: { ...process.env, VIRTUAL_GEMINI_SKIP_HOOK: "1" },
      encoding: "utf8",
    });
    expect(stopSkip.status).toBe(0);
    expect(stopSkip.stdout).toBe("{}\n");
  });
});
