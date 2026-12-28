import { zipSync, strToU8 } from "fflate";
import { gatingDocument } from "./gating-ml.ts";
import type { ExperimentHierarchy, Sample } from "./types.ts";

export interface GateFile {
  id: string;
  sample: string;
  specimen: string;
  well: string;
  name: string;
  count: number;
  xml?: string;
  helpers?: number;
  limited?: boolean;
  numbered?: boolean;
  unloaded?: boolean;
  error?: string;
}

function fileStem(value: string, limit = 224) {
  const name = value.normalize("NFC")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  // Leave room for a deduplication suffix and extension on 255-byte filesystems.
  let stem = "", bytes = 0;
  const utf8 = new TextEncoder();
  for (const c of name) {
    bytes += utf8.encode(c).length;
    if (bytes > limit) break;
    stem += c;
  }
  stem = stem.replace(/[. ]+$/, "") || "sample";
  return /^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(stem) ? "_" + stem : stem;
}

export function gateFiles(samples: Sample[], hierarchy: ExperimentHierarchy | undefined,
  ids: string[], zh: boolean, closedPolygons = true): GateFile[] {
  const byId = new Map(samples.map(s => [s.id, s]));
  const specimens = new Map<string, string>();
  for (const node of hierarchy?.nodes ?? []) {
    if (node.kind === "specimen") for (const id of node.sample_ids) specimens.set(id, node.name);
  }
  return Array.from(new Set(ids), id => {
    const sample = byId.get(id);
    const file: GateFile = {
      id, sample: sample?.display_name ?? sample?.name ?? id, name: "",
      specimen: specimens.get(id) ?? "", well: sample?.location?.well ?? "",
      count: sample?.gates.length ?? 0,
    };
    if (!sample) { file.unloaded = true; file.error = zh ? "未载入" : "Not loaded"; }
    else if (!sample.gates.length) file.error = zh ? "无门" : "No gates";
    else {
      try {
        const doc = gatingDocument(sample, undefined, zh, closedPolygons);
        file.xml = doc.xml;
        if (doc.limited) file.limited = true;
        if (doc.helpers.length) file.helpers = doc.helpers.length;
      }
      catch (e) { file.error = e instanceof Error ? e.message : String(e); }
    }
    return file;
  });
}

export type GateSuffix = ".gating.xml" | ".GatingML";

function gateFileStem(sample: string, specimen: string, well: string) {
  const encoder = new TextEncoder();
  const head = specimen ? fileStem(specimen, 80) + "_" : "";
  const tail = well ? "_" + fileStem(well, 24) : "";
  return head + fileStem(sample, 224 - encoder.encode(head+tail).length) + tail;
}

export function gateFileName(input: string, specimen: string, well: string, suffix: GateSuffix) {
  const value = input.trim().replace(/\.(?:gating\.xml|gatingml|xml)$/i, "");
  return value.replace(/[. ]/g, "") ? gateFileStem(value, specimen, well) + suffix : "";
}

export function nameGateFiles(files: GateFile[], specimen: boolean, well: boolean, suffix: GateSuffix = ".gating.xml") {
  // Keep names stable across checkbox edits. Unavailable rows reserve nothing,
  // and generated suffixes must not displace a real sample called e.g. Tube_2.
  const stems = files.map(file => file.xml && !file.error ?
    gateFileStem(file.sample, specimen ? file.specimen : "", well ? file.well : "") : "");
  const reserved = new Set(stems.map(stem => stem.toLowerCase()));
  const next = new Map<string, number>();
  return files.map((file, i) => {
    const stem = stems[i];
    if (!stem) return { ...file, name: "", numbered: false };
    let name = stem;
    const key = stem.toLowerCase();
    let n = next.get(key) ?? 1;
    if (n > 1) {
      do { name = stem + "_" + n++; }
      while (reserved.has(name.toLowerCase()));
    } else n++;
    next.set(key, n);
    return { ...file, name: name + suffix, numbered: name !== stem };
  });
}

export function gateZip(files: GateFile[]) {
  if (!files.length || files.some(file => !file.xml || !file.name || file.error))
    throw new Error("Invalid Gating-ML export selection");
  const entries = Object.fromEntries(files.map(file => [file.name, strToU8(file.xml!)]));
  if (Object.keys(entries).length !== files.length) throw new Error("Duplicate filename");
  return zipSync(entries, { level: 3 });
}
