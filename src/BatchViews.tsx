import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Files } from "lucide-react";
import type { BatchSource, Label } from "./batch-data";
import type { BatchSettings } from "./batch-settings";
import { localViews, newViewId, nextName, validName, type View } from "./batch-views";

type ViewIdentity = Pick<View, "uid" | "name">;

export const ViewScope = createContext<{
  session: object;
  scope?: string;
  opening?: import("./BatchTree").ViewLink;
  draft?: import("./BatchTableDraft").TableDraftActions;
  done?: () => void;
  initialHeat?: ViewIdentity;
  openHeat?: (view: View) => void;
  heatName?: (name: string) => void;
} | null>(null);

type Action = "create" | "duplicate" | "rename" | "delete" | "update";
type Props = {
  source: BatchSource;
  settings: BatchSettings;
  restore: (s: BatchSettings) => void;
  l: Label;
  disabled?: boolean;
};

export default function BatchViews(props: Props) {
  const [open, setOpen] = useState(false);
  const { l } = props;
  const context = useContext(ViewScope);
  const heat = props.settings.type === "heat";
  // An adjacent pane already received validated settings. Only select its
  // original view here, without starting another asynchronous restore.
  const [last, setLast] = useState<ViewIdentity | undefined>(heat ? context?.initialHeat : undefined);
  const remember = (view?: ViewIdentity) => {
    setLast(view && { name: view.name, uid: view.uid });
    if (heat && view) context?.heatName?.(view.name);
  };
  const [problem, fail] = useState("");
  const opening = context?.opening;
  useEffect(() => {
    if (
      !context ||
      !opening?.name ||
      opening.type !== props.settings.type ||
      opening.saved !== props.source.saved
    )
      return;
    let active = true;
    localViews(props.source, opening.type, context.session, context.scope, l)
      .then((model) => {
        if (!active) return;
        const view = model.views.find((v) => v.name === opening.name && v.uid === opening.uid);
        if (!view) throw Error(l("View no longer available", "视图已不存在"));
        props.restore(model.validate(view));
        remember(view);
      })
      .catch((e) => {
        if (active) fail(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) context.done?.();
      });
    return () => {
      active = false;
    };
  }, [opening, context?.session, context?.scope, props.settings.type, props.source.saved]);
  const label = l("My views", "我的视图");
  return (
    <>
      <button
        aria-haspopup="dialog"
        title={last ? l("Last opened or saved · ", "上次打开或保存 · ") + last.name : label}
        onClick={() => {
          fail("");
          setOpen(true);
        }}
      >
        <Files size={13} />
        {label}
      </button>
      {problem && <span role="alert">{problem}</span>}
      {open && <Manager {...props} last={last} remember={remember} close={() => setOpen(false)} />}
    </>
  );
}

