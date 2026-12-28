import { replaceWell } from "./plot-archive";
import { analysisOptions } from "./analysis-options.ts";
import type { SettingsChange } from "./AnalysisPreferences";
import type { PlotStatisticsState } from "./PlotStatistics";
import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { absoluteCount } from "./absolute-count";
import {
  countDraft,
  defaultInput,
  dilutionFactor,
  effectiveRow,
  nextVisibility,
  readAbsolute,
  specimenSamples,
  type AbsoluteDefaults,
  type AbsoluteInput,
  type CountDraft,
  type CountScope,
  type Visibility,
} from "./absolute-settings";
import type { Sample, Workspace } from "./types";
import NumberField from "./NumberField";
import { formatNumber } from "./display-number";
import "./styles/AnalysisTemplates.css";
import "./styles/AbsoluteSettings.css";

export function useAbsolute(well?: string) {
  const [settings, save] = useState(new Map<string, AbsoluteInput>());
  const [selected, edit] = useState<string>();
  const key = useCallback((id: string) => JSON.stringify([well, id]), [well]);
  const input = useCallback((id: string) => settings.get(key(id)), [settings, key]);
  const get = useCallback(
    (id: string) => {
      const row = input(id);
      return row?.volume === null ? undefined : row;
    },
    [input],
  );
  const commit = (rows: Map<string, AbsoluteInput>) => {
    save((old) => {
      const next = new Map(old);
      rows.forEach((setting, id) => next.set(key(id), setting));
      return next;
    });
    edit(undefined);
  };
  return {
    get,
    input,
    edit,
    commit,
    selected,
    // Keep existing samples on their previous dilution/unit when defaults
    // change, including samples for which no volume has been entered yet.
    pinDefaults: (samples: Sample[], defaults: AbsoluteDefaults) => {
      save((old) => {
        const next = new Map(old);
        for (const s of samples) if (!next.has(key(s.id))) next.set(key(s.id), defaultInput(defaults));
        return next;
      });
    },
    restore: (rows: Map<string, AbsoluteInput>, target?: string) => {
      const next = new Map(
        [...rows].map(([id, setting]) => [JSON.stringify([target, id]), setting] as const),
      );
      save((previous) => replaceWell(previous, target, next));
      edit(undefined);
    },
    reset: () => {
      save(new Map());
      edit(undefined);
    },
  };
}

function VisibilityCheck({
  value,
  change,
  zh,
}: {
  value: Visibility;
  change: (value: Visibility) => void;
  zh: boolean;
}) {
  const labels = zh
    ? { keep: "不变", show: "显示", hide: "隐藏" }
    : { keep: "No change", show: "Show", hide: "Hide" };
  return (
    <label>
      <input
        ref={(el) => {
          if (el) el.indeterminate = value === "keep";
        }}
        type="checkbox"
        name="visibility"
        checked={value === "show"}
        aria-checked={value === "keep" ? "mixed" : value === "show"}
        onChange={() => change(nextVisibility[value])}
      />
      {zh ? "图下绝对计数列" : "Abs. count column"} · {labels[value]}
    </label>
  );
}

