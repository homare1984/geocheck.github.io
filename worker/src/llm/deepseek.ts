import type { ZodType, ZodTypeDef } from "zod";
import { LLM_TIMEOUT_MS } from "../../../shared/constants";
import type { LLMProvider } from "./provider";

export class LLMError extends Error {}

interface ChatCompletion {
  choices?: { message?: { content?: string } }[];
}

export class DeepSeekProvider implements LLMProvider {
  private httpFetch: typeof fetch;

  constructor(
    private apiKey: string,
    httpFetch: typeof fetch = fetch,
    private timeoutMs = LLM_TIMEOUT_MS,
    private baseUrl = "https://api.deepseek.com/chat/completions"
  ) {
    // workerdではfetchのthis参照が外れるとillegal invocationになるためbindする
    this.httpFetch = httpFetch.bind(globalThis);
  }

  async generateJSON<T>(
    schema: ZodType<T, ZodTypeDef, unknown>,
    system: string,
    user: string
  ): Promise<T> {
    const res = await this.httpFetch(this.baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        response_format: { type: "json_object" },
        max_tokens: 4096,
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new LLMError(`DeepSeek ${res.status}: ${body.slice(0, 200)}`);
    }

    const data = (await res.json()) as ChatCompletion;
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new LLMError("empty completion");

    let json: unknown;
    try {
      json = JSON.parse(content);
    } catch {
      throw new LLMError("completion is not valid JSON");
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new LLMError(`schema validation failed: ${parsed.error.message}`);
    }
    return parsed.data as T;
  }
}
