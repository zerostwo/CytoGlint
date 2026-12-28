import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ViewLink } from "./BatchTree";
import type { BatchSource, Label } from "./batch-data";
import type { TableSettings } from "./batch-settings";
import { appendDraft, configuredTable, tableOrigin } from "./batch-views-draft";
import "./styles/BatchTableDraft.css";

type Draft = { name: string; version: number; settings?: TableSettings };
export type TableDraftActions = {
  name: () => string;
  capture: (settings: TableSettings) => void;
  stored: () => void;
  leave: (next: () => void, failed?: () => void) => void;
};

// Only a newly requested table participates. Existing named views, imported
// templates, reports and the general batch window keep explicit-save semantics.
export function useTableDraft(
  start: ViewLink | undefined,
  source: BatchSource,
  session: object,
  scope: string | undefined,
  version: number,
  retire: () => void,
  l: Label,
) {
  const enabled = start?.type === "table" && !start.name;
  const origin = useMemo(() => enabled ? tableOrigin(source, scope) : "", [source, scope, enabled]);
  // A strict append keeps the ticket and title. An in-flight save remains
  // bound to the exact roster it started with.
  const ticket = useMemo<Draft | undefined>(() =>
    enabled ? { name: start.draftName ?? "", version } : undefined, [start]);
  const draft = ticket?.version === version && start?.saved === source.saved ? ticket : undefined;
  const mounted = useRef<{ draft: Draft; origin: string } | undefined>(undefined);
  const pending = useRef<Draft | undefined>(undefined);
  const [saving, lock] = useState(false);
  const [error, fail] = useState("");
  const [ready, mark] = useState(false);
  useLayoutEffect(() => {
    mounted.current = draft && { draft, origin };
    fail("");
    if (ticket && !draft) retire();
    return () => { mounted.current = undefined; };
  }, [draft, ticket, origin]);

  const leave = (next: () => void, failed?: () => void) => {
    if (pending.current) return;
    if (!draft?.settings || !configuredTable(draft.settings)) return next();
    const current = () => mounted.current?.draft === draft && mounted.current.origin === origin && pending.current === draft;
    pending.current = draft;
    lock(true);
    fail("");
    void appendDraft(source, session, scope, draft.settings, draft.name, l, current)
      .then(() => { if (current()) next(); })
      .catch((e: unknown) => {
        if (!current()) return;
        fail(e instanceof Error ? e.message : String(e));
        failed?.();
      })
      .finally(() => {
        pending.current = undefined;
        lock(false);
      });
  };

  const actions: TableDraftActions | undefined = draft && {
    name: () => draft.name.trim(),
    capture(settings) {
      draft.settings = settings;
      const configured = configuredTable(settings);
      if (configured !== ready) mark(configured);
    },
    stored() { if (mounted.current?.draft === draft && mounted.current.origin === origin) retire(); },
    leave,
  };
  const header = draft && (
    <label className="bt-draft" data-ready={ready} title={l("Close to save added columns or row settings", "添加列或配置行后，关闭时保存")}>
      <span aria-live="polite">{saving ? l("Saving…", "保存中…") : ready ? l("Save on close", "关闭时保存") : l("Draft", "草稿")}</span>
      <input aria-label={l("Draft table name", "草稿表名")} maxLength={64}
        placeholder={l("Auto name", "自动命名")} disabled={saving}
        defaultValue={draft.name} onChange={e => { draft.name = e.target.value; }} />
    </label>
  );
  const warning = draft && error && (
    <div className="bt-draft-warning" role="alert">
      <span>{error}</span>
      <button type="button" onClick={retire}
        title={l("Keep editing without saving on close", "继续编辑，关闭时不自动保存")}>
        {l("Keep unsaved", "暂不保存")}
      </button>
    </div>
  );
  return { header, warning, actions, leave, saving };
}