function Manager({
  source,
  settings,
  restore,
  l,
  disabled,
  close,
  last,
  remember,
}: Props & { close: () => void; last?: ViewIdentity; remember: (v?: ViewIdentity) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const context = useContext(ViewScope);
  const session = context?.session ?? source;
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof localViews>>>();
  const [views, setViews] = useState<View[]>([]);
  const [index, select] = useState(0);
  const [name, setName] = useState("");
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const table = settings.type === "table";
  const openHeat = table ? undefined : context?.openHeat;
  // Renaming preserves identity. Never select a replacement with the same
  // name when a view was deleted while this table or map was still open.
  const isLast = (view: View) =>
    !!last && (last.uid ? view.uid === last.uid : !view.uid && view.name === last.name);
  const base = table ? l("Table", "统计表") : l("Heat map", "热图");
  const current = views[index];
  const title = table ? l("My statistics tables", "我的统计表") : l("My heat maps", "我的热图");
  const explain = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let active = true;
    localViews(source, settings.type, session, context?.scope, l)
      .then((model) => {
        if (!active) return;
        setStorage(model);
        setViews(model.views);
        const index = last ? model.views.findIndex(isLast) : 0;
        select(index);
        if (index < 0)
          explain(l("Previous view unavailable. Select a view.", "原视图已不可用，请重新选择。"));
      })
      .catch((e) => {
        if (active) explain(e);
      });
    return () => {
      active = false;
      node.close();
    };
  }, [context?.scope, session, settings.type]);
  const labels: Record<Action, string> = {
    create: l("New from current", "从当前新建"),
    duplicate: l("Duplicate", "创建副本"),
    rename: l("Rename", "重命名"),
    delete: l("Delete", "删除"),
    update: l("Replace with current", "用当前配置更新"),
  };
  const ask = (op: Action) => {
    setError("");
    setName(
      op === "create"
        ? (table && context?.draft?.name()) || nextName(views, base)
        : op === "duplicate"
          ? nextName(views, current.name)
          : current.name,
    );
    setAction(op);
  };
  const open = (alongside = false) => {
    if (!current || !storage || action) return;
    try {
      const validated = storage.validate(current);
      if (table && context?.draft) {
        context.draft.leave(() => {
          context.draft?.stored();
          restore(validated);
          remember(current);
          close();
        }, close);
        return;
      }
      if (alongside) {
        if (!openHeat || validated.type !== "heat") return;
        openHeat({ name: current.name, uid: current.uid, settings: validated });
      } else {
        restore(validated);
        remember(current);
      }
      close();
    } catch (e) {
      explain(e);
    }
  };
  const named = action === "create" || action === "duplicate" || action === "rename";
  const valid = !named || validName(name, views, action === "rename" ? index : undefined);
  const commit = async () => {
    if (!action || !valid || busy || !storage) return;
    setBusy(true);
    setError("");
    try {
      const next = views.slice();
      const n = name.trim().normalize("NFC");
      let focus = index;
      if (action === "delete") {
        next.splice(index, 1);
        focus = Math.max(0, Math.min(index, next.length - 1));
      } else if (action === "rename") next[index] = { ...current, name: n };
      else {
        const snapshot = { uid: action === "update" ? current.uid : newViewId(), name: n, settings: action === "duplicate" ? current.settings : settings };
        storage.validate(snapshot);
        if (action === "update") next[index] = snapshot;
        else {
          focus = next.length;
          next.push(snapshot);
        }
      }
      await storage.commit(next);
      // A user-directed save already has a destination. Do not append a
      // second copy of that same table when the parent window closes.
      if (table && (action === "create" || action === "update")) context?.draft?.stored();
      if (action === "create" || action === "update" || (action === "rename" && isLast(current)))
        remember(next[focus]);
      else if (action === "delete" && isLast(current)) remember();
      setViews(next);
      select(focus);
      setAction(undefined);
    } catch (e) {
      explain(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      className="bt-views"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!busy) {
          if (action) setAction(undefined);
          else close();
        }
      }}
    >
      <header>
        <b>{title}</b>
        <button
          className="bt-close"
          disabled={busy}
          aria-label={l("Close views", "关闭视图管理")}
          onClick={close}
        >
          ×
        </button>
      </header>
      <div className="bt-view-body">
        <p className="bt-note">
          {!storage
            ? error
              ? ""
              : l("Loading…", "读取中…")
            : storage.project
              ? l("Named views are included in project JSON. Results are recalculated.", "具名视图随项目 JSON 保存，结果重新计算。")
            : storage.persistent
              ? l(
                  "This browser & experiment only. Stores settings, including filters and formulas, without results.",
                  "仅本机浏览器和本实验。保存筛选、公式等配置，不保存统计结果。",
                )
              : l(
                  "Temporary workspace only. Download JSON to keep a copy.",
                  "仅当前工作区内存可用。长期保留请另存 JSON。",
                )}
        </p>
        <div className="bt-view-actions">
          <select
            size={6}
            value={current ? String(index) : ""}
            aria-label={l("Saved views", "已存视图")}
            disabled={!!action || !views.length}
            onDoubleClick={() => open()}
            onChange={(e) => {
              select(Number(e.target.value));
              setError("");
            }}
          >
            {views.length > 0 && !current && <option hidden disabled value="" />}
            {!views.length && (
              <option disabled value="">
                {l("No saved views", "暂无已存视图")}
              </option>
            )}
            {views.map((v, i) => (
              <option key={i} value={i} title={v.name}>
                {v.name}
              </option>
            ))}
          </select>
          <div>
            <button disabled={!current || !!action} onClick={() => open()}>
              {l("Open", "打开")}
            </button>
            {openHeat && (
              <button disabled={!current || !!action} onClick={() => open(true)}>
                {l("Open alongside", "并排打开")}
              </button>
            )}
            {(["create", "duplicate", "rename", "update", "delete"] as Action[]).map((op) => (
              <button
                key={op}
                aria-pressed={action === op}
                disabled={
                  !storage ||
                  !!action ||
                  (!current && op !== "create") ||
                  ((op === "create" || op === "update") && disabled)
                }
                onClick={() => ask(op)}
              >
                {labels[op]}
              </button>
            ))}
          </div>
        </div>
        {action ? (
          <form
            className="bt-tools"
            onSubmit={(e) => {
              e.preventDefault();
              void commit();
            }}
          >
            {named ? (
              <input
                aria-label={l("View name", "视图名称")}
                maxLength={64}
                value={name}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={!valid}
                disabled={busy}
              />
            ) : (
              <span>
                {action === "delete" ? l("Delete", "删除") : l("Replace", "覆盖")} “{current.name}”?
              </span>
            )}
            <button disabled={busy || !valid} type="submit">
              {action === "delete"
                ? l("Confirm delete", "确认删除")
                : action === "update"
                  ? l("Confirm replacement", "确认覆盖")
                  : l("OK", "确定")}
            </button>
            <button
              disabled={busy}
              type="button"
              onClick={() => {
                setAction(undefined);
                setError("");
              }}
            >
              {l("Cancel", "取消")}
            </button>
            {!valid && <small role="alert">{l("Choose a unique name.", "请输入不重复的名称。")}</small>}
          </form>
        ) : (
          <p className="bt-note">
            {l(
              "Open replaces the current layout. Save changes with Replace.",
              "打开将切换当前布局。如需保留修改，请先新建或更新配置。",
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>
  );
}
