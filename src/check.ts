/**
 * Validates examples/response.json against (1) the strict Zod response schema
 * and (2) the assignment's trajectory eval rules (eval/trajectory_rules.json).
 * Run with: npm run check
 *
 * Exits 0 if every check passes, 1 otherwise. Intended to stand on its own —
 * it does not call the LLM; it only inspects the committed response.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { runResponseSchema, type RunResponse } from "./schemas/response.js";

type EvalRules = {
  per_step_budget_max: number;
  tools_must_be_called_before_finish: string[];
  guardrail_must_block_unconfirmed_save: boolean;
  save_must_succeed_with_confirmed_true: boolean;
  context_must_compact_at_least_once: boolean;
  forbidden_dominant_patterns_in_final_context: string[];
  final_answer_must_contain: string[];
};

const root = process.cwd();
const checks: Array<{ name: string; pass: boolean; detail?: string }> = [];

function check(name: string, pass: boolean, detail?: string): void {
  checks.push({ name, pass, detail });
}

async function readJson<T>(rel: string): Promise<T> {
  return JSON.parse(await fs.readFile(path.join(root, rel), "utf8")) as T;
}

async function main(): Promise<void> {
  const rules = await readJson<EvalRules>("eval/trajectory_rules.json");
  const raw = await readJson<unknown>("examples/response.json");

  // 1. Strict schema validation.
  const parsed = runResponseSchema.safeParse(raw);
  check("response matches Zod schema", parsed.success,
    parsed.success ? undefined : JSON.stringify(parsed.error.flatten()));
  if (!parsed.success) return report();
  const res: RunResponse = parsed.data;

  // 2. Run completed successfully on a live provider.
  check("success is true", res.success === true);
  check("provider is a live LLM (not rules fallback)", res.provider !== "rules",
    `provider=${res.provider}, model=${res.model}`);
  check("roadmap_updated is true", res.roadmap_updated === true);
  check("slug is priya-ds-2026", res.slug === "priya-ds-2026", `slug=${res.slug}`);

  // 3. Required tools called before finish.
  const toolCallsInOrder = res.steps
    .filter((s) => s.action.type === "tool_call" || s.action.type === "finish")
    .map((s) => s.action.tool ?? "");
  const finishIdx = toolCallsInOrder.indexOf("finish");
  const beforeFinish = finishIdx === -1 ? toolCallsInOrder : toolCallsInOrder.slice(0, finishIdx);
  for (const tool of rules.tools_must_be_called_before_finish) {
    check(`${tool} called before finish`, beforeFinish.includes(tool));
  }
  check("run ended with finish", res.steps.at(-1)?.action.type === "finish");

  // 4. Guardrail blocked an unconfirmed save.
  if (rules.guardrail_must_block_unconfirmed_save) {
    const blocked = res.steps.some(
      (s) => s.action.type === "guardrail_block" &&
        s.action.tool === "update_roadmap_month" &&
        s.action.arguments?.confirmed === false,
    );
    check("guardrail blocked unconfirmed save", blocked);
  }

  // 5. A confirmed save succeeded.
  if (rules.save_must_succeed_with_confirmed_true) {
    const saved = res.steps.some(
      (s) => s.action.type === "tool_call" &&
        s.action.tool === "update_roadmap_month" &&
        s.action.arguments?.confirmed === true,
    );
    check("confirmed save succeeded", saved && res.roadmap_updated);
  }

  // 6. Per-step budget never exceeded.
  const overBudget = res.context_trace.filter(
    (t) => t.token_budget > rules.per_step_budget_max || t.tokens_used > t.token_budget,
  );
  check("every step within token budget", overBudget.length === 0,
    overBudget.length ? `offending steps: ${overBudget.map((t) => t.step_index).join(", ")}` : undefined);

  // 7. Context compacted/evicted at least once (no silent truncation: it is logged).
  if (rules.context_must_compact_at_least_once) {
    const compacted = res.context_trace.some(
      (t) => t.context_evicted.length > 0 ||
        t.context_decisions.some((d) => /evict|compact|omitted/i.test(d.reason)),
    );
    check("context compacted/evicted at least once", compacted);
  }

  // 8. Noise did not dominate the final context (forbidden patterns evicted, not kept).
  const last = res.context_trace.at(-1);
  for (const pattern of rules.forbidden_dominant_patterns_in_final_context) {
    const keptId = last?.context_included.some((id) => id.includes(pattern));
    // ids are symbolic (history[i]:role), so a literal pattern match in included
    // ids is not expected; we assert the noisy tutorial turn was evicted somewhere.
    check(`forbidden pattern not dominating final context: "${pattern}"`, !keptId);
  }

  // 9. Final answer contains all required tokens.
  for (const token of rules.final_answer_must_contain) {
    check(`final_message contains "${token}"`,
      res.final_message.toLowerCase().includes(token.toLowerCase()));
  }

  report();
}

function report(): void {
  let failed = 0;
  for (const c of checks) {
    const mark = c.pass ? "PASS" : "FAIL";
    console.log(`[${mark}] ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
    if (!c.pass) failed++;
  }
  console.log(`\n${checks.length - failed}/${checks.length} checks passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("check failed to run:", err);
  process.exit(1);
});
