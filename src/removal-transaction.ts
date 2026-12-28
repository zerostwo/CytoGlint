import type { Workspace } from "./types";
import type { BlankRow } from "./plate-plans";
import type { AnalysisTemplate } from "./template-file";
import { removeSamples } from "./sample-removal.ts";
import { removeBranches, verifyBranchResult, type BranchRemoval } from "./branch-removal.ts";
import { eventSubsetIssue, subsetEvents, type SubsetRequest } from "./event-subset.ts";

export interface RemovalEngine {
  dispatch(command: string, payload: string): string;
  export_project(): string;
  import_project(text: string): string;
  free(): void;
}
export type RemovalRequest = {
  token: string;
  ids: string[];
  totals: number[];
  mode: "inside" | "outside" | "all" | "sample";
  subset?: SubsetRequest;
  branches?: BranchRemoval;
  zh: boolean;
};
export type PreparedRemoval = { workspace: Workspace; blanks: BlankRow[]; removed: string[] };
type Entry<E> = { engine: E; token: string; revision: number; redo: boolean };

function state(e: RemovalEngine): Workspace {
  return JSON.parse(e.dispatch("view", "{}"));
}

// Stage in a second analyzer. The current data, including edit/compensation
// history, remain live until the UI validates its pending wells and settings.
export class RemovalTransaction<E extends RemovalEngine> {
  private pending?: Entry<E>;
  private previous?: Entry<E>;
  private revision = 0;

  get token() {
    return this.previous?.token;
  }

  discard(token?: string) {
    if (this.pending && (!token || this.pending.token === token)) {
      this.pending.engine.free();
      this.pending = undefined;
    }
    if (this.previous && (!token || this.previous.token === token)) {
      this.previous.engine.free();
      this.previous = undefined;
    }
  }

  changed() {
    this.revision++;
    this.discard();
  }

  prepare(current: E, create: () => E, request: RemovalRequest): PreparedRemoval {
    const { token, ids, mode, totals, subset, branches, zh } = request;
    const old = state(current);
    const byId = new Map(old.samples.map(s => [s.id, s]));
    if (!token || this.pending || (!ids.length && !branches) || ids.length !== totals.length ||
        (branches !== undefined && (!branches || mode !== "sample" || subset)) ||
        new Set(ids).size !== ids.length ||
        ids.some((id, i) => !byId.has(id) || totals[i] !== byId.get(id)?.events)) {
      throw Error("Event selection changed.");
    }
    const data = JSON.parse(current.export_project());
    let project = data, blanks: BlankRow[] = [], removed: string[] = [];
    let retained: number | undefined;
    if (branches) {
      ({project, removed} = removeBranches(data, old, branches, ids, zh));
    } else if (mode === "inside" || mode === "outside") {
      if (!subset || ids.length !== 1 || subset.mode !== mode || subset.sample_id !== ids[0] ||
          subset.events !== totals[0]) throw Error("Event selection changed.");
      const issue = eventSubsetIssue(old, byId.get(ids[0])!, zh);
      if (issue) throw Error(issue);
      retained = subsetEvents(current, project, subset).retained;
      if (!retained || retained >= totals[0]) throw Error("Event selection unavailable.");
    } else if (mode === "sample" || mode === "all") {
      const templates = new Map<string, AnalysisTemplate>();
      if (mode === "all") {
        for (const id of ids) if (byId.get(id)?.plots.length) {
          templates.set(id, JSON.parse(current.dispatch("export_template", JSON.stringify({sample_id:id}))));
        }
      }
      ({project, blanks, removed} = removeSamples(data, old, ids, mode === "all" ? "clear" : "delete", templates, zh));
    } else throw Error("Event selection unavailable.");

    return this.stage(token, create, candidate => {
      const workspace: Workspace = JSON.parse(candidate.import_project(JSON.stringify(project)));
      const deleted = new Set(removed);
      const expected = old.samples.filter(s => !deleted.has(s.id));
      if (workspace.samples.length !== expected.length || expected.some((s,i) =>
        s.id !== workspace.samples[i].id || (retained != null && s.id === ids[0] ? retained : s.events) !== workspace.samples[i].events
      )) throw Error("Event selection changed.");
      if (branches) verifyBranchResult(project, workspace, zh);
      if (retained != null && subset) {
        const gate = workspace.samples.find(s => s.id === subset.sample_id)?.gates.find(g => g.id === subset.gate_id);
        if (!gate || gate.available === false || gate.count !== (mode === "inside" ? 0 : retained))
          throw Error("Event selection changed.");
      }
      return { workspace, blanks, removed };
    });
  }

  // Only a fully validated candidate may replace the current analyzer. Failed
  // preparation or cancellation must also leave the previous undo ticket valid.
  stage<T>(token: string, create: () => E, prepare: (candidate: E) => T): T {
    if (!token || this.pending || this.previous?.token === token) throw Error("Event selection changed.");
    const candidate = create();
    try {
      const result = prepare(candidate);
      this.pending = {engine:candidate, token, revision:this.revision, redo:false};
      return result;
    } catch (error) {
      candidate.free();
      throw error;
    }
  }

  switch(current: E, token: string, direction: "commit" | "undo" | "redo") {
    if (direction !== "commit" && direction !== "undo" && direction !== "redo")
      throw Error("Event selection changed.");
    const commit = direction === "commit";
    const entry = commit ? this.pending : this.previous;
    if (!entry || entry.token !== token || entry.revision !== this.revision ||
        (!commit && (this.pending || entry.redo !== (direction === "redo")))) throw Error("Event selection changed.");
    // Never reuse a drawing from the other analyzer on the worker boundary.
    const view = state(entry.engine);
    if (commit) {
      this.previous?.engine.free();
      this.pending = undefined;
    }
    this.previous = { engine: current, token, revision: this.revision, redo: direction === "undo" };
    return {engine: entry.engine, view};
  }
}
