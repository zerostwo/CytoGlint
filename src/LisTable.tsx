import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, RefreshCw } from "lucide-react";
import type { Workspace } from "./types";
import type { StoredFit } from "./fit-record";
import type { Snapshot } from "./ncf-data";
import type { useAbsolute } from "./AbsoluteSettings";
import { analysisOptions } from "./analysis-options";
import { reportReadKey, useReportTables } from "./ReportTables";
import { TableDefaultsContext } from "./TablePreferences";
import { api, hosted } from "./library";
import { shelf, type Catalog } from "./template-catalog";
import { limit } from "./batch-settings";
import { plateNames } from "./batch-data";
import { lisDefaults, lisTable, lisTemplate, type LisResult } from "./lis-table";
import type { TargetSelection, TemplateTarget } from "./batch-template-targets";
import { BatchTemplateTargets } from "./BatchTemplateTargets";
import "./styles/LisTable.css";

export type { LisResult };
type Props = {
  workspace: Workspace;
  snapshot?: Snapshot;
  scope?: string;
  session: object;
  fitRecords?: readonly StoredFit[];
  absolute?: ReturnType<typeof useAbsolute>;
  zh: boolean;
  disabled: boolean;
  onChange: (result: LisResult | undefined) => void;
};
type Library = { owner: string; catalog: Catalog };

// Match TemplateShelf's account key. Browsing the menu reads only titles.
// Fetch a template payload only after selection, with its catalog revision.
async function templateList(signal: AbortSignal): Promise<Library> {
  let owner = JSON.stringify(["device"]);
  if (hosted) {
    const account = (await (await api("library", undefined, signal)).json()).owner;
    if (typeof account !== "string" || !account.trim()) throw Error();
    owner = JSON.stringify(["account", account]);
  }
  const { catalog } = await shelf(owner);
  return { owner, catalog };
}

