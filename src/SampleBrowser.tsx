import { useState } from "react";
import { FilePlus2, Plus, Search } from "lucide-react";
import type { Entry, Tube } from "./library";
import { useI18n } from "./i18n";

// The experiment tree owns all open samples. Offer only acquisitions that
// have not been added to the current workspace underneath that tree.
export function SampleBrowser({file, loaded, add, busy}: {
  file: Entry;
  loaded: Map<string, string>;
  add: (file: Entry, tube: Tube) => void;
  busy: boolean;
}) {
  const zh = useI18n().locale === "zh-CN";
  const [search, set] = useState("");
  const available = file.samples.filter(t => !loaded.has(file.id + "/" + t.id));
  if (!available.length) return null;
  const needle = search.trim().toLowerCase();
  const tubes = available.filter(t =>
    [t.name, t.id, ...(t.labels ?? []), ...(t.channels ?? [])]
      .join(" ").toLowerCase().includes(needle));
  const title = zh ? "添加采集样本" : "Add acquisitions";
  return (
    <details className="source-acquisitions" open>
      <summary title={file.path}><FilePlus2 size={14}/>{title} · {available.length}</summary>
      <div>
        <b title={file.path}>{file.path.split("/").at(-1)}</b>
        <label className="manager-search">
          <Search size={13} />
          <input type="search" placeholder={zh ? "样本、通道或标记" : "Tube or marker"}
            aria-label={zh ? "筛选采集样本" : "Filter acquisitions"}
            value={search} onChange={e => set(e.target.value)} />
        </label>
        {tubes.map(t => (
          <button key={t.id} disabled={busy || !!t.error}
            title={t.error || [t.name, "SD " + t.id, t.events.toLocaleString(), ...(t.labels?.filter(Boolean) ?? [])].join(" · ")}
            onClick={() => add(file, t)}>
            <Plus size={13}/><span>{t.id === "fcs" ? "FCS" : "SD " + t.id}</span>
            <b>{t.name || file.path.split("/").at(-1)}</b>
          </button>
        ))}
        {!tubes.length && <small>{zh ? "无匹配样本" : "No matching acquisitions"}</small>}
      </div>
    </details>
  );
}
