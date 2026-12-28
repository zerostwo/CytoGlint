import { aliasIdentity } from "./channel-aliases.ts";
import { checkedTransfer, transferInput, type TransferPreview } from "./compensation-tree.ts";
import type { RemovalEngine, RemovalTransaction } from "./removal-transaction";
import { removalIssue, removalProjectIssue } from "./sample-removal.ts";
import type { TemplatePlan, TemplatePreview } from "./template-file";
import type { Sample, Workspace } from "./types";

type Transfer = { source: string; targets: string[] };
export type SampleTransferRequest = Transfer & {
  token: string;
  zh: boolean;
  // A specimen batches all targets for each donor. The first entry mirrors
  // the single-sample fields so a mismatched request cannot change its scope.
  transfers?: Transfer[];
};
export type PreparedSampleTransfer = { workspace: Workspace; matrix: boolean };

const stale = (zh: boolean) => Error(zh
  ? "样本或模板已变更，请重新选择。"
  : "Samples or template changed. Select again.");
const mismatched = (zh: boolean) => Error(zh
  ? "通道或标记不匹配，无法复制样本模板。"
  : "Channel names or labels differ. Cannot copy the sample template.");

function dispatch<T>(engine: RemovalEngine, command: string, input: unknown = {}): T {
  return JSON.parse(engine.dispatch(command, JSON.stringify(input)));
}

// A v1 analysis template omits unity gains. Compare in both directions to
// avoid silently retaining a different target gain, including on unused axes.
function gains(s: Sample) {
  return JSON.stringify(s.channels.flatMap((c, i) => {
    const gain = s.post_gain?.[i] ?? 1;
    return gain === 1 ? [] : [[c.name, gain]];
  }).sort());
}

function checkSelection(old: Workspace, request: SampleTransferRequest) {
  const { source, targets, zh, transfers = [{ source, targets }] } = request;
  if (!Array.isArray(transfers) || !transfers.length || !Array.isArray(targets)) throw stale(zh);
  const ids: string[] = [];
  for (const item of transfers) {
    if (!item || typeof item.source !== "string" || !Array.isArray(item.targets) || !item.targets.length ||
        ids.length + item.targets.length + 1 > old.samples.length) throw stale(zh);
    ids.push(item.source);
    for (const id of item.targets) {
      if (typeof id !== "string") throw stale(zh);
      ids.push(id);
    }
  }
  const first = transfers[0];
  if (source !== first.source || targets.length !== first.targets.length ||
      first.targets.some((id, i) => id !== targets[i])) throw stale(zh);
  // Check the union once, including hidden donor dependencies. A target
  // cannot be another pair's donor, and no sample can be written twice.
  const issue = removalIssue(old, ids, "delete", zh);
  if (issue) throw Error(issue);
  const byId = new Map(old.samples.map(s => [s.id, s]));
  for (const item of transfers) checkPair(byId, item, zh);
  return { transfers, byId, ids };
}

function checkPair(byId: Map<string, Sample>, { source, targets }: Transfer, zh: boolean) {
  const donor = byId.get(source)!;
  if (!donor.plots.length) throw Error(zh ? "源样本没有分析图。" : "The source sample has no plots.");
  const expected = gains(donor);
  for (const id of [source, ...targets]) {
    const sample = byId.get(id)!;
    if (sample.effective_compensation_source_id || sample.compensation_palette ||
        (sample.compensated && !sample.compensation_state))
      throw Error(zh ? "请选择独立的普通 FCS 样本。" : "Select independent, conventional FCS samples.");
    if (!donor.compensation_state && sample.compensation_state)
      throw Error(zh
        ? "源样本无补偿，目标已有补偿。请单独复制分析。"
        : "The source has no compensation and a target already does. Copy the analysis separately.");
    if (gains(sample) !== expected)
      throw Error(zh ? "样本的后增益不一致。" : "Sample post gains differ.");
  }
}

