import { useCallback, useState } from "react";
import { ChevronDown, Plus, PanelsTopLeft } from "lucide-react";
import { GateMenu, type GateMenuPoint } from "./GateManagerMenu";
import { gatePlotKinds, type GatePlotKind } from "./gate-transfer";
import { useI18n } from "./i18n";
import { FitGlyph } from "./FitView";
import { PlotGlyph } from "./WorkspaceSettings";
import type { Gate } from "./types";

interface Props {
  gates: Gate[];
  selected?: Gate;
  picked?: readonly string[];
  disabled: boolean;
  select: (g?: Gate) => void;
  create: (gate: Gate, kind?: GatePlotKind) => void;
  apply: (gate: Gate) => void;
}

export default function GateQuickActions({ gates, selected: current, picked, disabled, select, create, apply }: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh-CN";
  const [point, setPoint] = useState<GateMenuPoint>();
  const close = useCallback(() => setPoint(undefined), []);
  const menu = zh ? "从门建图或应用到多图" : "Create or apply from gate";
  const selected = !picked ? current :
    picked.length === 1 ? gates.find(g => g.id === picked[0]) : undefined;
  const summary = picked && picked.length > 1
    ? (zh ? `已选 ${picked.length} 个门` : `${picked.length} selected`) : undefined;
  const unavailable = disabled || !selected || selected.available === false;
  const label = zh ? "当前门" : "Current gate";
  const act = (kind?: GatePlotKind) => {
    close();
    if (selected && !unavailable) create(selected, kind);
  };
  return (
    <>
      <label className="gate-quick-select" title={summary || selected?.name || label}>
        <span>{zh ? "门" : "Gate"}</span>
        <select
          aria-label={label}
          disabled={disabled}
          value={summary ? "multi-selection" : selected?.id ?? ""}
          onChange={(e) => select(gates.find(g => g.id === e.target.value))}
        >
          {summary && <option value="multi-selection" disabled>{summary}</option>}
          <option value="">{zh ? "未选择" : "None"}</option>
          {gates.map(g => <option key={g.id} value={g.id} disabled={g.available === false}>{g.name || g.id}</option>)}
        </select>
      </label>
      <div className="gate-quick-group">
        <button type="button" className="button compact child-plot" disabled={unavailable}
          aria-label={zh ? "从选中门建图" : "Plot selected gate"} title={t("plots.fromGate")} onClick={() => act()}>
          <Plus size={14}/>
        </button>
        <button type="button" className="button compact gate-quick-more" disabled={unavailable}
          aria-label={menu} aria-haspopup="menu" aria-expanded={!!point && !unavailable} title={menu}
          onClick={(e) => {
            const trigger = e.currentTarget, box = trigger.getBoundingClientRect();
            setPoint(point ? undefined : { trigger, x: box.right - 185, y: box.bottom + 2 });
          }}>
          <ChevronDown size={13}/>
        </button>
      </div>
      {point && selected && !unavailable && (
        <GateMenu point={point} close={close} label={menu} createPlot={act}>
          <strong>{selected.name || selected.id}</strong>
          {gatePlotKinds.map(kind => (
            <button type="button" role="menuitem" key={kind} onClick={() => act(kind)}>
              <span>{kind==="djf"||kind==="proliferation"?<FitGlyph cycle={kind==="djf"}/>:<PlotGlyph kind={kind}/>}</span><span>{t(`plots.create.${kind}`)}</span>
            </button>
          ))}
          <hr/>
          <button type="button" role="menuitem" onClick={() => { close(); apply(selected); }}>
            <span><PanelsTopLeft size={14}/></span><span>{zh ? "应用到多张图…" : "Apply to plots…"}</span>
          </button>
        </GateMenu>
      )}
    </>
  );
}
