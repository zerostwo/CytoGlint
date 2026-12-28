// Only explicit commands participate. Other cells in the shortcut column
// can contain a user-defined label, an axis scale or a population count.
export type StudioKey = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "metaKey" |
  "shiftKey" | "isComposing" | "defaultPrevented">;

export function studioShortcut(e: StudioKey): string | undefined {
  if (e.defaultPrevented || e.isComposing || Number(e.ctrlKey) + Number(e.altKey) + Number(e.metaKey) !== 1) return;
  const key = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code);
  const name = key ? key[1] || key[2] : e.code === "BracketLeft" ? "[" : e.code === "BracketRight" ? "]" : undefined;
  if (!name) return;
  if (e.metaKey && !["C", "V", "Z", "Y"].includes(name)) return;
  if (e.shiftKey && !e.altKey) return name === "Z" ? "Ctrl Y" : undefined;
  return (e.altKey ? (e.shiftKey ? "Alt Shift " : "Alt ") : "Ctrl ") + name;
}

// File commands follow the typed letter, including on non-QWERTY layouts.
export function fileShortcut(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" |
  "altKey" | "isComposing" | "defaultPrevented" | "key">) {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || e.ctrlKey === e.metaKey) return;
  const letter = e.key.toUpperCase();
  if (/^[NGOSW]$/.test(letter)) return "Ctrl " + letter;
}

export function shortcutAria(shortcut: string | undefined) {
  if (!shortcut) return;
  const chord = shortcut.replace(/^Ctrl /, "Control ").replaceAll(" ", "+");
  if (chord === "Control+Y") return "Control+Y Meta+Y Control+Shift+Z Meta+Shift+Z";
  if (/^Control\+[CVNGOS]$/.test(chord)) return chord + " " + chord.replace("Control", "Meta");
  return chord;
}

export const gateToolKeys = {
  rectangle: "R", polygon: "P", ellipse: "E", freehand: "J",
  quadrant: "Q", range: "H", "bi-range": "B",
} as const;

export function gateToolForCode(code: string, histogram: boolean) {
  return (Object.keys(gateToolKeys) as (keyof typeof gateToolKeys)[]).find(tool =>
    code === "Key" + gateToolKeys[tool] && (!histogram || tool === "range" || tool === "bi-range"));
}
