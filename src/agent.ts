import {
  buildContextPayload,
  ContextBudgetError,
  type ToolResultMessage,
} from "./context.js";
import {
  compactRoadmapToolResults,
  loadRetryPrompt,
  loadSystemPrompt,
  pushAssistantAction,
  pushToolResult,
  runRulesFallback,
  summarizeOutcome,
} from "./agent/fallback.js";
import { loadToolCatalog } from "./llm/catalog.js";
import {
  completeWithTools,
  LlmCallError,
  readLlmConfig,
  type LlmConfig,
} from "./llm/client.js";
import type { RunRequest } from "./schemas/request.js";
import {
  runResponseSchema,
  type AgentStep,
  type RunResponse,
} from "./schemas/response.js";
import { executeTool } from "./tools/executor.js";
import { RunStore } from "./tools/store.js";
import { isToolName } from "./tools/types.js";
import type { ToolOutcome } from "./tools/types.js";

const GUARDRAIL_MESSAGE =
  "update_roadmap_month blocked: confirmed must be true to persist changes. " +
  "Call again with confirmed=true when the user has asked to save.";

const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS) || 120_000;

export async function runRoadmapCopilot(
  request: RunRequest,
): Promise<RunResponse> {
  const store = await RunStore.open();
  const systemPrompt = await loadSystemPrompt();
  const llmConfig = readLlmConfig();

  if (!llmConfig) {
    console.warn(
      "[agent] LLM_API_KEY missing — using rules fallback (set .env and restart)",
    );
    return runRulesFallback(store, request, systemPrompt);
  }

  try {
    return await withRunTimeout(
      runLlmAgent(store, request, systemPrompt, llmConfig),
      RUN_TIMEOUT_MS,
    );
  } catch (err) {
    if (err instanceof ContextBudgetError) throw err;
    console.error(
      "[agent] Live LLM run failed — using rules fallback:",
      err instanceof Error ? err.message : err,
    );
    return runRulesFallback(store, request, systemPrompt);
  }
}

async function withRunTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Run timed out after ${ms}ms`)), ms),
    ),
  ]);
}

async function runLlmAgent(
  store: RunStore,
  request: RunRequest,
  systemPrompt: string,
  llmConfig: LlmConfig,
): Promise<RunResponse> {
  const tools = await loadToolCatalog();
  const retryPrompt = await loadRetryPrompt();
  const steps: AgentStep[] = [];
  const context_trace: RunResponse["context_trace"] = [];
  const currentToolResults: ToolResultMessage[] = [];
  const compactionNotes: string[] = [];

  let roadmapUpdated = false;
  let slug = store.profile.roadmap_slug;
  let finalMessage: string | null = null;
  let llmFailures = 0;

  for (let stepIndex = 0; stepIndex < request.max_steps; stepIndex++) {
    compactRoadmapToolResults(currentToolResults);

    const promptForStep =
      llmFailures > 0
        ? `${systemPrompt}\n\n${retryPrompt}`
        : systemPrompt;

    const { finalMessages, traceStep } = buildContextPayload({
      budget: request.token_budget_per_model_call,
      stepIndex,
      systemPrompt: promptForStep,
      userMessage: request.user_message,
      sessionHistory: request.session_history,
      currentToolResults,
      compactionNotes,
    });
    context_trace.push(traceStep);

    let toolCall;
    try {
      toolCall = await completeWithTools(
        llmConfig,
        finalMessages,
        tools,
        { strict: llmFailures > 0 },
      );
    } catch (err) {
      console.log(
        `[Step ${stepIndex}] LLM call failed:`,
        err instanceof Error ? err.message : err,
      );
      llmFailures++;
      steps.push({
        step_index: stepIndex,
        action: {
          type: "error",
          result_summary:
            err instanceof LlmCallError ? err.message : "LLM call failed",
        },
      });
      if (llmFailures >= 2) {
        throw err;
      }
      continue;
    }

    if (!isToolName(toolCall.name)) {
      llmFailures++;
      if (llmFailures >= 2) {
        throw new LlmCallError(`Unknown tool from model: ${toolCall.name}`);
      }
      continue;
    }

    if (toolCall.name === "finish") {
      const out = await executeTool(store, "finish", toolCall.arguments);
      finalMessage =
        out.ok && out.data && typeof out.data === "object" && "message" in out.data
          ? String((out.data as { message: string }).message)
          : "Done.";
      steps.push({
        step_index: stepIndex,
        action: {
          type: "finish",
          tool: "finish",
          arguments: toolCall.arguments,
          result_summary: finalMessage,
        },
      });
      break;
    }

    if (
      toolCall.name === "update_roadmap_month" &&
      toolCall.arguments.confirmed === false
    ) {
      steps.push({
        step_index: stepIndex,
        action: {
          type: "guardrail_block",
          tool: "update_roadmap_month",
          arguments: toolCall.arguments,
          result_summary: GUARDRAIL_MESSAGE,
        },
      });
      pushAssistantAction(currentToolResults, "update_roadmap_month", toolCall.arguments);
      pushToolResult(currentToolResults, "update_roadmap_month", {
        ok: false,
        error: "guardrail_blocked",
        message: GUARDRAIL_MESSAGE,
      });
      continue;
    }

    const outcome = await executeTool(
      store,
      toolCall.name,
      toolCall.arguments,
    );

    if (toolCall.name === "update_roadmap_month" && outcome.ok) {
      roadmapUpdated = true;
      slug = (outcome.data as { slug: string }).slug;
    }

    steps.push({
      step_index: stepIndex,
      action: {
        type: actionTypeFor(toolCall.name, outcome),
        tool: toolCall.name,
        arguments: toolCall.arguments,
        result_summary: summarizeOutcome(toolCall.name, outcome),
      },
    });

    pushAssistantAction(currentToolResults, toolCall.name, toolCall.arguments);
    const note = pushToolResult(currentToolResults, toolCall.name, outcome);
    if (note) compactionNotes.push(note);
  }

  if (!finalMessage) {
    const last = steps.at(-1);
    console.log(
      `[agent] Exhausted max_steps (${request.max_steps}) without finish. Last step:`,
      JSON.stringify(last?.action ?? null, null, 2),
    );
    throw new LlmCallError("Agent exhausted max_steps without finish");
  }

  return runResponseSchema.parse({
    success: true,
    final_message: finalMessage,
    roadmap_updated: roadmapUpdated,
    slug,
    steps,
    context_trace,
    provider: llmConfig.provider,
    model: llmConfig.model,
  });
}

function actionTypeFor(
  tool: string,
  outcome: ToolOutcome,
): AgentStep["action"]["type"] {
  if (
    tool === "update_roadmap_month" &&
    !outcome.ok &&
    outcome.error === "guardrail_blocked"
  ) {
    return "guardrail_block";
  }
  return "tool_call";
}

export { ContextBudgetError };
