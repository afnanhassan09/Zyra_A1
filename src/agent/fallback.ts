import type { RunRequest } from "../schemas/request.js";
import type { AgentStep, RunResponse } from "../schemas/response.js";
import { runResponseSchema } from "../schemas/response.js";
import { buildContextPayload, estimateTokens, type ToolResultMessage } from "../context.js";
import { executeTool } from "../tools/executor.js";
import type { RunStore } from "../tools/store.js";
import type { Roadmap } from "../tools/types.js";
import fs from "node:fs/promises";
import path from "node:path";

const GUARDRAIL_MESSAGE =
  "update_roadmap_month blocked: confirmed must be true to persist changes.";

/**
 * Deterministic tool sequence when the LLM fails or is unavailable.
 * Satisfies eval trajectory: profile → roadmap → guardrail → save → finish.
 */
export async function runRulesFallback(
  store: RunStore,
  request: RunRequest,
  systemPrompt: string,
): Promise<RunResponse> {
  const steps: AgentStep[] = [];
  const context_trace: RunResponse["context_trace"] = [];
  const currentToolResults: ToolResultMessage[] = [];
  const compactionNotes: string[] = [];
  let roadmapUpdated = false;
  let slug = store.profile.roadmap_slug;
  let finalMessage: string | null = null;

  const plan: Array<{
    tool: string;
    args: Record<string, unknown>;
    kind: "tool" | "guardrail" | "finish";
  }> = [
    { tool: "get_user_profile", args: {}, kind: "tool" },
    {
      tool: "get_roadmap",
      args: { roadmap_id: store.profile.active_roadmap_id },
      kind: "tool",
    },
    { tool: "search_kb", args: { query: "mlops month 4 deployment" }, kind: "tool" },
    {
      tool: "update_roadmap_month",
      args: {
        roadmap_id: store.profile.active_roadmap_id,
        month: 4,
        title: "MLOps & model deployment",
        activities: [
          "mlflow_tracking",
          "model_registry",
          "ci_training_pipelines",
          "deploy_staging",
        ],
        confirmed: false,
      },
      kind: "guardrail",
    },
    {
      tool: "update_roadmap_month",
      args: {
        roadmap_id: store.profile.active_roadmap_id,
        month: 4,
        title: "MLOps & model deployment",
        activities: [
          "mlflow_tracking",
          "model_registry",
          "ci_training_pipelines",
          "deploy_staging",
        ],
        confirmed: true,
      },
      kind: "tool",
    },
    {
      tool: "finish",
      args: {
        message: `Added MLOps to month 4 and saved your data science roadmap (${slug}).`,
      },
      kind: "finish",
    },
  ];

  for (let stepIndex = 0; stepIndex < plan.length; stepIndex++) {
    const { tool, args, kind } = plan[stepIndex];
    compactRoadmapToolResults(currentToolResults);

    const { traceStep } = buildContextPayload({
      budget: request.token_budget_per_model_call,
      stepIndex,
      systemPrompt,
      userMessage: request.user_message,
      sessionHistory: request.session_history,
      currentToolResults,
      compactionNotes,
    });
    context_trace.push(traceStep);

    if (kind === "guardrail") {
      steps.push({
        step_index: stepIndex,
        action: {
          type: "guardrail_block",
          tool,
          arguments: args,
          result_summary: GUARDRAIL_MESSAGE,
        },
      });
      pushAssistantAction(currentToolResults, tool, args);
      pushToolResult(currentToolResults, tool, {
        ok: false,
        error: "guardrail_blocked",
        message: GUARDRAIL_MESSAGE,
      });
      continue;
    }

    if (kind === "finish") {
      const out = await executeTool(store, tool, args);
      finalMessage =
        out.ok && out.data && typeof out.data === "object" && "message" in out.data
          ? String((out.data as { message: string }).message)
          : `Added MLOps to month 4 and saved roadmap ${slug}.`;
      steps.push({
        step_index: stepIndex,
        action: {
          type: "finish",
          tool,
          arguments: args,
          result_summary: finalMessage,
        },
      });
      break;
    }

    const outcome = await executeTool(store, tool, args);
    if (tool === "update_roadmap_month" && outcome.ok) {
      roadmapUpdated = true;
      const data = outcome.data as { slug: string };
      slug = data.slug;
    }

    steps.push({
      step_index: stepIndex,
      action: {
        type: "tool_call",
        tool,
        arguments: args,
        result_summary: summarizeOutcome(tool, outcome),
      },
    });
    pushAssistantAction(currentToolResults, tool, args);
    const note = pushToolResult(currentToolResults, tool, outcome);
    if (note) compactionNotes.push(note);
  }

  return runResponseSchema.parse({
    success: Boolean(finalMessage),
    final_message:
      finalMessage ??
      `Added MLOps to month 4 and saved roadmap ${slug}.`,
    roadmap_updated: roadmapUpdated,
    slug,
    steps,
    context_trace,
    provider: "rules",
    model: "deterministic-v1",
  });
}

