import { useId, useState } from "react";
import { Check } from "lucide-react";
import { useI18n } from "./i18n";
import "./styles/GatePalette.css";

export function GatePresets({ hex, apply }: { hex?: string; apply: (hex: string) => void }) {
  return (
      <div className="gate-presets">
        {["#212121", "#cc381e", "#dc6e00", "#966700", "#028466", "#279c9e", "#0978bc", "#3161ab", "#8945bd", "#ba177c"].map(ink => (
          <button type="button" key={ink} aria-label={ink} title={ink}
            aria-pressed={hex === ink} style={{ background: ink }}
            onClick={() => apply(ink)}>
            {hex === ink && <Check size={14} />}
          </button>
        ))}
      </div>
  );
}

export default function GatePalette({ color, apply, back, mixed }: {
  color: string;
  mixed?: boolean;
  apply: (hex: string) => void;
  back: () => void;
}) {
  const zh = useI18n().locale === "zh-CN";
  const note = useId();
  const [draft, setDraft] = useState(mixed ? "" : color);
  const hex = "#" + draft.trim().replace(/^#/, "").toLowerCase();
  const valid = /^#[0-9a-f]{6}$/.test(hex);
  return (
    <form className="plot-gate-palette" onSubmit={e => {
      e.preventDefault();
      if (valid) apply(hex);
    }}>
      <GatePresets hex={valid ? hex : undefined} apply={setDraft} />
      <span id={note} data-color-history="">{zh
        ? "应用后只改门颜色，保留事件着色开关。分析撤销不含颜色。"
        : "Apply changes gate color only. Event coloring stays as set. Undo skips color changes."}</span>
      <div>
        <input type="color" aria-label={zh ? "门颜色" : "Gate color"}
          value={valid ? hex : color} onChange={e => setDraft(e.target.value)} />
        <input type="text" data-gate-hex="" aria-describedby={note} aria-label={zh ? "十六进制颜色" : "Hex color"}
          value={draft} aria-invalid={!valid && (!mixed || !!draft)} spellCheck={false} autoComplete="off"
          placeholder={mixed ? (zh?"混合":"Mixed") : "#RRGGBB"} onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)} />
        <button type="button" onClick={back}>{zh ? "取消" : "Cancel"}</button>
        <button type="submit" aria-describedby={note} disabled={!valid}>{zh ? "应用" : "Apply"}</button>
      </div>
    </form>
  );
}
