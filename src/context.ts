import { getEncoding } from "js-tiktoken";
import type { ContextTraceStep } from "./schemas/response.js";

const enc = getEncoding("cl100k_base");

/** Per-message overhead (role markers, formatting) on top of raw content tokens. */
const MESSAGE_OVERHEAD_TOKENS = 4;

export type ContextMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
};

export type SessionMessage = {
  role: "user" | "assistant";
  content: string;
};

export type ToolResultMessage = {
  role: string;
  content: string;
};

export type BuildContextPayloadInput = {
  budget: number;
  stepIndex?: number;
  systemPrompt: string;
  userMessage: string;
  sessionHistory: SessionMessage[];
  currentToolResults: ToolResultMessage[];
  /** Compaction events already applied to the in-run tool results (e.g. the
   * full get_roadmap JSON reduced to a months summary). Logged in the trace so
   * compaction is never silent. */
  compactionNotes?: string[];
};

export type BuildContextPayloadResult = {
  finalMessages: ContextMessage[];
  traceStep: ContextTraceStep;
  /** Plain-text audit of keep/evict decisions for this assembly. */
  contextDecisionsText: string;
};

export class ContextBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextBudgetError";
  }
}

function countTextTokens(text: string): number {
  return enc.encode(text).length;
}

/** Public token estimator so callers (e.g. compaction logging) measure tokens
 * the same way the budget does. */
export function estimateTokens(text: string): number {
  return countTextTokens(text);
}

function countMessageTokens(content: string): number {
  return countTextTokens(content) + MESSAGE_OVERHEAD_TOKENS;
}

function historyId(index: number, role: string): string {
  return `history[${index}]:${role}`;
}

function toolResultId(index: number, role: string): string {
  return `tool_result[${index}]:${role}`;
}

/**
 * Fit system prompt, mandatory tool results, user message, and as much session
 * history as possible into the token budget (newest history first).
 */
export function buildContextPayload(
  input: BuildContextPayloadInput,
): BuildContextPayloadResult {
  const {
    budget,
    stepIndex = 0,
    systemPrompt,
    userMessage,
    sessionHistory,
    currentToolResults,
    compactionNotes = [],
  } = input;

  const systemTokens = countTextTokens(systemPrompt);
  const userTokens = countMessageTokens(userMessage);

  const toolResultEntries = currentToolResults.map((msg, i) => ({
    id: toolResultId(i, msg.role),
    role: normalizeToolRole(msg.role),
    content: msg.content,
    tokens: countMessageTokens(msg.content),
  }));
  const toolResultsTokens = toolResultEntries.reduce((sum, e) => sum + e.tokens, 0);

  const mandatoryTokens = systemTokens + userTokens + toolResultsTokens;
  let remainingBudget = budget - mandatoryTokens;

  if (remainingBudget < 0) {
    throw new ContextBudgetError(
      `Token budget ${budget} is too small for mandatory context ` +
        `(system=${systemTokens}, user_message=${userTokens}, ` +
        `tool_results=${toolResultsTokens}; need ${mandatoryTokens}).`,
    );
  }

  const keptHistory: SessionMessage[] = [];
  const keptIndices = new Set<number>();
  const evicted: string[] = [];
  const decisionLines: string[] = [
    `Mandatory: system (${systemTokens} tokens), user_message (${userTokens} tokens), ` +
      `${toolResultEntries.length} tool result(s) (${toolResultsTokens} tokens).`,
    ...compactionNotes,
  ];

  for (let i = sessionHistory.length - 1; i >= 0; i--) {
    const turn = sessionHistory[i];
    const turnTokens = countMessageTokens(turn.content);
    const id = historyId(i, turn.role);

    if (turnTokens <= remainingBudget) {
      keptHistory.unshift(turn);
      keptIndices.add(i);
      remainingBudget -= turnTokens;
      decisionLines.push(`Kept ${id} (${turnTokens} tokens).`);
    } else {
      evicted.push(id);
      decisionLines.push(
        `Evicted ${id} (${turnTokens} tokens exceeds remaining ${remainingBudget}).`,
      );
    }
  }

  // Order matches chronology: the user's request comes before the in-run
  // trajectory (the tool calls/observations produced while answering it). This
  // keeps the latest context the model sees as "I just did X -> result", not a
  // re-statement of the original request — otherwise the model treats the
  // trailing user_message as an unfulfilled instruction and loops.
  const contextIncluded: string[] = ["system"];
  for (const i of [...keptIndices].sort((a, b) => a - b)) {
    const turn = sessionHistory[i];
    contextIncluded.push(historyId(i, turn.role));
  }
  contextIncluded.push("user_message");
  for (const entry of toolResultEntries) {
    contextIncluded.push(entry.id);
  }

  const finalMessages: ContextMessage[] = [
    { role: "system", content: systemPrompt },
    ...keptHistory.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
    { role: "user", content: userMessage },
    ...toolResultEntries.map((e) => ({
      role: e.role,
      content: e.content,
    })),
  ];

  const tokensUsed =
    systemTokens +
    userTokens +
    toolResultsTokens +
    keptHistory.reduce((sum, m) => sum + countMessageTokens(m.content), 0);

  const contextDecisionsText = decisionLines.join(" ");

  const traceStep: ContextTraceStep = {
    step_index: stepIndex,
    tokens_used: tokensUsed,
    token_budget: budget,
    context_included: contextIncluded,
    context_evicted: evicted,
    context_decisions: [{ reason: contextDecisionsText }],
  };

  return { finalMessages, traceStep, contextDecisionsText };
}

function normalizeToolRole(role: string): ContextMessage["role"] {
  if (role === "system" || role === "user" || role === "assistant" || role === "tool") {
    return role;
  }
  return "tool";
}
