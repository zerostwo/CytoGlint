import BatchPercentile, { rankChoice } from "./BatchPercentile";
import { useState } from "react";
import { gateNames, type BatchSource, type Label } from "./batch-data";
import {
  populationMetrics,
  derivedMetrics,
  parameterNames,
  channelMetrics,
  maxFields,
  fieldId,
  fieldAdditionKey,
  type ChannelField,
} from "./batch-statistics";

export default function BatchChannelPicker({
  source,
  otherMetrics = [],
  l,
  fields,
  add,
  insert = false,
  specimen = false,
}: {
  source: BatchSource;
  otherMetrics?: string[];
  l: Label;
  fields: ChannelField[];
  add: (f: ChannelField) => void;
  insert?: boolean;
  specimen?: boolean;
}) {
  const gates = ["", ...gateNames(source.samples)];
  const [selected, setGate] = useState(() => gates.find((g) => parameterNames(source, g).length) ?? "");
  const [other, compare] = useState("");
  const [parameter, setParameter] = useState("");
  const [choice, setMetric] = useState<ChannelField["metric"] | "percentile">("median");
  const [text, setText] = useState("90");
  const used = [...otherMetrics, ...fields.map((f) => f.metric)];
  const rank = rankChoice(text, used);
  const metric = choice === "percentile" ? (rank ?? "p90") : choice;
  const [sampleName, setSample] = useState("");
  const populations = specimen || !insert ? populationMetrics(l) : [];
  const counts = metric === "absolute" || populations.some((m) => m.id === metric);
  const comparison = metric === "stainIndex";
  const alternatives = gates.filter((g) => g && g !== selected);
  const otherGate = alternatives.includes(other) ? other : alternatives[0];
  const params = parameterNames(source, selected).filter(
    (p) => !comparison || (!!otherGate && parameterNames(source, otherGate).includes(p)),
  );
  const field = {
    gate: selected,
    metric,
    ...(comparison ? { otherGate } : {}),
    ...(specimen ? { sampleName } : {}),
    parameter: counts ? "" : params.includes(parameter) ? parameter : (params[0] ?? ""),
  };
  // Formula insertion references the exact field ID, including gate order.
  const key = insert ? fieldId : fieldAdditionKey;
  const candidate = key(field);
  const duplicate = fields.some((f) => key(f) === candidate);
  return (
    <div className="bt-tools bt-channel-picker">
      {specimen && (
        <label>
          {l("Sample", "样本")}
          <select
            aria-label={l("Column sample", "列对应样本")}
            value={sampleName}
            onChange={(e) => setSample(e.target.value)}
          >
            <option value="">{l("All · mean", "全部 · 平均")}</option>
            {Array.from(new Set(source.samples.filter((s) => s.specimenId && s.name).map((s) => s.name))).map(
              (n) => (
                <option key={n}>{n}</option>
              ),
            )}
          </select>
        </label>
      )}
      <label>
        {l("Population", "群体")}
        <select
          value={selected}
          aria-label={l("Statistic population", "统计群体")}
          onChange={(e) => setGate(e.target.value)}
        >
          {gates
            .filter((g) => !comparison || g)
            .map((g) => (
              <option key={g} value={g}>
                {g || l("All events", "全部事件")}
              </option>
            ))}
        </select>
      </label>
      {comparison && (
        <label>
          {l("Compare with", "对比群体")}
          <select
            aria-label={l("Comparison gate", "对比门")}
            value={otherGate ?? ""}
            onChange={(e) => compare(e.target.value)}
          >
            {alternatives.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      )}
      {!counts && (
        <label>
          {l("Channel", "通道")}
          <select
            value={field.parameter}
            aria-label={l("Statistic channel", "统计通道")}
            onChange={(e) => setParameter(e.target.value)}
          >
            {params.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      )}
      <select
        value={choice}
        aria-label={l("Channel metric", "通道指标")}
        onChange={(e) => {
          setMetric(e.target.value as typeof choice);
          if (e.target.value === "stainIndex" && !selected) setGate(gates[1] ?? "");
        }}
      >
        {[
          ...populations,
          ...channelMetrics(source.saved, l, []),
          ...(!source.saved
            ? derivedMetrics(l).filter((m) => m.id !== "stainIndex" || gates.length >= 3)
            : []),
        ].map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
        {!source.saved && <option value="percentile">{l("Percentile…", "百分位…")}</option>}
      </select>
      {choice === "percentile" && <BatchPercentile l={l} used={used} text={text} set={setText} />}
      <button
        disabled={
          (choice === "percentile" && !rank) ||
          (comparison && (!selected || !otherGate)) ||
          (!counts && !field.parameter) ||
          (duplicate ? !insert : fields.length >= maxFields)
        }
        onClick={() => add(field)}
      >
        {insert
          ? l("Insert channel", "插入通道")
          : duplicate
            ? l("Already added", "已添加")
            : l("Add column", "添加列")}
      </button>
      {metric === "absolute" && !source.samples.some((s) => s.absolute) && (
        <small>{l("Set acquired volume in Absolute count.", "请先在绝对计数中填写采集体积。")}</small>
      )}
      {!counts && !params.length && (
        <small>{l("No recorded channels for this population.", "此群体没有已记录的通道。")}</small>
      )}
      {fields.length >= maxFields && <small>{l("Channel limit reached.", "已到通道列上限。")}</small>}
    </div>
  );
}