export default function LisTable({
  workspace, snapshot, scope, session, fitRecords, absolute, zh, disabled, onChange,
}: Props) {
  const [attempt, retry] = useState(0);
  const { catalogs, l } = useReportTables(
    workspace, { snapshot, scope, session, setting: absolute?.get }, fitRecords, zh, true, attempt,
  );
  const configured = useContext(TableDefaultsContext);
  const [saved, useSaved] = useState(false);
  const catalog = catalogs?.find((c) => c.source.saved === saved);
  const [choice, select] = useState("rows");
  const [plate, selectPlate] = useState("");
  const [mapping,setMapping] = useState<{source:typeof catalog;selected:TargetSelection}>();
  const selected=mapping?.source===catalog?mapping?.selected:undefined;
  const [file, open] = useState<File>();
  const upload = useRef<HTMLInputElement>(null);
  const [library, setLibrary] = useState<Library | null>();
  useEffect(() => {
    const controller = new AbortController();
    setLibrary(undefined);
    templateList(controller.signal).then(
      (v) => { if (!controller.signal.aborted) setLibrary(v); },
      () => { if (!controller.signal.aborted) setLibrary(null); },
    );
    return () => controller.abort();
  }, [session, attempt]);

  const local = choice.startsWith("local:");
  const selectedLibrary = local ? library : undefined;
  const request = useMemo(
    () => ({ catalog, choice, file, selectedLibrary, plate, selected }),
    [catalog, choice, file, selectedLibrary, plate, workspace, session, configured, l, selected],
  );
  const [loaded, finish] = useState<{
    request: typeof request;
    data?: ReturnType<typeof lisTable>;
    plates?: string[];
    targets?:TemplateTarget[];
    error?: string;
  }>();
  const ready = loaded?.request === request ? loaded : undefined;
  const result = ready?.data?.result;
  // A changed selection immediately retires the previous CSV, even if the
  // following population read fails. Locking controls during a save does not.
  useLayoutEffect(() => { onChange(result); }, [onChange, result]);

  const names = {
    rows: l("Population rows", "群体行"),
    samples: l("Sample rows", "样本行"),
    gates: l("Gate counts", "按门计数"),
  };
  const viewId = (v: { uid?: string; name: string }) => "view:" + (v.uid ?? "legacy:" + v.name);
  useEffect(() => {
    if (!catalog || (local && library === undefined)) return;
    let active = true;
    const { source, storage } = catalog;
    const invalid = l("Select a compatible table.", "请选择兼容的统计表。");
    let targets:TemplateTarget[]|undefined;
    const read = async () => {
      if (choice === "rows" || choice === "samples" || choice === "gates") {
        return { name: names[choice], settings: lisDefaults(source, choice, session, configured, l) };
      }
      if (choice.startsWith("view:")) {
        const view = storage?.views.find((v) => viewId(v) === choice);
        if (!view || !storage) throw Error(invalid);
        const settings = storage.validate(view);
        if (settings.type !== "table") throw Error(invalid);
        return { name: view.name, settings };
      }
      let text: string, name: string;
      if (choice === "file" && file) {
        if (file.size > limit) throw Error(l("Template exceeds 2 MiB.", "模板超过 2 MiB。"));
        text = await file.text();
        name = file.name;
      } else if (library && !saved && local) {
        const entry = library.catalog.items.find((t) => t.kind === "table" && "local:" + t.id === choice);
        if (!entry) throw Error(invalid);
        name = entry.name;
        try {
          const item = await shelf(library.owner, { revision: library.catalog.revision, read: entry.id });
          text = item.text!;
        } catch {
          throw Error(l("Templates changed. Refresh the list.", "模板已变更，请刷新。"));
        }
      } else throw Error(invalid);
      if (!active) return;
      const binding = lisTemplate(text, source, l, workspace, plate, selected);
      targets = binding.targets;
      return { name, ...binding };
    };
    void read().then(async (input) => {
      if (!active || !input) return;
      const { settings, name } = input;
      const plates = "plates" in input ? input.plates : undefined;
      if (!settings) return finish({ request, plates, targets, error:"error" in input?input.error:undefined });
      const key = source.saved ? "" : reportReadKey(settings);
      const current = key ? await catalog.read(key) : source;
      if (!active) return;
      const data = lisTable(current, settings, name, l, analysisOptions().decimals);
      if (active) finish({ request, data, plates, targets });
    }).catch((err) => {
      if (!active) return;
      const error = err instanceof Error && !(err instanceof TypeError) ? err.message : invalid;
      const plates = plate ? plateNames(source.samples) : undefined;
      finish({ request, error, plates, targets });
    });
    return () => { active = false; };
  }, [request]);

  const change = (value: string) => { select(value); selectPlate(""); setMapping(undefined); };
  const templates = library?.catalog.items.filter((t) => t.kind === "table") ?? [];
  const views = catalog?.storage?.views ?? [];
  const unavailable = catalogs && !catalog;
  const error = unavailable ? l("Table source unavailable.", "统计表来源不可用。") : ready?.error;
  const data = ready?.data;
  const importLabel = l("Load table template…", "加载统计表模板…");
  const refreshLabel = l("Refresh tables", "刷新统计表");
  const plateLabel = l("Target plate", "目标孔板");
  return (
    <section className="lis-table">
      <div className="lis-table-select">
        {!!snapshot?.samples.length && (
          <select data-lis-source="" aria-label={l("Data source", "数据来源")} disabled={disabled}
            value={saved ? "saved" : "live"}
            onChange={(e) => { useSaved(e.target.value === "saved"); change("rows"); open(undefined); }}>
            <option value="live">{l("Workspace", "当前工作区")}</option>
            <option value="saved">{l("NCF file", "NCF 文件原值")}</option>
          </select>
        )}
        <label>
          {l("Statistical table template", "统计表模板")}
          <select data-lis-template="" data-lis-table="" value={choice} disabled={disabled || !catalog}
            onChange={(e) => change(e.target.value)}>
            <optgroup label={l("Built-in", "内置")}>
              {Object.entries(names).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </optgroup>
            {views.length > 0 && <optgroup label={l("My tables", "我的统计表")}>
              {views.map((v) => <option key={viewId(v)} value={viewId(v)}>{v.name}</option>)}
            </optgroup>}
            {!saved && templates.length > 0 && <optgroup label={l("Local templates", "本地模板库")}>
              {templates.map((t) => <option key={t.id} value={"local:" + t.id}>
                {[t.folder, t.name].filter(Boolean).join(" / ")}
              </option>)}
            </optgroup>}
            {file && <option value="file">{file.name}</option>}
            {catalog && !catalog.storage && <option disabled>{l("Saved tables unavailable", "无法读取已存表")}</option>}
            {!saved && library === null && <option disabled>{l("Local templates unavailable", "无法读取本地模板")}</option>}
            {((local && !templates.some((t) => "local:" + t.id === choice)) ||
              (choice.startsWith("view:") && !views.some((v) => viewId(v) === choice))) &&
              <option value={choice} disabled>{l("Reselect table", "请重新选择")}</option>}
          </select>
        </label>
        <button type="button" data-lis-import="" title={importLabel} aria-label={importLabel}
          disabled={disabled || !catalog} onClick={() => upload.current?.click()}><FolderOpen size={14}/></button>
        <input hidden ref={upload} data-lis-file="" type="file" accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) { open(f); change("file"); }
          }}/>
        <button type="button" title={refreshLabel} aria-label={refreshLabel} disabled={disabled}
          onClick={() => retry((n) => n + 1)}><RefreshCw size={14}/></button>
      </div>
      {!!ready?.plates && ready.plates.length > 1 && <label className="lis-target">
        {plateLabel}
        <select data-lis-plate="" value={plate} disabled={disabled} onChange={(e) => {selectPlate(e.target.value);setMapping(undefined)}}>
          <option value="" disabled>{l("Select a plate", "选择孔板")}</option>
          {ready.plates.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </label>}
      <BatchTemplateTargets targets={ready?.targets} selected={selected??{}} disabled={disabled} l={l}
        change={next=>setMapping({source:catalog,selected:next})}/>
      {error ? <span role="alert">{error}</span> : !ready
        ? <span role="status">{l("Reading table…", "正在读取统计表…")}</span>
        : data && <>
          <div data-lis-shape="" role="status">
            {catalog?.label} · {data.result.rows.toLocaleString()} {l(data.result.rows === 1 ? "row" : "rows", "行")} × {data.result.columns} {l("columns", "列")}
          </div>
          <div data-lis-preview="">
            <table>
              <thead><tr>{data.header.map((label, i) => <th key={i} title={label}>{label}</th>)}</tr></thead>
              <tbody>{data.preview.map((row, i) => <tr key={i}>
                {row.map((text, j) => <td key={j} title={text}>{text}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </>}
    </section>
  );
}
