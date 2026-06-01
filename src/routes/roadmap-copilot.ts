import { Router } from "express";
import { runRoadmapCopilot, ContextBudgetError } from "../agent.js";
import { runRequestSchema } from "../schemas/index.js";
import { LlmConfigError } from "../llm/client.js";

const router = Router();

router.post("/run", async (req, res) => {
  const parsed = runRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "invalid_request",
      details: parsed.error.flatten(),
    });
  }

  try {
    const response = await runRoadmapCopilot(parsed.data);
    return res.status(200).json(response);
  } catch (err) {
    if (err instanceof ContextBudgetError) {
      return res.status(400).json({
        error: "context_budget_exceeded",
        message: err.message,
      });
    }
    if (err instanceof LlmConfigError) {
      return res.status(503).json({
        error: "llm_config",
        message: err.message,
      });
    }
    console.error(err);
    return res.status(500).json({
      error: "agent_run_failed",
      message: err instanceof Error ? err.message : "Unknown error",
    });
  }
});

export default router;
