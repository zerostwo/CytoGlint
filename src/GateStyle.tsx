import { gateLabelHint } from "./analysis-options";
import { useState, useRef, useEffect, useMemo } from "react";
import { RotateCcw, X } from "lucide-react";
import { sourceInk } from "./NcfReview";
import { useI18n } from "./i18n";
import { allowsGateLabel, type PlotFormat } from "./plot-format";
import { isGeometricGate, type Gate, type Sample, type Workspace } from "./types";
import { useDisplayChannels } from "./AliasContext";
import { partitionNaming } from "./partition-rename";
import { GateLabelOptions } from "./GateLabelOptions";
import { resolveGateColor, showsEventColor, styleWithColor, type GateStyle } from "./gate-appearance";
import { copyGateStyles, copyGateOrders, type AnalysisCopy } from "./replacement-presentation";
import { GatePresets } from "./GatePalette";
import { archiveGateStyles, blackGateDefaults, restoreGateStyles } from "./style-archive";
import { useStyleMap } from "./use-style-map";

export type { GateStyle } from "./gate-appearance";
export type GateStyles = ReadonlyMap<string, GateStyle>;
export { showsEventColor };
export const gateColor = (id: string, f: PlotFormat, style?: GateStyle) =>
  resolveGateColor(id, f, style, sourceInk(id));

export function useGateStyles(workspace: Workspace | null | undefined, well: string | undefined, format: (plot: string) => PlotFormat) {
  const gateMap = useStyleMap<Map<string, GateStyle>>(well);
  const priorityMap = useStyleMap<string[]>(well);
  const { values: styles, update: change } = gateMap;
  const { values: allOrders, update: setOrders } = priorityMap;
  // Inactive IDs remain available to undo, but cannot enable the reset
  // command on a different graph with no custom precedence.
  const orders = useMemo(() => {
    if (!allOrders.size) return allOrders;
    const current = new Map<string, string[]>();
    for (const sample of workspace?.samples ?? []) {
      const order = allOrders.get(sample.id);
      if (!order?.length) continue;
      const live = new Set(sample.gates.map(g => g.id));
      const ids = order.filter(id => live.has(id));
      if (ids.length) current.set(sample.id, ids);
    }
    return current;
  }, [allOrders, workspace?.samples]);
  const [dialog, select] = useState<{ gate: Gate; well?: string }>();
  const target = dialog?.well === well ? dialog?.gate : undefined;
  const edit = (gate?: Gate) => select(gate ? { gate, well } : undefined);
  useEffect(() => {
    if (dialog && dialog.well !== well) select(undefined);
  }, [dialog, well]);
  return {
    styles,
    orders,
    blackDefaults: (after: Workspace) => {
      if (workspace) change(prev => blackGateDefaults(prev, workspace, after));
      return after;
    },
    copyAnalysis(replacement: AnalysisCopy) {
      change(old => copyGateStyles(old, replacement, sourceInk));
      setOrders(old => copyGateOrders(old, replacement));
    },
    order: (sample: string, ids: string[]) =>
      setOrders(old => {
        const live = new Set(workspace?.samples.find(s => s.id === sample)?.gates.map(g => g.id));
        const inactive = old.get(sample)?.filter(id => !live.has(id)) ?? [];
        return new Map(old).set(sample, [...ids, ...inactive]);
      }),
    patch: (sample: string, ids: string[], patch: GateStyle) =>
      change((prev) => {
        const map = new Map(prev.get(sample));
        const owner = patch.color ? workspace?.samples.find(s=>s.id===sample) : undefined;
        const plots = owner && new Map(owner.gates.map(g=>[g.id,g.owner_plot_id]));
        for (const id of ids) {
          const old = map.get(id);
          const style = patch.color && plots?.has(id)
            ? styleWithColor(format(plots.get(id) ?? owner?.active_plot_id ?? ""),old,patch.color)
            : old;
          map.set(id, { ...style, ...patch });
        }
        return new Map(prev).set(sample, map);
      }),
    target,
    edit,
    archive: () => archiveGateStyles(workspace, styles, orders),
    restore(raw: unknown, workspace: Workspace, destination?: string) {
      const { styles, orders, invalid } = restoreGateStyles(raw, workspace);
      gateMap.restore(destination, styles);
      priorityMap.restore(destination, orders);
      edit(undefined);
      return invalid;
    },
    reset: () => {
      gateMap.reset();
      priorityMap.reset();
      edit(undefined);
    },
    save: (sample: string, id: string, style: GateStyle) => {
      change((prev) => {
        const next = new Map(prev),
          map = new Map(prev.get(sample));
        map.set(id, style);
        next.set(sample, map);
        return next;
      });
      edit(undefined);
    },
  };
}

