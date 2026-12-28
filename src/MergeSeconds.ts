import { formatFieldValue } from "./display-number";

/** Display seconds using the source's verified $TIMESTEP, keeping close
 * endpoints distinct without exposing floating-point representation noise. */
export function mergeSeconds(first: number, last: number, step: number) {
  const start = String(first * step), end = String(last * step);
  if (start === end) return formatFieldValue(start, undefined, 3);
  return formatFieldValue(start, end, 3) + "–" + formatFieldValue(end, start, 3);
}