export default function AbsoluteSettings({
  store,
  workspace,
  plotStats,
  changeOptions,
  zh,
}: {
  store: ReturnType<typeof useAbsolute>;
  workspace: Workspace;
  plotStats: Pick<PlotStatisticsState, "absoluteColumns">;
  changeOptions: SettingsChange;
  zh: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { samples } = workspace;
  const [rows, update] = useState(
    () =>
      new Map(samples.map((s) => [s.id, countDraft(store.input(s.id) ?? defaultInput(analysisOptions()))])),
  );
  const [source, select] = useState(store.selected!);
  const [scope, setScope] = useState<CountScope>("sample");
  const [visibility, change] = useState<Visibility>("keep");
  const [asDefault, setDefault] = useState(false);
  const close = () => store.edit(undefined);
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.querySelector<HTMLInputElement>("[data-selected]")?.focus();
  }, []);
  const owner = samples.find((s) => s.id === source);
  const same = specimenSamples(workspace, source);
  const targets = scope === "all" ? samples : scope === "specimen" ? same : owner ? [owner] : [];
  const ids = new Set(targets.map((s) => s.id));
  const sourceRow = rows.get(source);
  const ready =
    !!sourceRow && ids.has(source) && samples.length === rows.size && samples.every((s) => rows.has(s.id));
  const entries = ready
    ? [owner!, ...samples.filter((s) => s !== owner)].map((s) => {
        const selected = source === s.id;
        const linked = !selected && ids.has(s.id);
        const draft = rows.get(s.id)!;
        const row = effectiveRow(draft, sourceRow, linked);
        const value = readAbsolute(s.events, row);
        return { s, selected, linked, draft, row, value };
      })
    : [];
  const ok = ready && entries.every((e) => e.value !== undefined);
  function apply() {
    if (!ok) return;
    const row = entries[0].value!;
    const pending = new Map<string, AbsoluteInput>();
    for (const {
      s: { id },
      value,
    } of entries) {
      if (!value) return;
      const prior = store.input(id) ?? defaultInput(analysisOptions());
      if (value.volume !== prior.volume || value.dilution !== prior.dilution || value.unit !== prior.unit)
        pending.set(id, value);
    }
    if (asDefault) changeOptions({ dilution: row.dilution, unit: row.unit });
    plotStats.absoluteColumns(targets, visibility);
    store.commit(pending);
  }
  const switching = scope !== "sample";
  const name = (s: Sample) => (s.display_name ?? s.name) + " · " + s.id;
  const note = l(
    "Only dilution, unit and column visibility are shared. Enter acquired volume for each sample.",
    "只同步稀释倍数、单位和列显隐。采集体积逐样本填写。",
  );
  return (
    <dialog
      className="ff-preferences ff-analysis-dialog ff-absolute"
      ref={ref}
      aria-labelledby="abs-title"
      onCancel={close}
    >
      <header>
        <b id="abs-title">{l("Absolute count", "绝对计数")}</b>
        <button onClick={close} aria-label={l("Close", "关闭")}>
          <X size={15} />
        </button>
      </header>
      <section className="ff-analysis-content">
        {ready && (
          <>
            <div className="abs-scope">
              <label>
                {l("Source", "来源样本")}
                <select
                  name="source"
                  title={name(owner!)}
                  value={source}
                  onChange={(e) => {
                    select(e.target.value);
                    setScope("sample");
                    change("keep");
                    setDefault(false);
                    ref.current?.querySelector(".ff-analysis-list")?.scrollTo(0, 0);
                  }}
                >
                  {samples.map((s) => (
                    <option key={s.id} value={s.id}>
                      {name(s)}
                    </option>
                  ))}
                </select>
              </label>
              <label title={note}>
                {l("Apply to", "应用到")}
                <select name="scope" value={scope} onChange={(e) => setScope(e.target.value as CountScope)}>
                  <option value="sample">{l("This sample", "当前样本")}</option>
                  <option value="specimen" disabled={same.length < 2}>
                    {l("Same specimen", "同一标本")} · {same.length}
                  </option>
                  <option value="all" disabled={samples.length < 2}>
                    {l("All loaded", "全部已载入样本")} · {samples.length}
                  </option>
                </select>
              </label>
            </div>
            <div className="abs-options">
              <VisibilityCheck value={visibility} change={change} zh={zh} />
              <label
                title={l(
                  "Save this sample’s dilution and unit for new samples",
                  "使用来源样本的稀释倍数和单位",
                )}
              >
                <input
                  name="asDefault"
                  type="checkbox"
                  checked={asDefault}
                  onChange={(e) => setDefault(e.target.checked)}
                />
                {l("Set as default for new samples", "设为新样本默认值")}
              </label>
            </div>
            <div className="ff-analysis-list">
              <table>
                <thead>
                  <tr>
                    <th>{l("Sample", "样本")}</th>
                    <th>{l("Volume", "体积")} (µL)</th>
                    <th>{l("Dilution", "稀释倍数")}</th>
                    <th>{l("Unit", "单位")}</th>
                    <th>{l("All events", "全部事件")}</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(({ s, selected, linked, draft, row, value }) => {
                    const count = value?.volume === null ? null : absoluteCount(s.events, value);
                    const patch = (changes: Partial<CountDraft>) =>
                      update((prev) => new Map(prev).set(s.id, { ...draft, ...changes }));
                    return (
                      <tr
                        key={s.id}
                        aria-invalid={!value}
                        data-sample={s.id}
                        data-scope={selected ? "source" : linked ? "linked" : undefined}
                      >
                        <td title={name(s)}>{name(s)}</td>
                        <td>
                          <NumberField
                            data-selected={selected || undefined}
                            aria-label={s.name + " µL"}
                            inputMode="decimal"
                            value={row.volume}
                            placeholder="—"
                            onChange={(e) => patch({ volume: e.target.value })}
                          />
                        </td>
                        <td>
                          {!/[:：∶]/.test(row.dilution) && "1 ∶ "}
                          <NumberField
                            inputMode="decimal"
                            disabled={linked}
                            value={row.dilution}
                            title={l("Factor or 1:N, e.g. 10 or 1:10", "倍数或 1∶N，例如 10 或 1∶10")}
                            aria-invalid={dilutionFactor(row.dilution) === undefined}
                            onBlur={() => {
                              const factor = dilutionFactor(row.dilution);
                              if (factor !== undefined && !linked) patch({ dilution: String(factor) });
                            }}
                            aria-label={s.name + l(" dilution", "稀释倍数")}
                            onChange={(e) => patch({ dilution: e.target.value })}
                          />
                        </td>
                        <td>
                          <select
                            aria-label={s.name + l(" unit", "单位")}
                            value={row.unit}
                            disabled={linked}
                            onChange={(e) => patch({ unit: e.target.value as CountDraft["unit"] })}
                          >
                            {(["uL", "mL", "L"] as const).map((u) => (
                              <option key={u} value={u}>
                                /{u.replace("u", "µ")}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td title={count == null ? undefined : String(count)}>{formatNumber(count)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <small>
              {switching
                ? note
                : l("Acquired volume per sample · Leave blank for unknown", "实际采集体积 · 未知请留空")}
            </small>
          </>
        )}
        {!ok && (
          <div role="alert">
            {!ready
              ? l("Samples changed. Reopen this window.", "样本已变化，请重新打开。")
              : l("Enter volume > 0 and dilution ≥ 1.", "体积应大于 0，稀释倍数应不小于 1。")}
          </div>
        )}
      </section>
      <footer>
        <button onClick={close}>{l("Cancel", "取消")}</button>
        <button className="primary" disabled={!ok} onClick={apply}>
          {l("Apply", "应用")}
        </button>
      </footer>
    </dialog>
  );
}
