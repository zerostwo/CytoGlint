import { createContext } from "react";

// The workspace owns this preference, including when storage is unavailable.
export const StatisticsCopyHeader = createContext(true);
export const statisticsCopyKeys = "Control+C Meta+C Shift+C Control+Shift+C Meta+Shift+C";

type Modifiers = Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey">;

export function isStatisticsCopy(e: Modifiers & Pick<KeyboardEvent, "key" | "altKey">) {
  return !e.altKey && (e.ctrlKey || e.metaKey || e.shiftKey) && e.key.toLowerCase() === "c";
}

export function copyIncludesHeaders(preference: boolean, e: Modifiers & { key?: string }) {
  if (!e.shiftKey) return preference;
  // Keep the original batch shortcut Ctrl/⌘+Shift+C as an explicit request for headers.
  return (e.key !== undefined && (e.ctrlKey || e.metaKey)) || !preference;
}

export const copyHeaderLabel = (zh: boolean) =>
  zh ? "复制统计表时包含表头" : "Include headers when copying statistics";

export function statisticsCopyHint(zh: boolean, withHeader: boolean) {
  const withText = zh ? "含表头" : "With headers";
  const withoutText = zh ? "不含表头" : "Without headers";
  const current = withHeader ? withText : withoutText;
  const other = withHeader ? withoutText : withText;
  const shortcut = "Ctrl/⌘+C · " + current;
  const shift = zh ? "按住 Shift 单击" : "Shift+click";
  return {
    shortcut,
    click: current + "\n" + shift + " · " + other,
    title: shortcut + "\nShift+C" + (zh ? " 或" : " or ") + shift + " · " + other,
  };
}