function copyMatrix(engine: RemovalEngine, old: Workspace, donor: Sample, byId: Map<string, Sample>,
                    { source, targets }: Transfer, zh: boolean) {
  const model = donor.compensation_state;
  const mapped = new Map<string, number[]>();
  if (!model) return mapped;
  const input = transferInput(old, { kind: "paste", source, ids: targets }, "independent");
  const preview = checkedTransfer(input, dispatch<TransferPreview>(engine, "preview_compensation_transfer", input), old);
  for (const row of preview.rows) {
    if (row.blocked) throw Error(row.blocked);
    if (row.link_before || row.link_after || row.channels.length !== model.channels.length) throw stale(zh);
    const target = byId.get(row.sample_id)!;
    const indices = row.channels.map((c, i) => {
      const from = donor.original_channels[c.source];
      const to = c.target === null ? undefined : target.original_channels[c.target];
      if (c.source !== model.channels[i] || c.target === null || from?.name !== c.name ||
          to?.name !== c.name || from.label !== to.label) throw mismatched(zh);
      return c.target;
    });
    mapped.set(target.id, indices);
  }
  engine.dispatch("apply_compensation_transfer", JSON.stringify({ ...input, base: preview.base }));
  return mapped;
}

// All writes are confined to a second analyzer. The caller validates report
// bindings against its final view before switching the same ticket into use.
export function prepareSampleTransfer<E extends RemovalEngine>(
  transaction: RemovalTransaction<E>, current: E, create: () => E, request: SampleTransferRequest,
): PreparedSampleTransfer {
  const { token, zh } = request;
  return transaction.stage(token, create, candidate => {
    const old = dispatch<Workspace>(current, "view");
    const { transfers, byId, ids } = checkSelection(old, request);
    const text = current.export_project();
    const issue = removalProjectIssue(JSON.parse(text), old, ids, zh);
    if (issue) throw Error(issue);
    candidate.import_project(text);
    if (old.emission_axis_preferences)
      candidate.dispatch("set_emission_axis_preferences", JSON.stringify(old.emission_axis_preferences));
    const recipients = new Map<string, { donor: Sample; channels?: number[] }>();
    let matrix = false;
    for (const item of transfers) {
      const { source, targets } = item;
      const donor = byId.get(source)!;
      const mapped = copyMatrix(candidate, old, donor, byId, item, zh);
      if (donor.compensation_state) matrix = true;
      for (const id of targets) recipients.set(id, { donor, channels: mapped.get(id) });

      const plan: TemplatePlan = { source_id: source, targets, mode: "replace" };
      const preview = dispatch<TemplatePreview>(candidate, "preview_template", plan);
      if (preview.mode !== plan.mode || preview.plot_count !== donor.plots.length ||
          preview.gate_count !== donor.gates.length || preview.targets.length !== targets.length) throw stale(zh);
      for (const [i, row] of preview.targets.entries()) {
        if (row.label_mismatches.length) throw mismatched(zh);
        if (row.sample_id !== targets[i] || row.keyword_changes?.length || row.gain_changes?.length ||
            row.plots_after !== preview.plot_count || row.gates_after !== preview.gate_count) throw stale(zh);
      }
      candidate.dispatch("apply_template", JSON.stringify(plan));
    }

    // Clear native per-step history only after every donor has succeeded.
    // Undo/redo swaps all changes and report bindings in a single action.
    const workspace: Workspace = JSON.parse(candidate.import_project(candidate.export_project()));
    if (workspace.active_id !== old.active_id || workspace.samples.length !== old.samples.length) throw stale(zh);
    for (const [i, after] of workspace.samples.entries()) {
      const before = old.samples[i];
      if (aliasIdentity(after) !== aliasIdentity(before) ||
          after.display_name !== before.display_name || JSON.stringify(after.location) !== JSON.stringify(before.location) ||
          JSON.stringify(after.annotations) !== JSON.stringify(before.annotations) ||
          JSON.stringify(after.post_gain) !== JSON.stringify(before.post_gain)) throw stale(zh);
      const target = recipients.get(after.id);
      if (!target) continue;
      const { donor, channels } = target;
      const expected = donor.compensation_state && { ...donor.compensation_state, channels };
      if (after.compensation_source_id || after.ordinary_source ||
          JSON.stringify(after.compensation_state) !== JSON.stringify(expected) ||
          after.plots.length !== donor.plots.length || after.gates.length !== donor.gates.length ||
          after.plots.some((p, j) => p.name !== donor.plots[j].name || p.kind !== donor.plots[j].kind) ||
          after.gates.some((g, j) => g.name !== donor.gates[j].name)) throw stale(zh);
    }
    return { workspace, matrix };
  });
}
