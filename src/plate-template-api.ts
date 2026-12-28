import { exportTemplate } from "./bridge";
import type { PlateSource } from "./plate-preview";
export type { PlateSource } from "./plate-preview";

// Transient, internal clipboard. Never serialize events, annotations or the system clipboard.
export async function copyPlateTemplates(ids: string[]): Promise<PlateSource[]> {
  if (!ids.length || ids.some((id) => !id) || new Set(ids).size !== ids.length)
    throw Error("Select distinct source and target samples");
  const sources: PlateSource[] = [];
  for (const sample_id of ids) {
    const template = await exportTemplate(sample_id);
    if (
      template.format !== "flowforge-analysis-template" ||
      template.version === 3 ||
      template.keywords !== undefined
    )
      throw Error("Invalid plate template");
    sources.push({ sample_id, template });
  }
  return sources;
}
