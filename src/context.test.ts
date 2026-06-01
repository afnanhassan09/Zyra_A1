import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildContextPayload,
  ContextBudgetError,
} from "./context.js";

const SYSTEM = "You are a roadmap copilot.";
const USER = "Add MLOps to month 4 and save.";

describe("buildContextPayload", () => {
  test("assembles system, history, user, then in-run trajectory in order", () => {
    const { finalMessages } = buildContextPayload({
      budget: 3500,
      systemPrompt: SYSTEM,
      userMessage: USER,
      sessionHistory: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
      ],
      currentToolResults: [{ role: "tool", content: '{"slug":"priya-ds-2026"}' }],
    });

    // Chronological order: the user's request precedes the in-run trajectory
    // (tool calls/observations produced while answering it), so tool results
    // are the last thing the model sees, not a restated user request.
    assert.equal(finalMessages[0].role, "system");
    assert.equal(finalMessages[1].content, "Hello");
    assert.equal(finalMessages[2].content, "Hi there");
    assert.equal(finalMessages[3].role, "user");
    assert.equal(finalMessages[3].content, USER);
    assert.equal(finalMessages.at(-1)?.role, "tool");
  });

  test("evicts oldest history when budget is tight", () => {
    const longTutorial = "transfer learning ".repeat(200);
    const { traceStep, contextDecisionsText } = buildContextPayload({
      budget: 400,
      systemPrompt: SYSTEM,
      userMessage: USER,
      sessionHistory: [
        { role: "user", content: longTutorial },
        { role: "user", content: "Show month 3" },
        { role: "assistant", content: "Month 3 topics." },
      ],
      currentToolResults: [],
    });

    assert.ok(traceStep.context_evicted.length > 0);
    assert.match(contextDecisionsText, /Evicted history\[0\]:user/);
    assert.ok(traceStep.context_included.includes("user_message"));
  });

  test("throws when mandatory context exceeds budget", () => {
    assert.throws(
      () =>
        buildContextPayload({
          budget: 50,
          systemPrompt: "x".repeat(500),
          userMessage: USER,
          sessionHistory: [],
          currentToolResults: [{ role: "tool", content: "y".repeat(500) }],
        }),
      ContextBudgetError,
    );
  });

  test("traceStep matches schema shape", () => {
    const { traceStep } = buildContextPayload({
      budget: 3500,
      stepIndex: 2,
      systemPrompt: SYSTEM,
      userMessage: USER,
      sessionHistory: [],
      currentToolResults: [],
    });

    assert.equal(traceStep.step_index, 2);
    assert.equal(traceStep.token_budget, 3500);
    assert.ok(traceStep.tokens_used >= 0);
    assert.ok(Array.isArray(traceStep.context_decisions));
    assert.ok(traceStep.context_decisions[0].reason.length > 0);
  });
});
