# DESIGN — Roadmap Copilot Agent

A single endpoint, `POST /ai/roadmap-copilot/run`, runs a tool-using ReAct agent
over mock student data and returns strict, schema-validated JSON. This document
covers the harness, the context policy (the core of the task), the
confirm-before-write guardrail, failure modes, and what I deliberately left out.

---

## 1. Harness

```mermaid
flowchart TD
  A[POST /ai/roadmap-copilot/run] --> B{runRequestSchema<br/>(Zod) valid?}
  B -- no --> B1[400 invalid_request]
  B -- yes --> C[runRoadmapCopilot]
  C --> D{LLM_API_KEY set?}
  D -- no --> R[runRulesFallback<br/>deterministic plan]
  D -- yes --> E[runLlmAgent<br/>ReAct loop, withRunTimeout]

  subgraph LOOP [ReAct loop · per step until max_steps]
    F[compact duplicate get_roadmap] --> G[buildContextPayload<br/>fit budget, log decisions]
    G --> H[completeWithTools<br/>OpenAI / Anthropic]
    H --> I{which tool?}
    I -- finish --> J[capture final_message, break]
    I -- update_roadmap_month<br/>confirmed=false --> K[guardrail_block<br/>push tool error]
    I -- other tool --> L[executeTool on RunStore]
    L --> M[push assistant action + tool observation<br/>+ compaction note]
    K --> F
    M --> F
  end

  E --> LOOP
  LOOP --> N[runResponseSchema.parse]
  R --> N
  E -. any error / no finish .-> R
  N --> O[200 JSON response]
```

**Key components**

| File | Responsibility |
|------|----------------|
| `routes/roadmap-copilot.ts` | HTTP boundary, request validation, structured 4xx/5xx |
| `agent.ts` | ReAct loop, guardrail enforcement, retry/fallback orchestration, run timeout |
| `context.ts` | Token-budgeted context assembly + decision logging |
| `llm/client.ts` | Provider-agnostic tool-calling (OpenAI + Anthropic), per-call timeout |
| `tools/executor.ts` + `tools/store.ts` | Tool dispatch over an in-memory mock DB |
| `agent/fallback.ts` | Deterministic rules path + trajectory/compaction helpers |
| `check.ts` | Validates `examples/response.json` against schema + eval rules |

---

## 2. Context prioritization policy

Before **every** model call, `buildContextPayload` reassembles the message list
to fit `token_budget_per_model_call` (default 3500). Tokens are measured with
`js-tiktoken` (`cl100k_base`) so our accounting matches the model's.

**Priority tiers**

1. **Mandatory (never evicted):** system prompt, the current `user_message`, and
   the in-run trajectory (tool calls + observations from this run). If these
   alone exceed the budget we throw `ContextBudgetError` → `400` rather than
   silently truncate.
2. **Evictable (best-effort, newest-first):** prior `session_history`. We walk
   history from newest to oldest and keep each turn only if it fits the
   remaining budget; anything that doesn't fit is recorded in `context_evicted`.
   This is what drops the deliberately noisy "transfer learning tutorial" turn
   when space is tight.

**Message ordering (chronological).** The assembled order is
`[system, …history, user_message, …in-run trajectory]`. Putting the trajectory
*after* the user message was the fix for an infinite-loop bug: when
`user_message` was last, a weak model (gpt-4o-mini) re-read it every step as an
unfulfilled instruction and re-issued the same save. With the trajectory last,
the model's most recent context is *"I called update_roadmap_month(confirmed=true)
→ saved"*, which lets it terminate with `finish`.

**Synthetic action lines.** Our loop rebuilds the payload each step rather than
threading a provider-native multi-turn thread, so the model would otherwise see
only *observations*, never its own *actions*. We inject an `assistant` line
(`"I called update_roadmap_month(month=4, confirmed=true)."`) before each tool
observation. Combined with the ordering above, this gives the model a faithful
record of what it has already done — the difference between looping to
`max_steps` and finishing in ~5 steps.

**Compaction (logged, not silent).** `get_roadmap` returns a large object; we
store it as a months-summary (id/slug/title + per-month title/activities,
dropping `revision_history`) and **log the reduction** in `context_decisions`
(`"Compacted get_roadmap result: ~268 → ~193 tokens…"`). Repeated `get_roadmap`
calls are de-duplicated to a single live copy via `compactRoadmapToolResults`.
Every keep/evict/compact decision is written to `context_trace[*].context_decisions`,
satisfying the "no silent truncation" requirement and making evictions
explainable step by step.

---

## 3. Guardrail — confirm before write

`update_roadmap_month` is the only state-mutating tool. The loop intercepts it
**before execution**: if `confirmed !== true`, it emits a `guardrail_block` step
and pushes a tool error (`guardrail_blocked`) back into the trajectory telling
the model to retry with `confirmed=true` once the user has asked to save. The
write only reaches `RunStore.updateMonth` on `confirmed=true`. The guardrail is
enforced in the agent loop *and* re-validated in the executor, so it holds on
both the live and rules paths. Unit tests cover both branches.

---

## 4. State model — stateless, in-memory `RunStore`

Each request calls `RunStore.open()`, which reads the pristine `data/*.json`
once and holds a `structuredClone` for the lifetime of that run. All mutations
stay in RAM and are discarded when the response is sent — nothing is written
back to disk. This makes the endpoint **stateless** (concurrent runs can't clobber
each other) and **idempotent** (re-running the same request always starts from
the same pristine roadmap, so the model never gets confused by leftover state
from a previous run). The `roadmap_updated`/`slug` fields come from the in-memory
update result, so dropping disk persistence doesn't change the response.

---

## 5. Failure modes & handling

| Failure | Handling |
|---------|----------|
| Invalid request body | `400 invalid_request` with Zod flatten details |
| Budget too small for mandatory context | `ContextBudgetError` → `400 context_budget_exceeded` |
| Model returns no/invalid tool call | Count failure; **retry once** with stricter prompt (`tool_choice:"required"`, temp 0, `prompts/retry.md` appended). The committed run shows this: an `error` step recovered into a successful save. |
| 2nd failure / unknown tool / no finish | Abort live path → **deterministic rules fallback** (documented trajectory: profile → roadmap → guardrail → save → finish) |
| LLM latency | Per-call `AbortController` timeout (`LLM_TIMEOUT_MS`, default 60s) |
| Whole run hangs | `withRunTimeout` races the run (`RUN_TIMEOUT_MS`, default 120s) → rules fallback |
| Unprovisioned key / config | `503 llm_config`; missing key short-circuits to rules fallback |
| Any uncaught error | `500 agent_run_failed`, structured body, no crash |

The response is always validated with `runResponseSchema.parse` before returning,
so a malformed internal result fails loudly rather than shipping bad JSON.

---

## 6. What I would not do

- **No provider-native multi-turn tool threading (`tool_calls`/`tool_call_id`).**
  The per-call rebuild + synthetic action lines is lossier but keeps context
  policy centralized in one place and is plenty for this task. The honest
  upgrade for production is real tool-message pairing.
- **No disk/DB persistence of the roadmap** — out of scope for a stateless sync
  endpoint; it only re-introduces the concurrency/idempotency problems. Durable
  job + result storage belongs in the async-jobs bonus.
- **No agent framework (LangChain/LlamaIndex/CrewAI).** The loop is ~120 lines
  and easier to reason about and test directly.
- **No streaming, multi-roadmap, or auth** — not required by the brief.
- **Eviction is newest-first by whole turn,** not semantic relevance ranking.
  Good enough here; a real system would score relevance and summarize rather
  than drop.
