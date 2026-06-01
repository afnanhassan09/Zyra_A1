# Roadmap Copilot Agent API

A structured, tool-using AI agent endpoint for a student roadmap copilot. It runs
a ReAct loop with a live LLM (OpenAI or Anthropic), manages context within a token
budget, enforces a confirm-before-write guardrail, and returns strict
Zod-validated JSON. Falls back to a deterministic rules path when the LLM is
unavailable or misbehaves.

See **[DESIGN.md](./DESIGN.md)** for the harness, context policy, and failure modes.

## Setup

```bash
npm install
cp .env.example .env   # then add your key
```

## Environment variables


| Var              | Default                                     | Purpose                                                                              |
| ---------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| `LLM_PROVIDER`   | `openai`                                    | `openai` or `anthropic`                                                              |
| `LLM_API_KEY`    | —                                           | provider API key (**required for the live path**; if unset, the rules fallback runs) |
| `LLM_MODEL`      | `gpt-4o-mini` / `claude-3-5-haiku-20241022` | model id                                                                             |
| `LLM_TIMEOUT_MS` | `60000`                                     | per model-call timeout                                                               |
| `RUN_TIMEOUT_MS` | `120000`                                    | overall run timeout                                                                  |
| `PORT`           | `3000`                                      | server port                                                                          |


Secrets live only in `.env` (gitignored); `.env.example` documents the shape.

## Run

```bash
npm start
```

Then, in another shell:

```bash
curl -s -X POST http://localhost:3000/ai/roadmap-copilot/run \
  -H "Content-Type: application/json" \
  -d @examples/request.json | jq .
```

The request shape is in `examples/request.json`; a real live-run response is
committed at `examples/response.json`.

## Tests & checker

```bash
npm test       # unit tests: context budget logic, confirm guardrail, tools, fallback
npm run check  # validate examples/response.json against the Zod schema + eval rules
```

`npm run check` is offline — it inspects the committed response only, so the
example stands on its own without re-running the LLM.

## API

**POST** `/ai/roadmap-copilot/run` → `200` with:

`success`, `final_message`, `roadmap_updated`, `slug`, `steps`, `context_trace`
(per-step `tokens_used` / `token_budget` / `context_included` / `context_evicted` /
`context_decisions`), `provider`, `model`.

Error responses are structured: `400` (invalid request / budget exceeded),
`503` (LLM config), `500` (run failed).

## Tools

`executeTool(store, name, args)` implements the catalog (`tools/catalog.json`)
against an in-memory copy of `data/`:


| Tool                   | Behavior                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `get_user_profile`     | Returns `data/profile.json`                                                                            |
| `get_roadmap`          | Roadmap by `roadmap_id` (summarized in context, compaction logged)                                     |
| `search_kb`            | Keyword-ranked chunks from `data/kb.json`                                                              |
| `update_roadmap_month` | **Guardrail:** `confirmed:false` → `guardrail_blocked` (no write); `confirmed:true` → in-memory update |
| `finish`               | Returns the user-facing `final_message`                                                                |


`RunStore` is stateless and in-memory: every run reads pristine `data/` and
discards its mutations, so runs are isolated and idempotent (`data/` is never
written to).

## Layout

- `src/` — server, Zod schemas, agent loop, context policy, tools, checker
- `prompts/` — `system.md` (+ `retry.md`, the strict retry variant)
- `data/` — mock profile, roadmap, KB (read-only at runtime)
- `tools/catalog.json` — tool/function definitions
- `eval/trajectory_rules.json` — eval rules used by `npm run check`
- `examples/` — `request.json` and a live `response.json`

## Notes for reviewers

- **Hours spent:** 4 hours.
- **Hardest tradeoff:** how to represent agent history. The loop rebuilds the
context payload from scratch each step (clean for token budgeting) rather than
threading a provider-native multi-turn tool conversation. That meant the model
initially saw only tool *outputs*, never its own *actions*, and looped —
re-saving month 4 until `max_steps`. The fix was two-part: order the assembled
messages chronologically (in-run trajectory *after* the user message) and inject
synthetic `assistant` action lines so the model has a faithful record of what it
already did. The provider-native alternative (`tool_calls` / `tool_call_id`
pairing) is more "correct" but fights the per-call rebuild design; this approach
was the right altitude for the task.
- **Bonus (async jobs):** not in this repo — planned as a separate service.

