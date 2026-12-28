import type { Label } from "./batch-data";
import type { TargetSelection, TemplateTarget } from "./batch-template-targets";
import "./styles/BatchTemplateTargets.css";

export function BatchTemplateTargets({
  targets,
  selected,
  change,
  disabled,
  l,
}: {
  targets?: TemplateTarget[];
  selected: TargetSelection;
  change: (value: TargetSelection) => void;
  disabled: boolean;
  l: Label;
}) {
  if (!targets?.length) return null;
  return (
    <div className="batch-template-targets">
      {targets.map(({ key, label, detail, choices }) => {
        const value = selected[key] ?? "";
        const missing = !choices.length;
        return (
          <label key={key}>
            <span>
              <strong>{label}</strong> · {detail}
            </span>
            <select
              data-template-target={key}
              aria-label={label}
              disabled={disabled || missing}
              value={value}
              onChange={(e) => change({ ...selected, [key]: e.currentTarget.value })}
            >
              <option value="">
                {missing ? l("No match", "无匹配") : l("Select target…", "请选择目标…")}
              </option>
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}