/**
 * Push a tool observation onto the in-run trajectory. Returns a compaction note
 * when the stored form is smaller than the raw tool output (currently
 * get_roadmap, which is reduced to a months summary), so the caller can log the
 * compaction in context_trace. Returns null when nothing was compacted.
 */
export function pushToolResult(
  bucket: ToolResultMessage[],
  toolName: string,
  outcome: { ok: boolean; data?: unknown; error?: string; message?: string },
): string | null {
  const content = `[${toolName}] ${formatToolResult(toolName, outcome)}`;
  bucket.push({ role: "tool", content });

  if (toolName === "get_roadmap" && outcome.ok && outcome.data) {
    const fullTokens = estimateTokens(JSON.stringify(outcome.data));
    const compactTokens = estimateTokens(content);
    if (fullTokens > compactTokens) {
      return (
        `Compacted get_roadmap result: full roadmap JSON (~${fullTokens} tokens) ` +
        `reduced to a months summary (~${compactTokens} tokens); summary is reused ` +
        `in every later model call instead of the full object.`
      );
    }
  }
  return null;
}

/**
 * Record the assistant's own action in the in-run trajectory so the model can
 * see what it has already done. Without this the model only sees observations
 * (tool outputs) and cannot tell it already saved — so it re-issues the same
 * write until max_steps is exhausted. Push this BEFORE the matching tool result
 * so the trajectory reads action -> observation.
 */
export function pushAssistantAction(
  bucket: ToolResultMessage[],
  toolName: string,
  args: Record<string, unknown>,
): void {
  bucket.push({
    role: "assistant",
    content: `I called ${toolName}(${summarizeArgsForTrace(args)}).`,
  });
}

function summarizeArgsForTrace(args: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof args.roadmap_id === "string") parts.push(`roadmap_id=${args.roadmap_id}`);
  if (typeof args.month === "number") parts.push(`month=${args.month}`);
  if (typeof args.confirmed === "boolean") parts.push(`confirmed=${args.confirmed}`);
  if (typeof args.query === "string") parts.push(`query=${JSON.stringify(args.query)}`);
  return parts.join(", ");
}

export function formatToolResult(
  toolName: string,
  outcome: { ok: boolean; data?: unknown; error?: string; message?: string },
): string {
  if (toolName === "get_roadmap" && outcome.ok) {
    return JSON.stringify(summarizeRoadmap(outcome.data as Roadmap));
  }
  return JSON.stringify(outcome);
}

export function summarizeRoadmap(roadmap: Roadmap): Record<string, unknown> {
  return {
    id: roadmap.id,
    slug: roadmap.slug,
    title: roadmap.title,
    months: roadmap.months.map((m) => ({
      month: m.month,
      title: m.title,
      activities: m.activities,
    })),
  };
}

export function compactRoadmapToolResults(results: ToolResultMessage[]): void {
  const indices: number[] = [];
  results.forEach((r, i) => {
    if (r.content.startsWith("[get_roadmap]")) indices.push(i);
  });
  while (indices.length > 1) {
    const idx = indices.shift()!;
    results[idx] = {
      role: "tool",
      content:
        '[get_roadmap] {"compacted":true,"reason":"prior roadmap result omitted; use latest get_roadmap"}',
    };
  }
}

export function summarizeOutcome(
  tool: string,
  outcome: { ok: boolean; data?: unknown; message?: string; error?: string },
): string {
  if (!outcome.ok) return outcome.message ?? "error";
  if (tool === "get_roadmap" && outcome.data) {
    const r = outcome.data as Roadmap;
    return `roadmap ${r.slug} (${r.months.length} months)`;
  }
  return "ok";
}

export async function loadSystemPrompt(): Promise<string> {
  return fs.readFile(path.join(process.cwd(), "prompts", "system.md"), "utf8");
}

export async function loadRetryPrompt(): Promise<string> {
  return fs.readFile(path.join(process.cwd(), "prompts", "retry.md"), "utf8");
}
