export interface AbsoluteSetting {
  volume: number;
  dilution: number;
  unit: "uL" | "mL" | "L";
}
export function absoluteCount(count: number | null | undefined, setting?: AbsoluteSetting): number | null {
  if (
    count == null ||
    !Number.isFinite(count) ||
    count < 0 ||
    !setting ||
    !Number.isFinite(setting.volume) ||
    setting.volume <= 0 ||
    !Number.isFinite(setting.dilution) ||
    setting.dilution < 1
  )
    return null;
  const value = (count / setting.volume) * setting.dilution * { uL: 1, mL: 1e3, L: 1e6 }[setting.unit];
  return Number.isFinite(value) ? value : null;
}
