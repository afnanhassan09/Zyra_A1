import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, describe, before, after } from "node:test";
import { executeTool } from "./executor.js";
import { RunStore } from "./store.js";
import type { UserProfile } from "./types.js";

async function makeTempDataDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "roadmap-copilot-"));
  const src = path.join(process.cwd(), "data");
  for (const file of ["profile.json", "roadmap.json", "kb.json"]) {
    await fs.copyFile(path.join(src, file), path.join(dir, file));
  }
  return dir;
}

describe("tools/executor", () => {
  let dataDir: string;
  let store: RunStore;

  before(async () => {
    dataDir = await makeTempDataDir();
    store = await RunStore.open(dataDir);
  });

  after(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  test("get_user_profile returns active roadmap id", async () => {
    const out = await executeTool(store, "get_user_profile", {});
    assert.equal(out.ok, true);
    if (out.ok) {
      const profile = out.data as UserProfile;
      assert.equal(profile.active_roadmap_id, "rdmp_9f2a");
      assert.equal(profile.roadmap_slug, "priya-ds-2026");
    }
  });

  test("get_roadmap returns full roadmap", async () => {
    const out = await executeTool(store, "get_roadmap", {
      roadmap_id: "rdmp_9f2a",
    });
    assert.equal(out.ok, true);
    if (out.ok) {
      assert.equal((out.data as { months: unknown[] }).months.length, 6);
    }
  });

  test("search_kb ranks MLOps chunk for mlops query", async () => {
    const out = await executeTool(store, "search_kb", { query: "mlops month 4" });
    assert.equal(out.ok, true);
    if (out.ok) {
      const results = (out.data as { results: { id: string }[] }).results;
      assert.ok(results.length > 0);
      assert.equal(results[0].id, "mlops_month4");
    }
  });

  test("guardrail blocks update when confirmed is false", async () => {
    const out = await executeTool(store, "update_roadmap_month", {
      roadmap_id: "rdmp_9f2a",
      month: 4,
      title: "MLOps",
      activities: ["mlflow", "model_registry"],
      confirmed: false,
    });
    assert.equal(out.ok, false);
    if (!out.ok) {
      assert.equal(out.error, "guardrail_blocked");
      assert.match(out.message, /confirmed must be true/i);
    }

    // Blocked write must not mutate the in-memory roadmap.
    const roadmap = store.getRoadmap("rdmp_9f2a");
    assert.equal(roadmap?.months[3].title, "Model tuning & ensembles");
  });

  test("confirmed update mutates the in-memory roadmap", async () => {
    const out = await executeTool(store, "update_roadmap_month", {
      roadmap_id: "rdmp_9f2a",
      month: 4,
      title: "MLOps & deployment",
      activities: ["mlflow", "model_registry", "ci_pipelines"],
      confirmed: true,
    });
    assert.equal(out.ok, true);
    if (out.ok) {
      assert.equal((out.data as { slug: string }).slug, "priya-ds-2026");
    }

    const roadmap = store.getRoadmap("rdmp_9f2a");
    assert.equal(roadmap?.months[3].title, "MLOps & deployment");
    assert.deepEqual(roadmap?.months[3].activities, [
      "mlflow",
      "model_registry",
      "ci_pipelines",
    ]);
  });

  test("finish returns message", async () => {
    const out = await executeTool(store, "finish", {
      message: "Done.",
    });
    assert.equal(out.ok, true);
    if (out.ok) {
      assert.equal((out.data as { message: string }).message, "Done.");
    }
  });

  test("rejects unknown tool", async () => {
    const out = await executeTool(store, "delete_everything", {});
    assert.equal(out.ok, false);
    if (!out.ok) assert.equal(out.error, "unknown_tool");
  });
});
