import { fileSample } from "./blank-planning.ts";
import { wellNames, type Direction } from "./plate-view.ts";
import { parseSpecimens, type SpecimenClip } from "./specimen-template.ts";
import { parseTemplateFile, type AnalysisTemplate } from "./template-file.ts";

export type PlanFile = "sample" | "specimen";
export type PlanTemplate = SpecimenClip | {
  name?: never;
  samples: [{ name?: never; template: AnalysisTemplate }];
};

export function readPlanTemplates(kind: PlanFile, text: string): PlanTemplate[] {
  if (kind === "specimen") return parseSpecimens(text);
  return parseTemplateFile(text).map((template) => {
    // Planned analyses need saved channel labels for later FCS mapping.
    if (!template.labels) throw Error("Missing template labels");
    return { samples: [{ template }] };
  });
}

export function orderedPlanWells(wells: string[], direction: Direction) {
  const order = new Map(wellNames(384, direction).map((well, i) => [well, i]));
  return [...wells].sort((a, b) => order.get(a)! - order.get(b)!);
}

// Never truncate a specimen or silently cycle a different specimen from a set.
// Reuse its frozen analyses, but keep each tube's custom keywords independent.
export function planTemplateRows(choice: PlanTemplate, count: number, includeKeywords: boolean) {
  const size = choice.samples.length;
  if (!size || count < size || count % size) return undefined;
  const slots = choice.samples.map(({ template }) => fileSample(template, includeKeywords));
  return Array.from({ length: count }, (_, i) => {
    const { template, keywords } = slots[i % size];
    return { template, ...(keywords ? { keywords: { ...keywords } } : {}) };
  });
}

// Only explicit names follow physical wells. Generated names and template tubes
// keep following the fill order, including when the user changes specimen size.
export function planNames(wells: string[], defaults: string[], edits: ReadonlyMap<string, string>) {
  return edits.size ? wells.map((well, i) => edits.get(well) ?? defaults[i]) : defaults;
}
