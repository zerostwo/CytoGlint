import type { Workspace } from "./types";
import { copyPlateIdentities, templateSelection, type TemplateScope } from "./experiment-copy";
import { readPlateInfos, type PlateInfo } from "./plate-identity";
import type { AnalysisTemplate } from "./template-file";
import { readPlatePlans, readUnplaced, restoreWorkList, workListOrder, type BlankRow } from "./plate-plans";
import { restoreLayout, type WorkLayout } from "./work-list";
import { boundPresentation, isProjectFormat, splitPresentation } from "./project-presentation";
import { versionText, type Revision } from "./library";
import { exportTemplate, sampleDetails } from "./bridge";
import type { SampleDetail } from "./sample-details";

export type CopySource =
  | { kind: "current"; scope?: TemplateScope; workspace: Workspace; rows: BlankRow[]; layout: WorkLayout; plateIdentities?: PlateInfo[] }
  | { kind: "file"; file: File; template?: boolean }
  | { kind: "version"; revision: Revision };

// A source file and the empty draft are each read in their own analyzer.
// Neither can replace the active worker, its pending edits or its undo slot.
export class Reader {
  private next = 0;
  private worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
  private requests = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private closed = false;
  constructor(signal: AbortSignal) {
    this.worker.onmessage = ({ data }) => {
      const job = this.requests.get(data.id);
      if (!job) return;
      this.requests.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.result);
    };
    this.worker.onerror = () => this.stop();
    if (signal.aborted) this.stop();
    else signal.addEventListener("abort", () => this.stop(), {once:true});
  }
  private stop() {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const job of this.requests.values()) job.reject(new Error("Could not read the project."));
    this.requests.clear();
  }
  read<T>(command: "import_project" | "export_template" | "sample_details" | "import_fcs" | "set_plot_axes", payload: object, transfer: Transferable[] = []): Promise<T> {
    return new Promise((resolve,reject) => {
      if (this.closed) throw Error("Project reader closed.");
      const id = ++this.next;
      this.requests.set(id, {resolve:value=>resolve(value as T),reject});
      try { this.worker.postMessage({ id, command, payload }, transfer); }
      catch (e) { this.requests.delete(id); reject(e); }
    });
  }
}

export function readPlan(workspace: Workspace, presentation: unknown, zh: boolean) {
  const data = boundPresentation(workspace,presentation);
  const invalid = () => Error(zh ? "项目中的预排或样本信息不匹配。" : "The project plan does not match its samples.");
  if (presentation !== undefined && !data) throw invalid();
  const wells = readPlatePlans(data?.platePlans);
  const rows = restoreWorkList(wells,readUnplaced(data?.blankSamples,wells),data?.workListOrder);
  if (data?.workListOrder !== undefined && workListOrder(rows) !== data.workListOrder) throw invalid();
  const plateIdentities = readPlateInfos(data?.plateIdentities);
  return {workspace,rows,plateIdentities,layout:restoreLayout(workspace,rows,data?.workListLayout)};
}

async function open(reader: Reader, source: string, zh: boolean) {
  const { text, presentation } = splitPresentation(source);
  const workspace = await reader.read<Workspace>("import_project",{text});
  return readPlan(workspace,presentation,zh);
}

const treeShape = (w: Workspace) => JSON.stringify(w.experiment_hierarchy?.nodes.map(n =>
  [n.id,n.parent_id,n.kind,n.name,!!n.scope_enabled]
) ?? []);

// A copy generates new sample IDs and may reorder tubes. Compare the
// occupied positions and their assigned names independently of both.
function placements(workspace: Workspace, rows: BlankRow[]) {
  return JSON.stringify([...workspace.samples,...rows].flatMap(r => {
    if (!r.location) return [];
    const name = "display_name" in r ? r.display_name ?? r.name : r.name;
    return [JSON.stringify([r.location.plate,r.location.well,name])];
  }).sort());
}

// Never accept a data-bearing session as an empty copy, even on the receiving tab.
export function emptyExperiment(text: string) {
  if (typeof text !== "string") return false;
  try {
    const {session,format} = JSON.parse(text);
    return isProjectFormat(format) && session?.active_id === null &&
      Array.isArray(session.samples) && !session.samples.length &&
      Array.isArray(session.experiment_hierarchy?.nodes) &&
      session.experiment_hierarchy.nodes.every((n:{sample_ids:unknown;control:unknown}) =>
        !n.control && Array.isArray(n.sample_ids) && !n.sample_ids.length);
  } catch { return false; }
}

export async function copySource(source: CopySource, signal: AbortSignal, zh: boolean) {
  const reader = source.kind === "current" ? null : new Reader(signal);
  const text = source.kind === "file" ? await source.file.text() : undefined;
  if (source.kind === "file" && source.template && !emptyExperiment(text!))
    throw Error(zh ? "请选择不含事件的 CytoGlint 实验模板。" : "Select a CytoGlint experiment template without events.");
  const input = source.kind === "current" ? source : await open(reader!,
    source.kind === "file" ? text! : await versionText(source.revision,signal), zh);
  signal.throwIfAborted();
  const selection = source.kind === "current" && source.scope ?
    templateSelection(source.workspace,source.rows,source.layout,source.scope,zh) : undefined;
  const {workspace,rows,layout} = selection ?? input;
  const originals = copyPlateIdentities(input.workspace,input.rows,input.plateIdentities ?? [],zh);
  const plateIdentities = selection ? copyPlateIdentities(workspace,rows,originals,zh) : originals;
  const templates = new Map<string, Promise<AnalysisTemplate>>();
  const read = (id: string) => {
    signal.throwIfAborted();
    let value = templates.get(id);
    if (!value) {
      value = reader ? reader.read<AnalysisTemplate>("export_template",{sample_id:id}) : exportTemplate(id);
      templates.set(id,value);
      value.catch(()=>templates.delete(id));
    }
    return value;
  };
  let check: Reader | undefined;
  const verify = async (text: string) => {
    signal.throwIfAborted();
    const failure = () => Error(zh ? "新实验未通过重新打开检查。" : "The new experiment failed to reopen.");
    if (!emptyExperiment(text)) throw failure();
    const result = await open(check ??= new Reader(signal),text,zh);
    if (result.workspace.samples.length || result.workspace.active_id ||
        treeShape(workspace) !== treeShape(result.workspace) ||
        JSON.stringify(plateIdentities) !== JSON.stringify(result.plateIdentities) ||
        placements(workspace,rows) !== placements(result.workspace,result.rows) ||
        result.rows.length !== workspace.samples.length + rows.length) throw failure();
    return result.rows;
  };
  const details = (sample_ids:string[]) => {
    signal.throwIfAborted();
    return reader ? reader.read<SampleDetail[]>("sample_details",{sample_ids}) : sampleDetails(sample_ids);
  };
  return {workspace,rows,layout,plateIdentities,read,details,verify,name:selection?.name};
}
