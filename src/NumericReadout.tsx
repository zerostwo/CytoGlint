import { formatNumber } from "./display-number";
import { getLocale } from "./locale-store";

/** The tooltip keeps the full value available in compact read-only tables. */
export function measurement(value: number | null | undefined, precision = 3) {
  const label = formatNumber(value, precision);
  if (value == null || !Number.isFinite(value) || String(value) === label) return label;
  return <data value={value} title={String(value)}>{label}</data>;
}

export function percentage(ratio: number | undefined) {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  const label = formatNumber(ratio * 100) + "%";
  if (label === String(ratio * 100) + "%") return label;
  const exact = ratio.toLocaleString(getLocale(), {style: "percent", maximumSignificantDigits: 17});
  if (exact === label) return label;
  return <data value={ratio} title={exact}>{label}</data>;
}
