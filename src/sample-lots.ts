import { isReagentLot, type ReagentLot } from "./reagent-lots.ts";
import type { Workspace, Sample } from "./types";
import { checkKey, maxKeys, savedNotes, noteChanges } from "./sample-annotations.ts";

// Project-only fields. Never infer the lot from the current default on reopen,
// and never substitute an analysis batch number for a reagent lot.
const idPrefix = "Lot ID · ";
const datePrefix = "Lot expiry · ";

export function lotFields(lots: ReagentLot[], existing: string[] = []): Record<string,string> {
  const result: Record<string,string> = {};
  const names = new Set(existing.map(k=>k.toUpperCase()));
  for (const lot of lots) {
    if(!isReagentLot(lot)) throw Error('Invalid reagent lot');
    const {type,id,expires}=lot;
    const key = idPrefix + type;
    const date = datePrefix + type;
    if (checkKey(key,[])!==key || checkKey(date,[])!==date ||
        names.has(key.toUpperCase()) || names.has(date.toUpperCase())) throw Error("Lot field conflict");
    names.add(key.toUpperCase());
    result[key]=id;
    if (expires) {
      names.add(date.toUpperCase());
      result[date]=expires;
    }
  }
  if(names.size>maxKeys) throw Error("Too many fields");
  return result;
}

export function sampleLots(sample: Pick<Sample,"annotations">): ReagentLot[] {
  const fields=sample.annotations?.keywords ?? {};
  return Object.entries(fields).flatMap(([key,id])=>{
    if(!key.startsWith(idPrefix)) return [];
    const type=key.slice(idPrefix.length), expires=fields[datePrefix+type];
    const lot = {type,id,...(expires!==undefined?{expires}:{})};
    return isReagentLot(lot) ? [lot] : [];
  });
}

export function planWithLots<T extends {keywords?:Record<string,string>}>(row:T, lots:ReagentLot[], zh=false):T {
  if (!lots.length) return row;
  try {
    return {...row,keywords:{...row.keywords,...lotFields(lots,Object.keys(row.keywords??{}))}};
  } catch {
    throw Error(zh?"试剂批号与关键字重名或超限，请检查关键字或取消勾选。":
      "Lot fields conflict or exceed the keyword limit. Review keywords or uncheck the lot.");
  }
}

export function newSampleLotChanges(before: Workspace | null | undefined, loaded: Workspace, expected: number, lots: ReagentLot[]) {
  if (!lots.length) return [];
  const prior = new Set(before?.samples.map(s=>s.id));
  const samples = loaded.samples.filter(s=>!prior.has(s.id));
  if (!expected || samples.length!==expected || loaded.samples.length!==prior.size+expected ||
      new Set(loaded.samples.map(s=>s.id)).size!==loaded.samples.length)
    throw Error("Unexpected FCS import selection");
  const subjects = samples.map(sample=>({sample}));
  const drafts = savedNotes(subjects);
  for (const sample of samples) {
    const draft = drafts.get(sample.id)!;
    const keys=[...Object.keys(draft.keywords),...Object.keys(draft.statistics??{})];
    Object.assign(draft.keywords,lotFields(lots,keys));
  }
  return noteChanges(subjects,drafts);
}
