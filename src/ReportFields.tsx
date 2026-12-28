import { ProjectSignatureFields } from "./ProjectSignatures";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { sampleDetails } from "./bridge";
import { bindSubjects } from "./sample-details";
import { needsOriginal, sourceFields, type TextFields } from "./report-fields";
import type { ReportLayout } from "./report-layout";
import type { ReportSource } from "./report-assets";
import type { Snapshot } from "./ncf-data";
import type { Workspace } from "./types";
import { formatNumber } from "./display-number";

type Result = { state?: "pending" | "failed"; fields?: TextFields };
type Loaded = { request: object; results: Map<string, Result> };

export function useOriginalFields(
  w: Workspace,
  reports: { owner: ReportSource; doc: ReportLayout }[],
  snapshot: Snapshot | undefined,
  enabled: boolean,
  refresh: number,
  scopeName?: string,
  draftNotice?: string,
) {
  // Headers and footers belong to the report. Each scoped text box may
  // reference a different sample, including ones on currently hidden pages.
  const signature = useContext(ProjectSignatureFields);
  const proofs = draftNotice && signature.signatureInfo ? {
    signatureInfo: draftNotice+" · "+signature.signatureInfo,
    signatureStamp: draftNotice+" · "+signature.signatureStamp,
  } : signature;
  const requested = new Set<string>();
  if (enabled) {
    const available = new Set(w.samples.map(s => s.id));
    for (const { owner, doc } of reports) {
      if (needsOriginal(doc.header) || needsOriginal(doc.footer) ||
          Object.values(doc.bands ?? {}).some(items => items.some(item =>
            item.kind === "text" && needsOriginal(item.text)))) requested.add(owner.sample.id);
      for (const page of doc.pages) for (const r of page) {
        if (r.kind !== "text" || !needsOriginal(r.text)) continue;
        const id = scopeName === undefined ? owner.sample.id : r.ownerId;
        if (id && available.has(id)) requested.add(id);
      }
    }
  }
  const ids = JSON.stringify([...requested].sort());
  const request = useMemo(() => ({ ids: JSON.parse(ids) as string[], w, snapshot }), [ids, w, snapshot, refresh]);
  const [loaded, set] = useState<Loaded>();
  useEffect(() => {
    if (!request.ids.length) return;
    let stopped = false;
    const run = async () => {
      const results = new Map<string, Result>();
      // Fetch only displayed owners and release the raw keyword lists after binding.
      for (let i = 0; i < request.ids.length; i += 8) {
        const batch = request.ids.slice(i, i + 8);
        try {
          const records = await sampleDetails(batch);
          if (stopped) return;
          for (const { sample, record } of bindSubjects(request.w, batch, records))
            results.set(sample.id, { fields: sourceFields(request.w, sample, record, request.snapshot) });
        } catch {
          if (stopped) return;
          for (const id of batch) results.set(id, { state: "failed" });
        }
      }
      if (!stopped) set({ request, results });
    };
    void run();
    return () => { stopped = true; };
  }, [request]);
  const scopeFields: TextFields | undefined = scopeName === undefined ? undefined : {
    reportTitle: scopeName,
    experiment: w.experiment_hierarchy?.name,
    sampleCount: formatNumber(w.samples.length, 0),
  };
  return (id: string): Result => {
    const result: Result = !requested.has(id) ? {}
      : loaded?.request === request ? loaded.results.get(id) ?? { state: "failed" } : { state: "pending" };
    const fields = scopeFields ?? { reportTitle:w.samples.find(s=>s.id===id)?.name, sampleCount:"1", experiment:w.experiment_hierarchy?.name };
    return { ...result, fields: { ...result.fields, ...fields, ...proofs } };
  };
}

// A print request can precede the first ResizeObserver delivery after the
// modal opens. Validate this layout now, including non-current editor pages.
// Reuse the editor's actual fitting and validation, without copying its text.
const measurements = new WeakMap<HTMLElement, () => boolean>();

export function printableReport(dialog: HTMLDialogElement) {
  const stage = dialog.querySelector<HTMLElement>(".report-stage");
  if (!dialog.open || !stage?.querySelector(".report-paper") ||
      stage.querySelector("[data-report-blocked]") || dialog.querySelector("[data-table-error]")) return false;
  const offscreen = !stage.hasAttribute("data-pdf-render");
  if (offscreen) stage.setAttribute("data-pdf-render", "");
  try {
    let fits = true;
    for (const el of stage.querySelectorAll<HTMLElement>("[data-report-text]")) {
      if (!measurements.get(el)?.()) fits = false;
    }
    return fits;
  } finally {
    if (offscreen) stage.removeAttribute("data-pdf-render");
  }
}

// Avoid silently clipping long notes in a text box or a heading. Hidden
// sheets get remeasured when preview makes them visible.
export function ReportText({ text, className, state, fitHeader }: {
  fitHeader?: boolean;
  text: string;
  className: string;
  state?: Result["state"];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [clipped, set] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => {
      if (!el.clientWidth) return false;
      const overflow=()=>el.scrollHeight>el.clientHeight+1 || el.scrollWidth>el.clientWidth+1;
      if (fitHeader) {
        // 28 px of usable space on paper. Keep the original 15 px when
        // possible. Two lines at 12 px still fit without moving the plots.
        el.style.removeProperty("font-size");
        el.style.removeProperty("white-space");
        el.style.removeProperty("line-height");
        el.style.removeProperty("overflow-wrap");
        el.style.removeProperty("display");
        if (overflow()) {
          const size=Math.max(12,Math.floor(15*el.clientWidth/el.scrollWidth));
          el.style.fontSize=size+"px";
          if (overflow()) {
            el.style.fontSize="12px";
            el.style.whiteSpace="pre-wrap";
            el.style.overflowWrap="anywhere";
            el.style.lineHeight="14px";
            el.style.display="block";
          }
        }
      }
      const clippedNow = overflow();
      set(clippedNow);
      return !clippedNow;
    };
    measurements.set(el, measure);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => {
      measurements.delete(el);
      observer.disconnect();
      if (fitHeader) {
        for (const key of ["font-size","white-space","line-height","overflow-wrap","display"])
          el.style.removeProperty(key);
      }
    };
  });
  return <div ref={ref} data-report-text="" className={className} title={text}
    data-report-blocked={state ?? (clipped ? "text" : undefined)}>
    {state === "pending" ? "…" : text}
  </div>;
}
