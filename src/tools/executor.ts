import type { RunStore } from "./store.js";
import {
  finishArgsSchema,
  getRoadmapArgsSchema,
  searchKbArgsSchema,
  updateRoadmapMonthArgsSchema,
} from "./args.js";
import type { ToolName, ToolOutcome } from "./types.js";
import { isToolName } from "./types.js";

const UNCONFIRMED_SAVE_MESSAGE =
  "update_roadmap_month blocked: confirmed must be true to persist changes. " +
  "Preview the update first with confirmed=false is not supported — call again with confirmed=true when the user has asked to save.";

function invalidArgs(message: string, details: unknown): ToolOutcome<never> {
  return { ok: false, error: "invalid_arguments", message, details };
}

export async function executeTool(
  store: RunStore,
  name: string,
  args: unknown,
): Promise<ToolOutcome> {
  if (!isToolName(name)) {
    return {
      ok: false,
      error: "unknown_tool",
      message: `Unknown tool: ${name}`,
    };
  }

  return dispatch(store, name, args);
}

async function dispatch(
  store: RunStore,
  name: ToolName,
  args: unknown,
): Promise<ToolOutcome> {
  switch (name) {
    case "get_user_profile":
      return { ok: true, data: store.profile };

    case "get_roadmap": {
      const parsed = getRoadmapArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs("Invalid get_roadmap arguments", parsed.error.flatten());
      }
      const roadmap = store.getRoadmap(parsed.data.roadmap_id);
      if (!roadmap) {
        return {
          ok: false,
          error: "not_found",
          message: `Roadmap not found: ${parsed.data.roadmap_id}`,
        };
      }
      return { ok: true, data: roadmap };
    }

    case "search_kb": {
      const parsed = searchKbArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs("Invalid search_kb arguments", parsed.error.flatten());
      }
      const hits = store.searchKb(parsed.data.query);
      return { ok: true, data: { query: parsed.data.query, results: hits } };
    }

    case "update_roadmap_month": {
      const parsed = updateRoadmapMonthArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs(
          "Invalid update_roadmap_month arguments",
          parsed.error.flatten(),
        );
      }

      const { roadmap_id, month, title, activities, confirmed } = parsed.data;

      if (!confirmed) {
        return {
          ok: false,
          error: "guardrail_blocked",
          message: UNCONFIRMED_SAVE_MESSAGE,
        };
      }

      const result = store.updateMonth(
        roadmap_id,
        month,
        title,
        activities,
      );
      if (!result) {
        return {
          ok: false,
          error: "not_found",
          message: `Roadmap or month not found: ${roadmap_id} month ${month}`,
        };
      }

      return {
        ok: true,
        data: {
          saved: true,
          roadmap_id,
          month,
          slug: result.slug,
        },
      };
    }

    case "finish": {
      const parsed = finishArgsSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs("Invalid finish arguments", parsed.error.flatten());
      }
      return { ok: true, data: { message: parsed.data.message } };
    }
  }
}
