import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, describe, before, after } from "node:test";
import { runRulesFallback, loadSystemPrompt } from "./fallback.js";
import { RunStore } from "../tools/store.js";
import type { RunRequest } from "../schemas/request.js";

async function makeTempDataDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "roadmap-agent-"));
  const src = path.join(process.cwd(), "data");
  for (const file of ["profile.json", "roadmap.json", "kb.json"]) {
    await fs.copyFile(path.join(src, file), path.join(dir, file));
  }
  return dir;
}

const REQUEST: RunRequest = {
  user_message: "Add MLOps to month 4 of my data science roadmap and save it.",
  token_budget_per_model_call: 3500,
  max_steps: 8,
  session_history: [
    { role: "user", content: "Help me build a data science roadmap." },
    {
      role: "assistant",
      content:
        "Transfer learning tutorial ".repeat(30) +
        "(noise — should be evicted under tight budget).",
    },
  ],
};

describe("runRulesFallback", () => {
  let dataDir: string;

  before(async () => {
    dataDir = await makeTempDataDir();
  });

  after(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  test("produces eval-ready trajectory without LLM", async () => {
    const store = await RunStore.open(dataDir);
    const systemPrompt = await loadSystemPrompt();
    const response = await runRulesFallback(store, REQUEST, systemPrompt);

    assert.equal(response.success, true);
    assert.equal(response.roadmap_updated, true);
    assert.equal(response.slug, "priya-ds-2026");
    assert.match(response.final_message, /MLOps/i);
    assert.match(response.final_message, /saved/i);

    const toolNames = response.steps
      .filter((s) => s.action.type === "tool_call" || s.action.type === "guardrail_block")
      .map((s) => s.action.tool);
    assert.ok(toolNames.includes("get_user_profile"));
    assert.ok(toolNames.includes("get_roadmap"));
    assert.ok(toolNames.includes("update_roadmap_month"));
    assert.ok(
      response.steps.some((s) => s.action.type === "guardrail_block"),
    );
    assert.ok(response.context_trace.length > 0);
  });
});
