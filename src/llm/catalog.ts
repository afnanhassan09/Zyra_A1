import fs from "node:fs/promises";
import path from "node:path";

export type CatalogTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

type ToolCatalog = {
  tools: CatalogTool[];
};

let cached: CatalogTool[] | null = null;

export async function loadToolCatalog(): Promise<CatalogTool[]> {
  if (cached) return cached;
  const raw = await fs.readFile(
    path.join(process.cwd(), "tools", "catalog.json"),
    "utf8",
  );
  const catalog = JSON.parse(raw) as ToolCatalog;
  cached = catalog.tools;
  return cached;
}

export function toOpenAiTools(tools: CatalogTool[]) {
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

export function toAnthropicTools(tools: CatalogTool[]) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}
