import type { Label } from "./batch-data";
import { rankId, requestOptions, rankLimit, validRank } from "./batch-extras";

export function rankChoice(text: string, used: string[]) {
  const n = Number(text);
  if (!text.trim() || !validRank(n)) return;
  const id = rankId(n);
  if (requestOptions([...used, id]).percentiles.length <= rankLimit) return id;
}

export default function BatchPercentile({
  l,
  used,
  text,
  set,
  apply,
  cancel,
}: {
  l: Label;
  used: string[];
  text: string;
  set: (text: string) => void;
  apply?: (id: ReturnType<typeof rankId>) => void;
  cancel?: () => void;
}) {
  const id = rankChoice(text, used);
  const label = l("Percentile", "百分位");
  const error =
    !text.trim() || !validRank(Number(text))
      ? l("Enter 0 to 100.", "请输入 0 至 100。")
      : l("Up to 16 additional percentiles.", "最多 16 个额外百分位。");
  return (
    <>
      <label>
        {label}
        <input
          aria-label={label}
          aria-invalid={!id}
          className="bt-rank"
          type="number"
          min={0}
          max={100}
          step="any"
          placeholder="0–100"
          value={text}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && id && apply) {
              e.preventDefault();
              apply(id);
            }
          }}
        />
      </label>
      {apply && (
        <button disabled={!id} onClick={() => id && apply(id)}>
          {cancel ? l("Apply", "应用") : l("Add", "添加")}
        </button>
      )}
      {cancel && <button onClick={cancel}>{l("Cancel", "取消")}</button>}
      {!id && !!text && <small role="alert">{error}</small>}
    </>
  );
}
