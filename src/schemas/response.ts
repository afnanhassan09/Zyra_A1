import { z } from "zod";

export const contextDecisionSchema = z.object({
  reason: z.string(),
  block: z.string().optional(),
});

export const contextTraceStepSchema = z.object({
  step_index: z.number().int().nonnegative(),
  tokens_used: z.number().int().nonnegative(),
  token_budget: z.number().int().positive(),
  context_included: z.array(z.string()),
  context_evicted: z.array(z.string()),
  context_decisions: z.array(contextDecisionSchema).default([]),
});

export const stepActionSchema = z.object({
  type: z.enum(["tool_call", "finish", "guardrail_block", "error"]),
  tool: z.string().optional(),
  arguments: z.record(z.unknown()).optional(),
  result_summary: z.string().optional(),
});

export const agentStepSchema = z.object({
  step_index: z.number().int().nonnegative(),
  action: stepActionSchema,
});

export const runResponseSchema = z.object({
  success: z.boolean(),
  final_message: z.string(),
  roadmap_updated: z.boolean(),
  slug: z.string(),
  steps: z.array(agentStepSchema),
  context_trace: z.array(contextTraceStepSchema),
  provider: z.string(),
  model: z.string(),
});

export type RunResponse = z.infer<typeof runResponseSchema>;
export type ContextTraceStep = z.infer<typeof contextTraceStepSchema>;
export type AgentStep = z.infer<typeof agentStepSchema>;
