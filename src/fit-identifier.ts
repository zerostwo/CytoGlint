// Preserve both ends of identifiers, including trailing tube numbers and marker signs.
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : undefined;
function graphemes(text: string) {
  return segmenter && /[^\x00-\x7f]/.test(text)
    ? Array.from(segmenter.segment(text), part => part.segment)
    : Array.from(text);
}

// Truncating CD16+ to D16+ or CD1 changes the apparent identity of the gate.
function gateUnits(text: string) {
  return text.split(/(CD\d+[a-z]*[+−-]*)/i).flatMap((part, i) => i % 2 ? [part] : graphemes(part));
}

export function fitIdentifier(text: string, width: number, measure: (s: string) => number, gate = false) {
  if (!text || measure(text) <= width) return text;
  if (measure("…") > width) return "";
  const words = gate ? text.trim().split(/\s+/) : [];
  const whole = words.length > 2 && measure(words[0] + "…" + words[words.length - 1]) <= width;
  const join = whole ? " " : "";
  const chars = whole ? words : gate ? gateUnits(text) : graphemes(text);
  function shorten(count: number) {
    const head = chars.slice(0, Math.ceil(count / 2)).join(join).trimEnd();
    const tail = chars.slice(chars.length - Math.floor(count / 2)).join(join).trimStart();
    if (!gate) return head + "…" + tail;
    return head.replace(/[ ·]+$/, "") + "…" + tail.replace(/^[ ·]+/, "");
  }
  let lo = whole ? 2 : 0, hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(shorten(mid)) <= width) lo = mid;
    else hi = mid - 1;
  }
  return shorten(lo);
}
