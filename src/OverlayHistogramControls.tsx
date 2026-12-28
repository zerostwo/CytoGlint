import { histogramFills } from "./histogram-format";
import type { OverlayHistogramFormat } from "./overlay-data";
import "./styles/OverlayHistogramControls.css";

export type OverlayHistogramProps = {
  value: OverlayHistogramFormat;
  onChange: (format: OverlayHistogramFormat) => void;
  disabled?: boolean;
};

// Only forward the four histogram options. Layer identity, gates, and legend
// belong to the applied projection and are not part of the formatting controls.
export default function OverlayHistogramControls({
  value: { normalize, smooth, style, fill }, onChange, disabled, zh,
}: OverlayHistogramProps & { zh: boolean }) {
  const change = (patch: Partial<OverlayHistogramFormat>) =>
    onChange({ normalize, smooth, style, fill, ...patch });
  return (
    <>
      <button type="button" className="overlay-normalize" aria-pressed={normalize} disabled={disabled}
        title={zh ? "各层峰值为 100%" : "Set each layer’s peak to 100%"}
        onClick={() => change({ normalize: !normalize })}>
        {zh ? "归一化" : "Normalize"}
      </button>
      <button type="button" className="overlay-smooth" aria-pressed={smooth} disabled={disabled}
        onClick={() => change({ smooth: !smooth })}>
        {zh ? "平滑" : "Smooth"}
      </button>
      <select className="overlay-style" aria-label={zh ? "分层" : "Style"} disabled={disabled}
        value={style} onChange={e => change({ style: e.target.value as OverlayHistogramFormat["style"] })}>
        <option value="overlaid">{zh ? "叠加" : "Overlaid"}</option>
        <option value="offset">{zh ? "错开" : "Offset"}</option>
        <option value="half">{zh ? "半错开" : "Half offset"}</option>
      </select>
      <select className="overlay-fill" aria-label={zh ? "填充" : "Fill"} disabled={disabled}
        value={fill} onChange={e => change({ fill: e.target.value as OverlayHistogramFormat["fill"] })}>
        {histogramFills.map(choice => (
          <option key={choice.overlay} value={choice.overlay}>{zh ? choice.zh : choice.en}</option>
        ))}
      </select>
    </>
  );
}
