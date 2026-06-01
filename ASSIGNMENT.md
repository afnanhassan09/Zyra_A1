Take-Home Assignment — AI Engineer (Agent Platform)

Expected effort: Core 6–8 hours (one working day). Bonus +4–6 hours if attempted.
Language: TypeScript only. Do not over-engineer.
Mock data: use the starter-pack link provided in the form.
Submit one public GitHub repository (bonus is optional).


CORE ASSIGNMENT — Roadmap copilot agent API

Objective

Build a structured AI agent endpoint that runs a tool-using roadmap copilot for a student and returns strict JSON.

The goal is to evaluate your ability to combine live LLM tool calling, dynamic context management (the heart of this role), strict validation, fallback logic, and backend reliability—not framework trivia or hardcoded scripts.


Requirements

Endpoint

Build: POST /ai/roadmap-copilot/run

Input

The endpoint accepts student/session context (see mock data / scenarios/roadmap_mlops_save.json):

- user_message (e.g. "Add MLOps to month 4 of my data science roadmap and save it.")
- session_history (prior turns; includes intentional noise)
- token_budget_per_model_call (default 3500)
- max_steps (default 8)

Include examples/request.json in your repo (you may use the sample from mock data).

Output

Return strict JSON validated with Zod (or equivalent TypeScript schema library). Required fields:

- success (whether the run completed)
- final_message (user-facing answer)
- roadmap_updated (whether month 4 was saved)
- slug (roadmap slug, e.g. priya-ds-2026)
- steps (agent steps: tool calls, guardrail events, finish)
- context_trace (per step: tokens_used, token_budget, context_included, context_evicted, context_decisions)
- provider (LLM provider used)
- model (model id used)

Commit examples/response.json from a real live LLM run.

Agent behavior

- ReAct loop with a live LLM (OpenAI, Anthropic, Google, or any provider with tool/function calling).
- Implement tools from mock data catalog against mock data files: get_user_profile, get_roadmap, search_kb, update_roadmap_month, finish.
- Dynamic context policy before each model call: fit system prompt, history, user message, and in-run tool results into token_budget. No silent truncation—log evictions and compactions in context_trace.
- Confirm-before-write guardrail: block update_roadmap_month unless confirmed is true; return a clear tool error so the model can retry.

LLM config via environment variables (do not commit secrets): LLM_PROVIDER, LLM_API_KEY, LLM_MODEL.

AI and validation

- Provider-agnostic live LLM.
- Strict schema validation on HTTP response and tool arguments.
- Fallback: if model output is invalid, retry once with a stricter prompt; if still invalid, return a deterministic rules-based response (document in README).
- Timeout handling for LLM and overall request.
- Graceful error handling (structured 4xx/5xx bodies).

System design

Include DESIGN.md (2–4 pages): harness diagram, context prioritization policy, guardrail design, failure modes, what you would not do.

Runtime

Project must run with a single command (e.g. npm start or pnpm start).

Tests

At least 3 test cases:

1. Valid live run — committed examples/response.json passes your checker.
2. Invalid LLM output with fallback — test malformed output triggers retry and rules fallback.
3. Timeout or error path — structured response, no crash.

Plus unit tests (no network) for context budget logic and confirm guardrail.


Core deliverables

Public GitHub repository with:

- Source code
- README (setup, env vars, single run command, hours spent, hardest tradeoff)
- DESIGN.md
- examples/request.json and examples/response.json
- Prompt templates (system + strict retry variant)
- check script validating examples/response.json against mock data eval rules and your schema
- Tests (3 cases above)
- .env.example


Core bonus (optional)

- Prompt versioning
- Response metadata: latency_ms, fallback_used, retry_count, token usage per step
- Simple eval script: LLM path vs rules-only baseline on sample inputs
- MCP-shaped HTTP tool dispatcher


Core submission

Submit your public GitHub repository link.

We will not run your LLM during initial review; committed examples/response.json and tests must stand on their own.


BONUS ASSIGNMENT — Async roadmap copilot jobs

Complete core first.

Objective

Implement an async AI processing flow for the roadmap copilot, similar to production handling of longer agent runs.


Requirements

Endpoints

- POST /ai/roadmap-copilot/run/async — enqueue job (same input as sync)
- GET /ai/roadmap-copilot/jobs/:jobId — job status and final result when complete (same response schema as sync when status is completed)

Queue

- Redis and Bull or BullMQ, OR document a local in-memory fallback if Redis is not available.
- Persist job metadata and final output.
- Retry policy for transient failures.
- Dead-letter or error capture for permanent failures.
- Idempotency key support for duplicate submissions (header or body field).

Documentation

README section on queue architecture and failure handling.
One diagram: request → enqueue → worker → agent run → result (Mermaid in Markdown is fine).


Bonus deliverables

Same repository:

- Async routes and worker process
- README updates with diagram and how to run worker + Redis locally


Bonus bonus (optional)

- Observability: structured logs, per-job latency_ms, failure reason categories
- Replay utility for failed jobs


Bonus submission

Same GitHub repository link. Note in README if bonus is implemented.


Not required

Frontend UI, LangChain, LlamaIndex, CrewAI, cloud deploy.

Interview follow-up: be ready to explain context_trace evictions step by step from your example response.
