import { useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpToLine } from "lucide-react";
import { draftFields, newFormulaName, uniqueColumnName } from "./batch-column-draft";
import { formulaFields } from "./batch-column-options";
import BatchChannelPicker from "./BatchChannelPicker";
import { fieldInputs, fieldId, maxFields, type ChannelField } from "./batch-statistics";
import { fieldCells, type Label, type Cell, type BatchSource, type BatchSample } from "./batch-data";
import {
  compileFormulas,
  expressionLimit,
  FormulaExpressionError,
  formulaLimit,
  formulaEditPlan,
  formulaText,
  formulaTitle,
  reference,
  type NumericInput,
  type Formula,
} from "./batch-formula";

export default function BatchFormulaEditor({
  l,
  otherMetrics,
  initialId,
  aliases = [],
  columns = [],
  pending = false,
  requestMetrics,
  inputs: baseInputs,
  source,
  exampleSample,
  fields: initialFields,
  formulas,
  onChange,
  onClose,
  heat = false,
  example,
}: {
  l: Label;
  otherMetrics?: string[];
  initialId?: string;
  aliases?: NumericInput[];
  columns?: NumericInput[];
  pending?: boolean;
  requestMetrics?: (metrics: string[]) => void;
  inputs: NumericInput[];
  source?: BatchSource;
  exampleSample?: BatchSample;
  fields?: ChannelField[];
  formulas: Formula[];
  onChange: (f: Formula[], fields: ChannelField[]) => void;
  onClose: () => void;
  heat?: boolean;
  example?: Record<string, Cell>;
}) {
  const [localFields, setFields] = useState(initialFields ?? []);
  const fields = heat ? localFields : formulaFields(initialFields ?? [], localFields);
  const inputs = source ? [...baseInputs, ...fieldInputs(fields, source.saved, l)] : baseInputs;
  const make = (): Formula => {
    let n = 1;
    while (formulas.some((f) => f.id === "formula" + n)) n++;
    return { id: "formula" + n, name: "", expression: "", decimals: 2, format: "number", grouping: true };
  };
  const [draft, set] = useState<Formula>(() =>
    heat && formulas.length ? formulas[0] : (formulas.find((f) => f.id === initialId) ?? make()),
  );
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const [lastColumn, remember] = useState("");
  const grouping = useRef(draft.format !== "number" || draft.grouping);
  const editing = formulas.some((f) => f.id === draft.id);
  const [tooLong, warnLength] = useState(false);
  const tipId = useId();
  const caret = useRef<number | undefined>(undefined);
  // Restore the selection after React writes the controlled value. Waiting
  // another animation frame could overwrite a new selection or keystroke.
  useLayoutEffect(() => {
    if (caret.current === undefined || !input.current) return;
    const offset = caret.current;
    caret.current = undefined;
    input.current.focus();
    input.current.setSelectionRange(offset, offset);
  }, [draft]);
  const insert = (value: string, column?: string) => {
    const node = input.current;
    if (!node) return false;
    const start = node.selectionStart ?? draft.expression.length;
    const expression =
      draft.expression.slice(0, start) + value + draft.expression.slice(node.selectionEnd ?? start);
    if (!heat) warnLength(expression.length > expressionLimit);
    if (expression.length > expressionLimit) return false;
    if (!heat && column) remember(column);
    caret.current = start + value.length;
    set({ ...draft, expression });
    return true;
  };
  const insertColumn = (id: string) => insert(reference(id), id);
  const automatic = heat ? "" : newFormulaName(columns, formulas, draft.format, l);
  const name = draft.name.trim() || automatic;
  const validName =
    !!name && uniqueColumnName(formulaTitle({ ...draft, name }), columns, draft.id) &&
    !aliases.some(
      (c) =>
        c.name.trim().toLowerCase() === formulaTitle({ ...draft, name }).toLowerCase(),
    ) &&
    !inputs.some((c) => c.name.trim().toLowerCase() === name.toLowerCase());
  let error = "",
    preview = "";
  let location: FormulaExpressionError | undefined;
  let final: Formula[] = [];
  let requested = draftFields([], []);
  let dependents: Formula[] | undefined;
  const allowed = [...inputs];
  try {
    const plan = formulaEditPlan(formulas, draft.id, inputs, l);
    allowed.push(...plan.available);
    dependents = plan.dependents;
    final = plan.order({ ...draft, name });
    const copy = final.map((f) => (f.name ? f : { ...f, name: "·" }));
    const reads = compileFormulas(copy, inputs, l, heat);
    if (!heat) {
      requested = draftFields(fields, reads);
      const fresh = requested.referenced.filter(field => !initialFields?.some(c => fieldId(c) === fieldId(field)));
      // A draft can reference a not-yet-added channel while the other tab
      // uses up the remaining slots. Count committed columns exactly once.
      if (fresh.length + (initialFields?.length ?? 0) > maxFields)
        error = l("Up to 64 custom columns.", "最多 64 个自定义列。");
      else if (fresh.length && source && fieldInputs(fresh, source.saved, l).some(c => !uniqueColumnName(c.name, aliases)))
        error = l("Rename the existing column with this name.", "请先重命名同名列。");
    }
    if (example)
      preview = formulaText(
        reads[final.findIndex((f) => f.id === draft.id)](
          exampleSample ? { ...example, ...fieldCells(exampleSample, fields) } : example,
        ),
        draft,
      );
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    // A broken dependency or invalid settings may belong to a different
    // calculation. Never select their offsets in the expression being edited.
    if (!heat && e instanceof FormulaExpressionError && e.expression === draft.expression)
      location = e;
  }
  // Request the same measurements as the committed table. Keep the last
  // valid request while typing rather than restarting work on each operator.
  const metricsKey = draft.expression && error ? undefined : JSON.stringify(requested.requests);
  useLayoutEffect(() => {
    if (requestMetrics && metricsKey) requestMetrics(JSON.parse(metricsKey));
  }, [metricsKey, requestMetrics]);
  useLayoutEffect(() => () => requestMetrics?.([]), [requestMetrics]);

  const remaining = formulas.filter((f) => f.id !== draft.id);
  const used = !dependents || dependents.length > 0;
  const selected = allowed.find(c => c.id === lastColumn);
  const columnLabel = (c: NumericInput) => (aliases.find(a => a.id === c.id)?.name ?? c.name) + " · " + reference(c.id);
  const tip = tooLong
    ? l("Not inserted. Limit 512 characters.", "未插入。表达式最多 512 个字符。")
    : !validName && draft.name
      ? l("Choose a unique name.", "请使用不重复的名称。")
      : draft.expression
        ? error
        : "";
  const locate = location && tip === error ? () => {
    input.current?.focus();
    input.current?.setSelectionRange(location.start, location.end);
  } : undefined;
  const commit = () => {
    if (validName && !error)
      onChange(
        final,
        heat ? fields.filter((f) => final.some((c) => c.expression.includes(reference(fieldId(f))))) : requested.referenced,
      );
  };
  return (
    <div className="bt-formula" data-table-formula={!heat || undefined}
      onKeyDown={e => {
        if (heat || e.defaultPrevented || e.nativeEvent.isComposing || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}>
      <div className="bt-tools">
        {!heat && (
          <select
            aria-label={l("Edit formula", "编辑公式")}
            value={editing ? draft.id : ""}
            onChange={(e) => {
              const next = formulas.find((f) => f.id === e.target.value) ?? make();
              grouping.current = next.format !== "number" || next.grouping;
              remember("");
              warnLength(false);
              setFields(initialFields ?? []);
              set(next);
            }}
          >
            <option value="" disabled={formulas.length >= formulaLimit}>
              {l("New formula", "新增公式")}
            </option>
            {formulas.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
        <input
          aria-label={l("Formula name", "公式名")}
          maxLength={64}
          autoFocus={!heat}
          aria-invalid={!!draft.name && !validName}
          placeholder={automatic || l("Name", "名称")}
          value={draft.name}
          onChange={(e) => set({ ...draft, name: e.target.value })}
        />
        <select
          aria-label={l("Format", "格式")}
          value={draft.format}
          onChange={(e) => {
            const format = e.target.value as Formula["format"];
            if (draft.format === "number") grouping.current = draft.grouping;
            set({ ...draft, format, grouping: format === "number" && (heat || grouping.current) });
          }}
        >
          <option value="number">{l("Number", "数字")}</option>
          <option value="percent">{l("Percentage ×100", "百分比 ×100")}</option>
          {!heat && <option value="text">{l("Text", "文本")}</option>}
        </select>
        <label>
          {l("Decimals", "小数位")}{" "}
          <select
            disabled={draft.format === "text"}
            value={draft.decimals}
            onChange={(e) => set({ ...draft, decimals: Number(e.target.value) })}
          >
            {Array.from({ length: 9 }, (_, n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            disabled={draft.format !== "number"}
            checked={draft.grouping}
            onChange={(e) => set({ ...draft, grouping: e.target.checked })}
          />
          {l("Thousands separator", "千分位")}
        </label>
        <span className="bt-gap" />
        {editing && (
          <button
            disabled={used}
            title={
              dependents?.length
                ? l("Used by ", "引用此列的公式为 ") + dependents.map((f) => f.name).join(", ")
                : undefined
            }
            onClick={() => onChange(remaining, [])}
          >
            {l("Delete formula", "删除公式")}
          </button>
        )}
        <button onClick={onClose} data-formula-close="">
          {editing || heat ? l("Cancel", "取消") : l("Close", "关闭")}
        </button>
        <button className="bt-confirm" disabled={!validName || !!error} onClick={commit}>
          {editing ? heat ? l("Update formula", "更新公式") : l("OK", "确定") : l("Add formula", "添加公式")}
        </button>
      </div>
      {source && (
        <BatchChannelPicker
          source={source}
          otherMetrics={otherMetrics}
          fields={fields}
          l={l}
          insert
          add={(f) => {
            const id = fieldId(f);
            if (insertColumn(id) && !fields.some((c) => fieldId(c) === id)) setFields([...fields, f]);
          }}
        />
      )}
      <div className="bt-tools">
        <select
          aria-label={l("Insert statistic", "插入统计列")}
          title={selected && columnLabel(selected)}
          value={selected?.id ?? ""}
          onChange={(e) => {
            if (e.target.value) insertColumn(e.target.value);
            else remember("");
          }}
        >
          <option value="">{l("Insert statistic", "插入统计列")}</option>
          {allowed.map((c) => (
            <option key={c.id} value={c.id}>
              {columnLabel(c)}
            </option>
          ))}
        </select>
        {!heat && <button type="button" data-repeat-input=""
          disabled={!selected}
          title={l("Insert again", "再次插入") + (selected ? " · " + columnLabel(selected) : "")}
          aria-label={l("Insert again", "再次插入")} onClick={() => insertColumn(lastColumn)}>
          <ArrowUpToLine size={13} />
        </button>}
        {["+", "−", "×", "÷", "(", ")"].map((op, i) => (
          <button key={op} onClick={() => insert(["+", "-", "*", "/", "(", ")"][i])}>
            {op}
          </button>
        ))}
        {heat ? <input
          className="bt-expression"
          spellCheck={false}
          ref={node => { input.current = node; }}
          aria-label={l("Expression", "表达式")}
          aria-invalid={!!draft.expression && !!error}
          placeholder="[value] / [events]"
          maxLength={expressionLimit}
          value={draft.expression}
          onChange={(e) => set({ ...draft, expression: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
        /> : <textarea
          rows={2}
          className="bt-expression"
          spellCheck={false}
          ref={node => { input.current = node; }}
          aria-label={l("Expression", "表达式")}
          aria-invalid={!!draft.expression && !!error}
          placeholder={inputs.length ? "(" + reference(inputs[0].id) + " + 1) / 2" : l("Insert a statistic", "插入统计列")}
          maxLength={expressionLimit}
          value={draft.expression}
          aria-describedby={tip && (tooLong || tip === error) ? tipId : undefined}
          onChange={e => {
            warnLength(false);
            set({ ...draft, expression: e.target.value });
          }}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.defaultPrevented) return;
            e.preventDefault();
            if (!e.repeat) commit();
          }}
        />}
        {preview && (
          <output>
            {l("First row", "首行")} · {pending ? "…" : preview}
          </output>
        )}
      </div>
      {tip ? (
        <small role="alert" id={tipId} className={locate ? "bt-expression-error" : undefined}>
          {locate ? <>
            <span title={tip}>{tip}</span>
            <button type="button" data-locate-error="" onClick={locate}>
              {l("Locate", "定位")}
            </button>
          </> : tip}
        </small>
      ) : (
        <small>
          {l(
            "Missing inputs or division by zero leave a blank. Exports keep full precision.",
            "缺失值或除以零时留空，导出保留完整精度。",
          )}
        </small>
      )}
    </div>
  );
}
