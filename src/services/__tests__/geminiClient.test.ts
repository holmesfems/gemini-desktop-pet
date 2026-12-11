import { describe, expect, it } from "vitest";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiChatService,
  formatGeminiError,
  normalizeGeminiModel,
} from "../geminiClient";

describe("normalizeGeminiModel", () => {
  it("falls back to DEFAULT_GEMINI_MODEL for empty values", () => {
    expect(normalizeGeminiModel("")).toBe(DEFAULT_GEMINI_MODEL);
    expect(normalizeGeminiModel("   ")).toBe(DEFAULT_GEMINI_MODEL);
    expect(normalizeGeminiModel(undefined)).toBe(DEFAULT_GEMINI_MODEL);
  });

  it("migrates deprecated gemini-2.5-flash names to DEFAULT_GEMINI_MODEL", () => {
    expect(normalizeGeminiModel("gemini-2.5-flash")).toBe("gemini-3.5-flash-lite");
    expect(normalizeGeminiModel("models/gemini-2.5-flash")).toBe("gemini-3.5-flash-lite");
  });

  it("preserves explicit custom model names", () => {
    expect(normalizeGeminiModel("gemini-3.8-flash")).toBe("gemini-3.8-flash");
  });
});

describe("formatGeminiError", () => {
  it("unwraps double-encoded Google GenAI JSON error messages", () => {
    const raw =
      '{"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 404,\\n    \\"message\\": \\"This model models/gemini-2.5-flash is no longer available.\\",\\n    \\"status\\": \\"NOT_FOUND\\"\\n  }\\n}\\n","code":404,"status":""}}';
    expect(formatGeminiError(new Error(raw))).toBe(
      "[404 NOT_FOUND] This model models/gemini-2.5-flash is no longer available.",
    );
  });

  it("returns plain error messages unchanged", () => {
    expect(formatGeminiError(new Error("Network offline"))).toBe("Network offline");
  });
});

describe("GeminiChatService.configure", () => {
  it("normalizes legacy default models during configure", () => {
    const service = new GeminiChatService();
    service.configure("test-key", "gemini-2.5-flash");
    expect(service.getModel()).toBe(DEFAULT_GEMINI_MODEL);
  });
});