export function GateStyleDialog({
  gate,
  sample,
  format,
  style,
  save,
  rename,
  close,
}: {
  gate: Gate;
  sample: Sample;
  format: PlotFormat;
  style?: GateStyle;
  save: (s: GateStyle) => void;
  rename: (s: string) => void;
  close: () => void;
}) {
  const d = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    d.current?.showModal();
  }, []);
  const zh = useI18n().locale === "zh-CN";
  const [draft, set] = useState<GateStyle>(style ?? {});
  const title = zh ? "门格式" : "Gate format";
  const color = gateColor(gate.id, format, draft);
  const labels = useDisplayChannels(sample);
  const marker = isGeometricGate(gate) && partitionNaming(sample, gate, labels, zh);
  const [hexText, typeHex] = useState<string>();
  const hex = hexText ?? color;
  const invalid = !/^#?[0-9a-f]{6}$/i.test(hex.trim());
  const pick = (color: string) => {
    set(styleWithColor(format,draft,color));
    typeHex(undefined);
  };
  return (
    <dialog
      className="ff-preferences gate-format"
      ref={d}
      onCancel={close}
      aria-label={title}
    >
      <header>
        <strong>
          {title} · {gate.name}
        </strong>
        <button aria-label={zh ? "关闭" : "Close"} onClick={close}>
          <X size={15} />
        </button>
      </header>
      <div>
        <GatePresets hex={invalid ? undefined : color.toLowerCase()} apply={pick} />
        <div className="gate-ink">
          <label>
            {zh ? "门颜色" : "Gate color"}
            <input type="color" value={color} onChange={(e) => pick(e.target.value)} />
          </label>
          <input type="text" data-gate-hex="" aria-label={zh ? "十六进制颜色" : "Hex color"}
            value={hex} spellCheck={false} autoComplete="off" placeholder="#RRGGBB"
            aria-invalid={invalid} onFocus={e=>e.target.select()}
            onChange={e=>{
              const next=e.target.value;
              typeHex(next);
              if (/^#?[0-9a-f]{6}$/i.test(next.trim()))
                set(styleWithColor(format,draft,"#"+next.trim().replace(/^#/,"").toLowerCase()));
            }}
            onKeyDown={e=>{
              if(e.key==="Enter" && !invalid) {
                e.preventDefault();
                save(draft);
              }
            }}/>
        </div>
        <span data-color-history="">{zh ? "分析撤销不含门颜色。" : "Undo skips gate color changes."}</span>
        <label>
          {zh ? "在散点图上着色" : "Show event color"}
          <input
            type="checkbox"
            checked={showsEventColor(format, draft)}
            onChange={(e) => set({ ...draft, colorMembers: e.target.checked })}
          />
        </label>
        <label>
          {zh ? "显示门名" : "Show name"}
          <input
            type="checkbox"
            title={allowsGateLabel(format, "name") ? undefined : gateLabelHint("name", zh)}
            disabled={!allowsGateLabel(format, "name")}
            checked={allowsGateLabel(format, "name") && draft.name !== false}
            onChange={(e) => set({ ...draft, name: e.target.checked })}
          />
        </label>
        <label>
          {zh ? "父群体百分比" : "Percent of parent"}
          <input
            type="checkbox"
            title={allowsGateLabel(format, "percent") ? undefined : gateLabelHint("percent", zh)}
            disabled={!allowsGateLabel(format, "percent")}
            checked={allowsGateLabel(format, "percent") && draft.percent !== false}
            onChange={(e) => set({ ...draft, percent: e.target.checked })}
          />
        </label>
        {isGeometricGate(gate) && (
          <GateLabelOptions gate={gate} format={format} draft={draft} ink={color} change={set} />
        )}
        <button className="layout-reset" onClick={() => { set({}); typeHex(undefined); }}>
          <RotateCcw size={12} /> {zh ? "使用图形默认值" : "Use plot defaults"}
        </button>
        {marker && gate.can_rename !== false && (
          <button
            className="layout-reset"
            disabled={invalid || !!marker.issue}
            title={marker.issue ?? marker.name}
            onClick={() => {
              save(draft);
              rename(marker.name);
            }}
          >
            {zh ? "按 CD 标记命名" : "Name with CD"} · {marker.name}
          </button>
        )}
      </div>
      <footer>
        <span>{zh ? "仅当前工作区" : "This workspace only"}</span>
        <button disabled={invalid} onClick={() => save(draft)}>{zh ? "确定" : "OK"}</button>
      </footer>
    </dialog>
  );
}
