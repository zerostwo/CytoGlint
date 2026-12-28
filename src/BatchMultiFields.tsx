import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { gateNames, type Label, type BatchSource } from "./batch-data";
import { fieldCombinations } from "./batch-grid";
import {
  channelMetrics,
  populationMetrics,
  derivedMetrics,
  parameterNames,
  fieldAdditionKey,
  fieldInputs,
  needsChannel,
  maxFields,
  type ChannelField,
} from "./batch-statistics";
import { extraRank, type RankId } from "./batch-extras";
import { uniqueColumnName } from "./batch-column-draft";
import type { NumericInput } from "./batch-formula";
import { specimenColumns } from "./batch-column-options";
import BatchPercentile from "./BatchPercentile";

const values = (e: ChangeEvent<HTMLSelectElement>) => Array.from(e.target.selectedOptions, (o) => o.value);
export default function BatchMultiFields({
  source,
  l,
  fields,
  editing,
  initialName,
  columns,
  otherMetrics,
  specimen,
  apply,
  close,
}: {
  source: BatchSource;
  l: Label;
  fields: ChannelField[];
  editing: ChannelField[];
  specimen: boolean;
  otherMetrics: string[];
  initialName?: string;
  columns: NumericInput[];
  apply: (changes: ChannelField[], name?: string) => void;
  close: () => void;
}) {
  const edit = !!editing.length;
  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    editor.current?.querySelector<HTMLElement>(edit ? "input, select" : "select[multiple]")?.focus();
  }, [edit]);
  const current = editing.length === 1 ? editing[0] : undefined;
  const [name, setName] = useState(initialName ?? "");
  const [ranks, setRanks] = useState<RankId[]>([]);
  const [percentile, setPercentile] = useState<string>();
  const rankOpen = percentile !== undefined;
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (rankOpen) editor.current?.querySelector<HTMLInputElement>(".bt-rank")?.focus();
    else if (wasOpen.current) editor.current?.querySelector<HTMLButtonElement>("[data-add-percentile]")?.focus();
    wasOpen.current = rankOpen;
  }, [rankOpen]);
  const [gates, setGates] = useState<string[]>(current ? [current.gate] : edit ? [] : [""]);
  const [metrics, setMetrics] = useState<ChannelField["metric"][]>(
    current ? [current.metric] : edit ? [] : ["median"],
  );
  const [channels, setChannels] = useState<string[]>(current?.parameter ? [current.parameter] : []);
  const [samples, setSamples] = useState<string[]>(current?.sampleName !== undefined ? [current.sampleName] : edit ? [] : [""]);
  const sample = samples[0];
  const [other, setOther] = useState(current?.otherGate);
  const names = ["", ...gateNames(source.samples)];
  const params = parameterNames(source);
  const byGate = new Map<string, Set<string>>();
  const available = (gate: string) => {
    const cached = byGate.get(gate);
    if (cached) return cached;
    const channels = new Set(parameterNames(source, gate));
    byGate.set(gate, channels);
    return channels;
  };
  const options = [
    ...populationMetrics(l),
    ...channelMetrics(source.saved, l, [
      ...new Set([...fields.map((f) => f.metric), ...ranks].flatMap((m) => extraRank(m) ?? [])),
    ]),
    ...(!source.saved ? derivedMetrics(l).filter((m) => m.id === "absolute" || names.length >= 3) : []),
  ];
  const targets = editing.map((f) => metrics[0] ?? f.metric);
  const pair = !edit && metrics.includes("stainIndex");
  const needs = edit
    ? targets.some((id) => needsChannel(id) || id === "stainIndex")
    : pair || metrics.some(needsChannel);
  const stain = targets.includes("stainIndex");
  const newFields = edit
    ? editing.map((field, i) => {
        const metric = targets[i];
        return {
          ...field,
          metric,
          gate: gates[0] ?? field.gate,
          parameter: needsChannel(metric) || metric === "stainIndex" ? (channels[0] ?? field.parameter) : "",
          otherGate: metric === "stainIndex" ? (other ?? field.otherGate) : undefined,
          ...(specimen ? { sampleName: sample ?? field.sampleName } : {}),
        };
      })
    : specimen
      ? specimenColumns(source, samples, gates, metrics, channels)
      : fieldCombinations(gates, metrics, channels, (g) => [...available(g)], false, maxFields);
  const taken = new Set(fields.map(fieldAdditionKey));
  const result = edit ? newFields : newFields.filter((f) => !taken.has(fieldAdditionKey(f)));
  const overflow = newFields.length > maxFields || (!edit && fields.length + result.length > maxFields);
  const invalidPair = edit
    ? newFields.some((f) => f.metric === "stainIndex" && (!f.gate || !f.otherGate || f.gate === f.otherGate))
    : pair && (gates.length !== 2 || gates.includes(""));
  const single = newFields.length === 1 ? fieldInputs(newFields, source.saved, l)[0] : undefined;
  const alias = single ? name.trim() : "";
  const conflict = !uniqueColumnName(alias || (!edit && single?.name) || "", columns,
    current && fieldInputs([current], source.saved, l)[0].id);
  const invalid =
    conflict || overflow ||
    percentile !== undefined ||
    invalidPair ||
    (pair && !newFields.some((f) => f.metric === "stainIndex")) ||
    !result.length ||
    (!edit && needs && !channels.length) ||
    result.some(
      (f) =>
        (needsChannel(f.metric) || f.metric === "stainIndex") &&
        (!f.parameter ||
          !available(f.gate).has(f.parameter) ||
          (f.metric === "stainIndex" &&
            (!f.gate || !f.otherGate || f.otherGate === f.gate || !available(f.otherGate).has(f.parameter)))),
    );
  const advice = () => {
    if (conflict) return l("Choose a unique column name.", "请使用不重复的列名。");
    if (overflow) return l("Up to 64 custom columns", "最多 64 个自定义列");
    if (!edit && specimen && !samples.length) return l("Select a sample or All.", "请选择样本或全部。");
    if (invalidPair) return l("Select two different gates.", "请选择两个不同的门。");
    if (!edit && newFields.length && !result.length) return l("Already added", "已添加");
    if ((pair || stain) && invalid) return l("Select shared channels.", "请选择共有通道。");
    if (pair || stain) return l("Lower mean = negative gate per sample.", "各样本以均值较低的门为阴性。");
    if (current) return l("Formulas follow this column.", "引用此列的公式会同步更新。");
    if (edit) return l("Keep blank fields unchanged.", "未选的设置保持原值。");
    return l("Ctrl / Shift · Available combinations only", "Ctrl / Shift 多选 · 仅添加可用组合");
  };
  const select = (
    label: string,
    data: { id: string; name: string }[],
    current: string[],
    change: (arr: string[]) => void,
    multi = !edit,
  ) => (
    <label>
      {label}
      <select
        multiple={multi}
        size={multi ? 4 : 1}
        aria-label={label}
        value={multi ? current : current.length ? "#" + current[0] : ""}
        onChange={(e) => change(multi ? values(e) : e.target.value ? [e.target.value.slice(1)] : [])}
      >
        {!multi && (
          <option value="">{edit ? l("Keep current", "保持原值") : l("All · mean", "全部 · 平均")}</option>
        )}
        {data.map((o) => (
          <option key={o.id} value={multi ? o.id : "#" + o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
  const list = (values: string[]) => values.map((v) => ({ id: v, name: v || l("All events", "全部事件") }));
  return (
    <div className="bt-tools bt-multi" ref={editor} onKeyDown={e => {
      if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (rankOpen) setPercentile(undefined);
      else close();
    }}>
      {(!edit || current) && (
        <label className="bt-stat-name">
          {l("Column name", "列名")}
          <input
            value={single ? name : ""}
            disabled={!single || !result.length}
            aria-invalid={conflict}
            title={single?.name}
            aria-label={l("Column name", "列名")}
            maxLength={64}
            placeholder={single?.name ?? l("Automatic", "自动命名")}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
      )}
      {specimen &&
        select(
          l("Column sample", "列对应样本"),
          list([
            "",
            ...new Set(source.samples.filter((s) => s.specimenId && s.name).map((s) => s.name)),
          ]).map((m) => (m.id ? m : { ...m, name: l("All · mean", "全部 · 平均") })),
          samples,
          setSamples,
        )}
      {select(l("Populations", "群体列表"), list(names), gates, setGates)}
      {stain &&
        select(
          l("Comparison gate", "对比门"),
          list(names.slice(1)),
          other ? [other] : [],
          (arr) => setOther(arr[0]),
          false,
        )}
      {select(l("Statistics", "统计量列表"), options, metrics, (arr) => setMetrics(arr as typeof metrics))}
      {needs && select(l("Channels", "通道列表"), list(params), channels, setChannels)}
      {!source.saved && percentile !== undefined && (
        <BatchPercentile
          l={l}
          used={[...fields.map((f) => f.metric), ...otherMetrics, ...ranks]}
          text={percentile}
          set={setPercentile}
          apply={(id) => {
            setRanks([...new Set([...ranks, id])]);
            setMetrics(edit ? [id] : [...new Set([...metrics, id])]);
            setPercentile(undefined);
          }}
          cancel={() => setPercentile(undefined)}
        />
      )}
      <div>
        <button className="bt-confirm" disabled={invalid} onClick={() => {
          apply(result, alias === single?.name ? "" : alias);
          if (!edit) {
            setName("");
            editor.current?.querySelector<HTMLSelectElement>("select[multiple]")?.focus();
          }
        }}>
          {edit ? l("OK", "确定") : l("Add", "添加") + " (" + (newFields.length > maxFields ? maxFields + "+" : result.length) + ")"}
        </button>{" "}
        <button onClick={close}>{edit ? l("Cancel", "取消") : l("Close", "关闭")}</button>
        {!source.saved && percentile === undefined && (
          <button data-add-percentile="" onClick={() => setPercentile("")}>+ {l("Percentile", "百分位")}</button>
        )}
        <small role={conflict ? "alert" : undefined}>{advice()}</small>
      </div>
    </div>
  );
}
