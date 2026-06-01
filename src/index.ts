import "dotenv/config";
import express from "express";
import { readLlmConfig } from "./llm/client.js";
import roadmapCopilotRouter from "./routes/roadmap-copilot.js";

const app = express();
const port = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/ai/roadmap-copilot", roadmapCopilotRouter);

app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (err instanceof SyntaxError && "body" in err) {
      return res.status(400).json({ error: "invalid_json" });
    }
    console.error(err);
    return res.status(500).json({ error: "internal_error" });
  },
);

app.listen(port, () => {
  const llm = readLlmConfig();
  console.log(`roadmap-copilot listening on http://localhost:${port}`);
  if (llm) {
    console.log(`LLM: ${llm.provider} / ${llm.model}`);
  } else {
    console.warn(
      "LLM_API_KEY not set — POST /ai/roadmap-copilot/run uses rules fallback only",
    );
  }
});
