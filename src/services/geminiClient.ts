import { GoogleGenAI } from "@google/genai";

export interface ChatTurn {
  role: "user" | "model";
  text: string;
}

const SYSTEM_INSTRUCTION = [
  "あなたはデスクトップの隅に常駐するマスコット「Virtual Gemini」です。",
  "親しみやすく知的で、少しだけお茶目なパートナーとして振る舞ってください。",
  "吹き出しやコンパクトなチャット欄で読みやすいよう、特に長文を求められない限り簡潔（1〜4文程度）に回答してください。",
  "ユーザーの言語（主に日本語）に合わせて返答してください。",
].join("\n");

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const DEPRECATED_DEFAULT_MODELS = new Set([
  "gemini-2.5-flash",
  "models/gemini-2.5-flash",
]);

export function normalizeGeminiModel(model?: string | null): string {
  const trimmed = model?.trim() ?? "";
  if (!trimmed || DEPRECATED_DEFAULT_MODELS.has(trimmed)) {
    return DEFAULT_GEMINI_MODEL;
  }
  return trimmed;
}

export function formatGeminiError(err: unknown): string {
  let text = err instanceof Error ? err.message : String(err);
  let code: number | undefined;
  let status: string | undefined;

  for (let depth = 0; depth < 3; depth += 1) {
    const trimmed = text.trim();
    if (!trimmed.startsWith("{")) break;
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: unknown; code?: unknown; status?: unknown };
        message?: unknown;
        code?: unknown;
        status?: unknown;
      };
      const container = parsed.error ?? parsed;
      if (typeof container.code === "number") code = container.code;
      if (typeof container.status === "string" && container.status.trim()) {
        status = container.status.trim();
      }
      if (typeof container.message === "string" && container.message.trim()) {
        text = container.message.trim();
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  const prefixParts = [
    code !== undefined ? String(code) : "",
    status ?? "",
  ].filter(Boolean);

  return prefixParts.length > 0 ? `[${prefixParts.join(" ")}] ${text}` : text;
}

export class GeminiChatService {
  private apiKey: string | null = null;
  private model = DEFAULT_GEMINI_MODEL;
  private history: ChatTurn[] = [];

  public configure(apiKey: string | null, model: string): void {
    this.apiKey = apiKey?.trim() || null;
    this.model = normalizeGeminiModel(model);
  }

  public getModel(): string {
    return this.model;
  }

  public hasApiKey(): boolean {
    return Boolean(this.apiKey);
  }

  public getHistory(): readonly ChatTurn[] {
    return this.history;
  }

  public clearHistory(): void {
    this.history = [];
  }

  /**
   * Sends a user message to Gemini API via `@google/genai` and streams incremental text chunks.
   * Keeps multi-turn session history automatically.
   */
  public async sendMessageStream(
    userText: string,
    onChunk: (accumulatedText: string, delta: string) => void,
  ): Promise<string> {
    const trimmed = userText.trim();
    if (!trimmed) return "";

    if (!this.apiKey) {
      throw new Error(
        "Gemini APIキーが未設定です。設定(⚙)から入力するか、環境変数 GEMINI_API_KEY を設定してください。",
      );
    }

    const ai = new GoogleGenAI({ apiKey: this.apiKey });

    const contents = [
      ...this.history.map((turn) => ({
        role: turn.role,
        parts: [{ text: turn.text }],
      })),
      {
        role: "user" as const,
        parts: [{ text: trimmed }],
      },
    ];

    const responseStream = await ai.models.generateContentStream({
      model: this.model,
      contents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    let accumulated = "";
    for await (const chunk of responseStream) {
      const delta = chunk.text ?? "";
      if (delta) {
        accumulated += delta;
        onChunk(accumulated, delta);
      }
    }

    const finalReply = accumulated.trim() || "…（応答が空でした）";
    this.history.push({ role: "user", text: trimmed });
    this.history.push({ role: "model", text: finalReply });

    // Cap in-memory session history to last 24 turns so latency stays snappy
    if (this.history.length > 24) {
      this.history = this.history.slice(-24);
    }

    return finalReply;
  }
}
