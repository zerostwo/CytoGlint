import { formatAxisTick } from "./axis-ticks.ts";
import { getLocale } from "./locale-store.ts";

const formats = new Map<string, Intl.NumberFormat>();

/** Display only. Counts (precision 0) retain every digit, including above one million. */
export function formatNumber(value: number | null | undefined, precision = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  if (precision > 0 && (magnitude >= 1e6 || magnitude < 1e-3)) {
    return formatAxisTick(value, Math.max(3, precision + 1));
  }
  // Preserve small fractions instead of showing a nonzero measurement as 0.
  const decimals = precision > 0 && magnitude < 0.1
    ? Math.max(precision, 1 - Math.floor(Math.log10(magnitude)))
    : precision;
  const locale = getLocale();
  const key = locale + decimals;
  let formatter = formats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: decimals });
    formats.set(key, formatter);
  }
  return formatter.format(value);
}

/** Neighboring range limits should remain distinguishable even under high zoom. */
export function formatFieldValue(raw: string, peer?: string, precision = 2): string {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value)) return raw;
  if (precision === 0) return Number.isInteger(value) ? formatNumber(value, 0) : raw;
  const other = peer?.trim() ? Number(peer) : NaN;
  let digits = Math.abs(value) >= 1e6 ? Math.max(precision, 4) : precision;
  let text = formatNumber(value, digits);
  if (Number.isFinite(other) && value !== other) {
    while (digits < 17 && text === formatNumber(other, digits)) {
      text = formatNumber(value, ++digits);
    }
    if (text === formatNumber(other, digits)) return raw;
  }
  return text;
}


/** Style controls accept in-range values between presets. Keep exact option
 * values and distinguish a rounded custom label from its adjacent preset. */
export function styleNumberOptions(presets: readonly number[], current: number, unit = "") {
  return [...new Set([...presets, current])].sort((a, b) => a - b).map(value => {
    const rounded = formatNumber(value);
    const approximate = Number(value.toFixed(2)) !== value;
    return {
      value,
      label: (approximate ? "≈" : "") + rounded + unit,
      title: approximate ? String(value) + unit : undefined,
    };
  });
}

/** Format gate membership only. CV, gain, compensation and other percentages
 * may exceed 100 and must retain their normal numeric formatting. */
export function formatEventPercent(value: number | null | undefined, precision = 2): string {
  if (value == null || !Number.isFinite(value) || value < 0 || value > 100) return "—";
  if (precision === 0 && value > 0 && value < 1) return "<1";
  const upper = 100 - 10 ** -precision;
  if (value < 100 && value > upper) return ">" + formatNumber(upper, precision);
  return formatNumber(value, precision);
}

export function eventPercentLabel(value: number | null | undefined, precision = 2): string {
  const text = formatEventPercent(value, precision);
  return text === "—" ? text : text + "%";
}

/** Keep rare events visible and reserve 100% for an exact match. */
export function formatEventShare(count: number | undefined, total: number): string {
  if (count == null || !Number.isSafeInteger(count) || count < 0 ||
      !Number.isSafeInteger(total) || total <= 0 || count > total) return "—";
  return eventPercentLabel(100 * count / total);
}
