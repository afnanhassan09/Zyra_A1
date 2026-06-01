import type { ContextMessage } from "../context.js";
import { toAnthropicTools, toOpenAiTools, type CatalogTool } from "./catalog.js";

export type LlmConfig = {
  provider: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
};

export type LlmToolCall = {
  name: string;
  arguments: Record<string, unknown>;
};

export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConfigError";
  }
}

export class LlmCallError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "LlmCallError";
  }
}

export function readLlmConfig(): LlmConfig | null {
  const apiKey = process.env.LLM_API_KEY?.trim();
  if (!apiKey) return null;

  const provider = (process.env.LLM_PROVIDER ?? "openai").toLowerCase();
  const model =
    process.env.LLM_MODEL?.trim() ||
    (provider === "anthropic" ? "claude-3-5-haiku-20241022" : "gpt-4o-mini");
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS) || 60_000;

  return { provider, apiKey, model, timeoutMs };
}

export async function completeWithTools(
  config: LlmConfig,
  messages: ContextMessage[],
  tools: CatalogTool[],
  options?: { strict?: boolean },
): Promise<LlmToolCall> {
  if (config.provider === "anthropic") {
    return callAnthropic(config, messages, tools, options?.strict);
  }
  if (config.provider === "openai") {
    return callOpenAi(config, messages, tools, options?.strict);
  }
  throw new LlmConfigError(`Unsupported LLM_PROVIDER: ${config.provider}`);
}

async function callOpenAi(
  config: LlmConfig,
  messages: ContextMessage[],
  tools: CatalogTool[],
  strict?: boolean,
): Promise<LlmToolCall> {
  const openAiMessages = messages.map((m) => ({
    role: m.role === "tool" ? "user" : m.role,
    content:
      m.role === "tool"
        ? `Tool output:\n${m.content}`
        : m.content,
  }));

  const body = {
    model: config.model,
    messages: openAiMessages,
    tools: toOpenAiTools(tools),
    tool_choice: strict ? "required" : "auto",
    temperature: strict ? 0 : 0.2,
  };

  const res = await fetchWithTimeout(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    config.timeoutMs,
  );

  if (!res.ok) {
    const text = await res.text();
    throw new LlmCallError(`OpenAI error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        tool_calls?: Array<{
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
  };

  const toolCall = data.choices?.[0]?.message?.tool_calls?.[0]?.function;
  if (!toolCall?.name) {
    throw new LlmCallError("OpenAI returned no tool call");
  }

  return {
    name: toolCall.name,
    arguments: parseToolArguments(toolCall.arguments ?? "{}"),
  };
}

async function callAnthropic(
  config: LlmConfig,
  messages: ContextMessage[],
  tools: CatalogTool[],
  strict?: boolean,
): Promise<LlmToolCall> {
  const systemParts: string[] = [];
  const anthropicMessages: Array<{ role: "user" | "assistant"; content: string }> =
    [];

  for (const m of messages) {
    if (m.role === "system") {
      systemParts.push(m.content);
      continue;
    }
    if (m.role === "tool") {
      anthropicMessages.push({
        role: "user",
        content: `Tool output:\n${m.content}`,
      });
      continue;
    }
    anthropicMessages.push({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
    });
  }

  const body = {
    model: config.model,
    max_tokens: 1024,
    system: systemParts.join("\n\n"),
    messages: anthropicMessages,
    tools: toAnthropicTools(tools),
    tool_choice: strict ? { type: "any" } : { type: "auto" },
    temperature: strict ? 0 : 0.2,
  };

  const res = await fetchWithTimeout(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    config.timeoutMs,
  );

  if (!res.ok) {
    const text = await res.text();
    throw new LlmCallError(`Anthropic error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    content?: Array<{
      type: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
  };

  const toolUse = data.content?.find((b) => b.type === "tool_use");
  if (!toolUse?.name) {
    throw new LlmCallError("Anthropic returned no tool call");
  }

  return {
    name: toolUse.name,
    arguments: toolUse.input ?? {},
  };
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    throw new Error("not an object");
  } catch {
    throw new LlmCallError("Invalid tool arguments JSON from model");
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new LlmCallError(`LLM request timed out after ${timeoutMs}ms`, err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
