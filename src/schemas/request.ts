import { z } from "zod";

export const historyMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  estimated_tokens: z.number().int().nonnegative().optional(),
});

export const runRequestSchema = z.object({
  user_message: z.string().min(1),
  session_history: z.array(historyMessageSchema).default([]),
  token_budget_per_model_call: z.number().int().positive().default(3500),
  max_steps: z.number().int().positive().default(8),
});

export type RunRequest = z.infer<typeof runRequestSchema>;
export type HistoryMessage = z.infer<typeof historyMessageSchema>;
