export type ToolName =
  | "get_user_profile"
  | "get_roadmap"
  | "search_kb"
  | "update_roadmap_month"
  | "finish";

export const TOOL_NAMES: ToolName[] = [
  "get_user_profile",
  "get_roadmap",
  "search_kb",
  "update_roadmap_month",
  "finish",
];

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as string[]).includes(name);
}

export type UserProfile = {
  user_id: string;
  name: string;
  goal_track: string;
  active_roadmap_id: string;
  roadmap_slug: string;
  graduation_year: number;
};

export type RoadmapMonth = {
  month: number;
  title: string;
  activities: string[];
};

export type Roadmap = {
  id: string;
  slug: string;
  title: string;
  months: RoadmapMonth[];
  revision_history: { at: string; note: string }[];
  _comment?: string;
};

export type KbChunk = {
  id: string;
  keywords: string[];
  estimated_tokens: number;
  text: string;
};

export type Kb = {
  chunks: KbChunk[];
};

/** Structured outcome for agent loop — never throws for business/guardrail errors. */
export type ToolOutcome<T = unknown> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: "invalid_arguments" | "not_found" | "guardrail_blocked" | "unknown_tool";
      message: string;
      details?: unknown;
    };
