import { clipboardFormatError } from "./vector-clipboard.ts";

// Keep pasted rows rectangular. Names can originate in imported files and
// must remain literal strings in spreadsheets. Keep signed measurements numeric.
export function reportCell(value: string) {
  const cell = value.replace(/[\r\n\t]+/g, " ");
  const normalized = cell.normalize("NFKC").trim();
  return /^[=+@-]/.test(normalized) &&
    !/^[+-]?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(normalized)
    ? "'" + cell : cell;
}

type Part = { text: string; html?: string; graphic?: boolean };
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Rebuild the visible data rather than exporting the editor DOM. The latter
// contains tooltips with raw values and IDs that do not belong in Office.
function part(node: HTMLElement, includeRich: boolean): Part {
  const table = node.querySelector<HTMLTableElement>(".report-data table");
  if (table) {
    const title = reportCell(node.querySelector(".report-data b")?.textContent ?? "");
    const text = title ? [title] : [];
    const section = (row: HTMLTableRowElement) => row.parentElement === table.tHead ? "thead" : "tbody";
    let html = (title ? "<b>" + escape(title) + "</b>" : "") + "<table>";
    let group = "";
    for (const row of Array.from(table.rows)) {
      if (group !== section(row)) {
        if (group) html += "</" + group + ">";
        group = section(row);
        html += "<" + group + ">";
      }
      const cells = Array.from(row.cells, c => reportCell(c.textContent ?? ""));
      const tag = row.parentElement === table.tHead ? "th" : "td";
      text.push(cells.join("\t"));
      html += "<tr>" + cells.map(c => "<" + tag + ">" + escape(c) + "</" + tag + ">").join("") + "</tr>";
    }
    if (group) html += "</" + group + ">";
    return { text: text.join("\r\n"), html: html + "</table>" };
  }
  if (node.dataset.kind === "text") {
    const value = node.querySelector<HTMLElement>(".report-text")?.innerText ?? node.innerText;
    const text = includeRich ? value.split(/\r?\n/).map(reportCell).join("\r\n") : value;
    return { text, html: "<div>" + escape(text).replace(/\r?\n/g, "<br>") + "</div>" };
  }
  // Only embed locally rendered plots. External URLs, imported pictures,
  // fitted charts and shapes stay in the complete, flattened PNG.
  const caption = node.innerText;
  const img = node.dataset.kind === "plot" && node.querySelector("img");
  if (includeRich && img && /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(img.src)) {
    const text = reportCell(caption || img.alt);
    return { graphic: true, text, html: '<div><img src="' + img.src + '" width="' + img.offsetWidth +
      '"><br>' + escape(text) + '</div>' };
  }
  return { graphic: true, text: includeRich ? reportCell(caption) : caption };
}

export function officeContents(nodes: HTMLElement[]) {
  const rich = nodes.some(n => n.querySelector(".report-data table")) ||
    (nodes.some(n => n.dataset.kind === "plot") && nodes.some(n => n.dataset.kind === "text"));
  const parts = nodes.map(n => part(n, rich));
  const text = parts.map(p => p.text).filter(Boolean).join("\r\n\r\n");
  const html = rich && parts.every(p => p.html) &&
    parts.reduce((n, p) => n + (p.html?.length ?? 0), 0) <= 8_000_000
    ? parts.map(p => p.html).join("<br>") : undefined;
  return { text, html, graphic: parts.some(p => p.graphic) };
}

export async function writeOffice(
  { text, html, graphic }: ReturnType<typeof officeContents>,
  image: Promise<Blob> | undefined,
  current: () => boolean,
) {
  const clipboard = navigator.clipboard;
  if (image) {
    // Keep the original user activation for write(), but do not let a slow
    // encoding complete an older write after another selection was copied.
    image = image.then(blob => {
      if (!current()) throw new DOMException("Superseded report selection", "AbortError");
      return blob;
    });
    // A permissions refusal may arrive before the browser consumes the image
    // promise. Keep its independent decode failure from escaping the action.
    image.catch(() => {});
    const payload: Record<string, Blob | Promise<Blob>> = { "image/png": image };
    if (text) payload["text/plain"] = new Blob([text], {type: "text/plain"});
    if (html) payload["text/html"] = new Blob([html], {type: "text/html"});
    try {
      await clipboard.write([new ClipboardItem(payload)]);
      return "full";
    } catch (error) {
      // A format rejection permits a single, lossless content fallback. Never
      // retry a permission refusal, cancellation or superseded selection.
      if (!clipboardFormatError(error) || !current()) throw error;
      if (graphic) {
        if (!text && !html) throw error;
        await clipboard.write([new ClipboardItem({"image/png": image})]);
        return "image";
      }
    }
  }
  if (!graphic && text && typeof clipboard?.writeText === "function") {
    await clipboard.writeText(text);
    return "text";
  }
  throw Error("Office clipboard unavailable");
}
