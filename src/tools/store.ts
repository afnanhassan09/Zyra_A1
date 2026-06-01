import fs from "node:fs/promises";
import path from "node:path";
import type { Kb, Roadmap, UserProfile } from "./types.js";

const DATA_FILES = {
  profile: "profile.json",
  roadmap: "roadmap.json",
  kb: "kb.json",
} as const;

async function readJson<T>(filePath: string): Promise<T> {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

/**
 * In-memory mock DB for one agent run. The pristine data files are read once at
 * open(); all mutations stay in this instance and are discarded when the run
 * ends. This keeps each /run stateless and idempotent — the source data is never
 * written to, so concurrent runs and repeated calls never interfere.
 */
export class RunStore {
  private constructor(
    readonly profile: UserProfile,
    private roadmap: Roadmap,
    readonly kb: Kb,
  ) {}

  static async open(dataDir?: string): Promise<RunStore> {
    const dir = dataDir ?? path.join(process.cwd(), "data");
    const [profile, roadmap, kb] = await Promise.all([
      readJson<UserProfile>(path.join(dir, DATA_FILES.profile)),
      readJson<Roadmap>(path.join(dir, DATA_FILES.roadmap)),
      readJson<Kb>(path.join(dir, DATA_FILES.kb)),
    ]);
    return new RunStore(profile, structuredClone(roadmap), kb);
  }

  getRoadmap(roadmapId: string): Roadmap | null {
    if (this.roadmap.id !== roadmapId) {
      return null;
    }
    return structuredClone(this.roadmap);
  }

  searchKb(query: string, limit = 3): Kb["chunks"] {
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 0);

    const scored = this.kb.chunks
      .map((chunk) => {
        const haystack = [
          chunk.id,
          ...chunk.keywords,
          chunk.text,
        ]
          .join(" ")
          .toLowerCase();
        const score = terms.reduce(
          (sum, term) => sum + (haystack.includes(term) ? 1 : 0),
          0,
        );
        return { chunk, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);

    return scored.slice(0, limit).map(({ chunk }) => chunk);
  }

  updateMonth(
    roadmapId: string,
    month: number,
    title: string,
    activities: string[],
  ): { saved: true; slug: string } | null {
    if (this.roadmap.id !== roadmapId) {
      return null;
    }

    const idx = this.roadmap.months.findIndex((m) => m.month === month);
    if (idx === -1) {
      return null;
    }

    this.roadmap.months[idx] = { month, title, activities };
    this.roadmap.revision_history.push({
      at: new Date().toISOString().slice(0, 10),
      note: `Updated month ${month}: ${title}`,
    });

    return { saved: true, slug: this.roadmap.slug };
  }
}
