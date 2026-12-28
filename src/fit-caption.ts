import { axisCaptionText } from "./axis-ticks.ts";

// Keep the transform and power together across workspace tiles, the fit
// editor and report SVG. A shortened detector name is for display only.
export function fitAxisTitle(channel: string, log: boolean, zh: boolean, power: string,
  width: number, measure: (label: string) => number) {
  const scale = log ? "Log₁₀" : zh ? "线性" : "Linear";
  const unit = "· " + scale + (power ? " " + power : "");
  const full = channel + " " + unit;
  let label = axisCaptionText(channel, unit, width, measure);
  if (measure(label) > width || label === unit)
    label = axisCaptionText(channel, power || scale, width, measure);
  return { full, label };
}

export function fitDescription(x: string, y: string) {
  return [x && "X " + x, y && "Y " + y].filter(Boolean).join(" · ");
}

// Wrap at a word boundary where possible. A long identifier or a Chinese
// sample name may have no spaces. Split those only between code points.
export function fitTitleLines(title: string, width: number, measure: (text: string) => number) {
  const lines: string[] = [];
  let line = "";
  for (const token of title.split(/(\s+)/u)) {
    if (measure(line + token) <= width) {
      line += token;
      continue;
    }
    if (measure(token) <= width) {
      if (line.trim()) lines.push(line.trim());
      line = token.trimStart();
      continue;
    }
    for (const point of token.trim()) {
      if (line && measure(line + point) > width) {
        lines.push(line.trimEnd());
        line = "";
      }
      line += point;
    }
  }
  if (line.trim() || !lines.length) lines.push(line.trim());
  // Bound the bitmap height for exceptionally long imported metadata.
  return lines.length <= 6 ? lines : [...lines.slice(0, 3), "…", ...lines.slice(-2)];
}
