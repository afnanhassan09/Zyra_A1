import assert from "node:assert/strict";
import { describe, test, before, after } from "node:test";
import { runRoadmapCopilot, ContextBudgetError } from "./agent.js";
import { runResponseSchema } from "./schemas/response.js";
import type { RunRequest } from "./schemas/request.js";

const BASE_REQUEST: RunRequest = {
  user_message: "Add MLOps to month 4 of my data science roadmap and save it.",
  token_budget_per_model_call: 3500,
  max_steps: 8,
  session_history: [],
};

// Test 2: invalid LLM output → retry → rules fallback
describe("LLM failure → rules fallback", () => {
  let savedKey: string | undefined;
  let savedProvider: string | undefined;

  before(() => {
    savedKey = process.env.LLM_API_KEY;
    savedProvider = process.env.LLM_PROVIDER;
    // Non-empty key forces the live path; unsupported provider makes
    // completeWithTools throw LlmConfigError on every call — no network needed.
    // After 2 failures the agent falls back to runRulesFallback.
    process.env.LLM_API_KEY = "test-key-not-real";
    process.env.LLM_PROVIDER = "unsupported-for-test";
  });

  after(() => {
    if (savedKey !== undefined) process.env.LLM_API_KEY = savedKey;
    else delete process.env.LLM_API_KEY;
    process.env.LLM_PROVIDER = savedProvider ?? "openai";
  });

  test("consistently failing LLM triggers rules fallback with valid schema response", async () => {
    const response = await runRoadmapCopilot(BASE_REQUEST);
    const parsed = runResponseSchema.safeParse(response);
    assert.ok(parsed.success, `schema invalid: ${JSON.stringify(!parsed.success && (parsed as { error: { flatten: () => unknown } }).error?.flatten())}`);
    assert.equal(parsed.data.provider, "rules", "should fall back to rules provider");
    assert.equal(parsed.data.success, true);
    assert.equal(parsed.data.roadmap_updated, true);
    assert.ok(
      parsed.data.steps.some((s) => s.action.type === "guardrail_block"),
      "fallback trajectory must include guardrail block step",
    );
  });
});

// Test 3: error path → structured response, no crash
describe("error paths → structured response, no crash", () => {
  let savedKey: string | undefined;

  before(() => {
    savedKey = process.env.LLM_API_KEY;
    delete process.env.LLM_API_KEY;
  });

  after(() => {
    if (savedKey !== undefined) process.env.LLM_API_KEY = savedKey;
  });

  test("token budget too small for mandatory context → ContextBudgetError (no crash)", async () => {
    await assert.rejects(
      () => runRoadmapCopilot({ ...BASE_REQUEST, token_budget_per_model_call: 30 }),
      (err: unknown) => {
        assert.ok(err instanceof ContextBudgetError, `expected ContextBudgetError, got ${String(err)}`);
        assert.match(err.message, /too small/i);
        return true;
      },
    );
  });

  test("run timeout fires → rules fallback, response still passes schema", async () => {
    const savedTimeout = process.env.RUN_TIMEOUT_MS;
    const savedProvider = process.env.LLM_PROVIDER;
    // 1ms timeout — fires before any real I/O can complete.
    // runRoadmapCopilot catches the timeout and routes to runRulesFallback.
    process.env.RUN_TIMEOUT_MS = "1";
    process.env.LLM_API_KEY = "test-key-not-real";
    process.env.LLM_PROVIDER = "openai";
    try {
      const response = await runRoadmapCopilot(BASE_REQUEST);
      const parsed = runResponseSchema.safeParse(response);
      assert.ok(parsed.success, "timeout fallback response failed schema validation");
      assert.equal(parsed.data.provider, "rules");
      assert.equal(parsed.data.success, true);
    } finally {
      if (savedTimeout !== undefined) process.env.RUN_TIMEOUT_MS = savedTimeout;
      else delete process.env.RUN_TIMEOUT_MS;
      if (savedKey !== undefined) process.env.LLM_API_KEY = savedKey;
      else delete process.env.LLM_API_KEY;
      process.env.LLM_PROVIDER = savedProvider ?? "openai";
    }
  });
});
