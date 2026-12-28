import type { Label } from "./batch-data";
import type { MergeTarget } from "./merge-target";
import type { Workspace } from "./types";
import { mergeDestinations } from "./merge-target";
import "./styles/MergeWorkspace.css";

export default function MergeDestination({
  workspace,
  l,
  target,
  change,
  disabled,
}: {
  workspace: Workspace;
  l: Label;
  target: MergeTarget;
  change: (target: MergeTarget) => void;
  disabled: boolean;
}) {
  const { groups, specimens } = mergeDestinations(workspace);
  return (
    <div className="mw-destination">
      <label>
        {l("Specimen", "目标标本")}
        <select
          className="mw-target"
          disabled={disabled}
          value={target.flat ? "__flat" : (target.specimen ?? "")}
          onChange={(e) => {
            const id = e.target.value;
            if (id === "__flat") {
              change({ ...target, flat: true });
              return;
            }
            const parent = specimens.find((r) => r.node.id === id)?.node.parent_id;
            change({
              ...target,
              flat: false,
              specimen: id || null,
              parent: id ? (parent ?? null) : target.parent,
            });
          }}
        >
          {workspace.explicit_experiment_hierarchy === false && (
            <option value="__flat">{l("Current experiment · keep groups", "当前实验 · 保留分组")}</option>
          )}
          <option value="">{l("New specimen…", "新建标本…")}</option>
          {specimens.map(({ node, path }) => (
            <option key={node.id} value={node.id}>
              {path}
            </option>
          ))}
        </select>
      </label>
      {workspace.explicit_experiment_hierarchy === false && !target.flat && (
        <small className="mw-notice">
          {l(
            "Assigning a specimen converts existing compensation groups to tree scopes.",
            "指定标本将按实验树重新组织已有补偿分组。",
          )}
        </small>
      )}
      {!target.flat && !target.specimen && (
        <>
          <label>
            {l("Group", "组")}
            <select
              className="mw-parent"
              disabled={disabled}
              value={target.parent ?? ""}
              onChange={(e) => change({ ...target, parent: e.target.value || null })}
            >
              <option value="">{workspace.experiment_hierarchy?.name ?? l("Experiment", "实验")}</option>
              {groups.map(({ node, path }) => (
                <option value={node.id} key={node.id}>
                  {path}
                </option>
              ))}
            </select>
          </label>
          <label>
            {l("Specimen name", "标本名")}
            <input
              className="mw-specimen"
              aria-label={l("New specimen name", "新标本名称")}
              value={target.name}
              disabled={disabled}
              maxLength={32}
              onChange={(e) => change({ ...target, name: e.target.value })}
            />
          </label>
        </>
      )}
    </div>
  );
}
