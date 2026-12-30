import { gateLabelHint } from "./analysis-options";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Check, ChevronLeft, ChevronRight, Minus } from "lucide-react";
import GatePalette from "./GatePalette";
import { gateEditKey, gatePriority, movePriority, type PriorityMove } from "./gate-manager";
import { allowsGateLabel } from "./plot-format";
import { useI18n } from "./i18n";
import { partitionNaming } from "./partition-rename";
import { resetQuadrant } from "./quadrant-gates";
import { setGate } from "./bridge";
import { useDisplayChannels } from "./AliasContext";
import { gatePlotKinds, gatePlotShortcut, type GatePlotKind } from "./gate-transfer";
import { managerShortcut, managerTransfer } from "./gate-manager-transfer";
import { gatePlotTargets } from "./gate-plot-targets";
import { gateColor, showsEventColor } from "./GateStyle";
import { isGeometricGate, isLogicalGate, type Gate } from "./types";
import type { GateManagerProps } from "./GateManager";

export type GateMenuPoint = { x: number; y: number; trigger: HTMLElement; aboveTrigger?: boolean };
export function GateMenu({
  point,
  close,
  children,
  label,
  back,
  initialSubmenu,
  rootTop,
  palette,
  createPlot,
}: {
  createPlot?: (kind: GatePlotKind) => void;
  back?: () => void;
  initialSubmenu?: string;
  rootTop?: { current: number | undefined };
  palette?: boolean;
  point: GateMenuPoint;
  close: () => void;
  children: ReactNode;
  label: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Only manager-owned menus need to inherit the workspace theme here.
  // Dialog menus must still render in the top layer of their own dialog.
  const studio = point.trigger.closest(".gm-tools,.gm-table")?.closest(".ff-studio");
  useLayoutEffect(() => {
    const node = panel.current!;
    const place = () => {
      // A color tool opened on a row near the bottom must leave its swatch
      // and gate name visible. Follow it when the table scrolls or resizes.
      const anchor = point.aboveTrigger ? point.trigger.getBoundingClientRect() : undefined;
      const preferredY = back ? rootTop?.current ?? point.y : point.y;
      const top = anchor && anchor.top >= node.offsetHeight + 10
        ? anchor.top - node.offsetHeight - 5 : anchor ? anchor.bottom + 5 : preferredY;
      node.style.left = Math.max(5, Math.min(anchor?.left ?? point.x, window.innerWidth - node.offsetWidth - 5)) + "px";
      const y = Math.max(5, Math.min(top, window.innerHeight - node.offsetHeight - 5));
      node.style.top = y + "px";
      // Subpages remount for keyboard focus. Keep the root's clamped top
      // when a shorter page opens near the bottom of the viewport.
      if (rootTop && !back) rootTop.current = y;
    };
    const outside = (e: Event) => {
      if (point.trigger.hasAttribute("aria-expanded") && point.trigger.contains(e.target as Node)) return;
      if (!node.contains(e.target as Node)) close();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    const entry = (initialSubmenu && node.querySelector<HTMLElement>(`[data-gate-submenu="${initialSubmenu}"]`)) ||
      node.querySelector<HTMLElement>("[data-gate-hex]") ||
      node.querySelector<HTMLButtonElement>("button:enabled");
    entry?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outside, true);
    const scroller = point.aboveTrigger ? point.trigger.closest(".manager-table-scroll") : null;
    scroller?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    window.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      scroller?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", close);
    };
  }, [point, close, initialSubmenu, rootTop]);
  return createPortal(
    <div
      role={palette ? "dialog" : "menu"}
      ref={panel}
      className="gm-menu"
      data-gate-manager={studio ? "" : undefined}
      aria-label={label}
      onContextMenu={(e) => e.preventDefault()}
      onBlur={(e) => {
        if (e.relatedTarget === point.trigger && point.trigger.hasAttribute("aria-expanded")) return;
        if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          close();
          point.trigger.focus({ preventScroll: true });
          return;
        }
        if (e.key === "Tab") {
          // This menu is portalled. Resume native tab order at the row,
          // not the end of the portal. Let the palette's form tab internally.
          if (e.currentTarget.querySelector("input")) {
            const fields = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
              "button:enabled,input:enabled,select:enabled"
            )).filter(el=>el.tabIndex >= 0 && el.getClientRects().length);
            if (e.target !== (e.shiftKey ? fields[0] : fields.at(-1))) return;
          }
          point.trigger.focus({ preventScroll: true });
          close();
          return;
        }
        if (e.target instanceof HTMLInputElement) return;
        const kind = createPlot && gatePlotShortcut(e.nativeEvent);
        if (kind && !e.defaultPrevented) {
          e.preventDefault();
          if (!e.repeat) createPlot?.(kind);
          return;
        }
        const command = !palette && managerShortcut(e, true);
        const edit = !palette && gateEditKey(e);
        if ((command || edit) && !e.nativeEvent.isComposing) {
          const item = e.currentTarget.querySelector<HTMLButtonElement>(
            command ? '[data-gm-transfer="' + command + '"]' : '[data-gm-edit="' + edit + '"]',
          );
          if (item) {
            e.preventDefault();
            if (!e.repeat && !item.disabled) item.click();
            return;
          }
        }
        if (e.key === "ArrowLeft" && back) {
          e.preventDefault();
          back();
          return;
        }
        if (e.key === "ArrowRight" && e.target instanceof HTMLButtonElement && e.target.dataset.gateSubmenu) {
          e.preventDefault();
          e.target.click();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
        const current = buttons.indexOf(e.target as HTMLButtonElement);
        const index =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? buttons.length - 1
              : current + (e.key === "ArrowDown" ? 1 : -1);
        buttons[(index + buttons.length) % buttons.length]?.focus();
      }}
    >
      {children}
    </div>,
    point.trigger.closest("dialog[open]") ?? studio ?? document.body,
  );
}

export function GateChoice({
  label,
  checked,
  disabled,
  action,
  title,
  detail,
  submenu,
  plotKey,
  command,
  edit,
}: {
  command?: "copy" | "duplicate";
  edit?: "Delete" | "F2";
  submenu?: "create" | "gating" | "ink";
  plotKey?: number;
  label: string;
  checked?: boolean | "mixed";
  disabled?: boolean;
  action: () => void;
  title?: string;
  detail?: ReactNode;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      aria-haspopup={submenu ? "menu" : undefined}
      data-gate-submenu={submenu}
      data-gm-transfer={command}
      data-gm-plot={plotKey}
      data-gm-edit={edit}
      aria-keyshortcuts={plotKey ? "Control+" + plotKey : !command ? edit : command === "copy" ? "Control+C Meta+C" : "Control+D Meta+D"}
      disabled={disabled}
      title={title}
      onClick={action}
    >
      <span>{checked === "mixed" ? <Minus size={13} /> : checked ? <Check size={13} /> : null}</span>
      <span>{label}</span>
      {detail}
      {edit && <kbd aria-hidden="true">{edit}</kbd>}
      {plotKey && <kbd aria-hidden="true">Ctrl+{plotKey}</kbd>}
    </button>
  );
}

export function GateActions({
  manager: p,
  transfer,
  point,
  close,
  gates,
  prioritize,
  reviewSelected,
  rename,
}: {
  manager: GateManagerProps;
  transfer: (action: "copy" | "duplicate") => void;
  point: GateMenuPoint;
  close: () => void;
  gates: Gate[];
  prioritize: () => void;
  reviewSelected: () => void;
  rename: (gate: Gate) => void;
}) {
  const { locale, t } = useI18n(),
    zh = locale === "zh-CN";
  const [page, navigate] = useState<"actions" | "create" | "gating" | "ink">("actions");
  const [returned, setReturned] = useState<string>();
  const rootTop = useRef<number>(undefined);
  const back = () => {
    setReturned(page);
    navigate("actions");
  };
  const plots = page === "gating";
  const [g] = gates,
    multi = gates.length > 1;
  const owner = p.sample.plots.find((plot) => plot.id === g.owner_plot_id);
  const geometry = isGeometricGate(g) ? g : undefined;
  const quadrant = geometry?.shape.type === "quadrant" ? geometry.shape : null;
  const captions = useDisplayChannels(p.sample);
  const batch = plots ? p.gateBatch?.(g) : undefined;
  const targets = plots ? gatePlotTargets(p.sample, g, captions, zh, t) : [];
  const marker = geometry && partitionNaming(p.sample, geometry, captions, zh);
  const group = marker?.group;
  const plan = !multi ? managerTransfer(p.sample, gates) : undefined;
  const copyable = plan?.copy;
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const adjust = (fn: () => void) => run(() => {
    point.trigger.focus({ preventScroll: true });
    fn();
  });
  const option = (key: "colorMembers" | "name" | "percent", label: string) => {
    const editable = gates.filter(gate =>
      key === "colorMembers" || allowsGateLabel(p.format(gate), key));
    const enabled = editable.map((gate) => {
      const style = p.styles?.get(gate.id),
        f = p.format(gate);
      if (key === "colorMembers") return showsEventColor(f, style);
      return style?.[key] !== false;
    });
    const all = enabled.length > 0 && enabled.every(Boolean);
    return (
      <GateChoice
        label={label}
        disabled={!editable.length}
        title={!editable.length ? gateLabelHint(key, zh) :
          editable.length < gates.length ? (zh ? "只修改允许显示的图" : "Only plots allowing this label are changed") : undefined}
        checked={all || (!enabled.some(Boolean) ? false : "mixed")}
        action={adjust(() =>
          p.onStyle(
            editable.map((g) => g.id),
            { [key]: !all },
          ),
        )}
      />
    );
  };
  const swatches = gates.map(gate=>gateColor(gate.id,p.format(gate),p.styles?.get(gate.id)));
  const mixedInk = swatches.some(color=>color!==swatches[0]);
  const inkLabel = zh ? "更改颜色…" : "Change color…";
  const priorityLabel = zh ? "颜色优先级" : "Color precedence";
  const order = gatePriority(p.sample.gates,p.order);
  const ids = gates.map(gate=>gate.id);
  const shortcut = (move:PriorityMove, label:string, icon:ReactNode) => {
    const next = movePriority(order, ids, move);
    return <button type="button" role="menuitem" aria-label={label} title={label}
      disabled={!order.some((id,i)=>next[i]!==id)} onClick={adjust(()=>p.onOrder(next))}>
      {icon}
    </button>;
  };
  const createLabel = zh ? "新建子图" : "Create plot";
  const applyLabel = zh ? "应用门到图" : "Gating";
  const title = multi ? (zh ? `已选 ${gates.length} 个门` : `${gates.length} gates selected`) : g.name;
  return (
    <GateMenu
      key={page}
      rootTop={rootTop}
      palette={page==="ink"}
      point={point}
      close={close}
      back={page === "actions" ? undefined : back}
      initialSubmenu={page === "actions" ? returned : undefined}
      createPlot={p.hosted && !p.busy && !multi && g.available !== false && (page === "actions" || page === "create")
        ? kind => { close(); p.onCreate(g, kind); } : undefined}
      label={plots ? applyLabel : page === "create" ? createLabel : page==="ink" ? inkLabel : title}
    >
      <strong title={title}>{title}</strong>
      {page === "ink" ? (
        <GatePalette color={swatches[0]} mixed={mixedInk} back={back}
          apply={color => {
            close();
            point.trigger.focus({ preventScroll: true });
            p.onStyle(ids, {color});
          }} />
      ) : page === "create" ? (
        <>
          <GateChoice
            label={zh ? "返回" : "Back"}
            detail={<ChevronLeft size={13} />}
            action={back}
          />
          <hr />
          {gatePlotKinds.map((kind, i) => (
            <GateChoice key={kind} label={t(`plots.kind.${kind}`)} disabled={g.available === false}
              plotKey={p.hosted ? i + 1 : undefined} action={run(() => p.onCreate(g, kind))} />
          ))}
        </>
      ) : plots ? (
        <>
          <GateChoice
            label={zh ? "返回" : "Back"}
            detail={<ChevronLeft size={13} />}
            action={back}
          />
          <hr />
          {p.onApplyMany && (
            <GateChoice
              label={zh ? "应用到多张图…" : "Apply to plots…"}
              action={run(() => p.onApplyMany?.(g))}
            />
          )}
          {batch && (
            <GateChoice label={batch.label} detail={String(batch.following.length)}
              disabled={!batch.following.length} action={run(batch.apply)} />
          )}
          {targets.map(({ plot, label, title, note, detail, blocked }) => (
            <button key={plot.id} type="button" role="menuitemcheckbox" className="gm-target"
              data-plot-id={plot.id} title={title} aria-checked={plot.population_gate_id === g.id}
              disabled={!!blocked} onClick={run(() => p.onApply(g.id, plot.id))}>
              <span>{plot.population_gate_id === g.id && <Check size={13} />}</span>
              <span>{label}</span>
              {note && <small>{note}</small>}
              <span className="gm-target-detail">{detail}</span>
            </button>
          ))}
        </>
      ) : (
        <>
          {!multi && (
            <>
              <GateChoice
                label={createLabel}
                submenu="create"
                detail={<ChevronRight size={14} />}
                disabled={g.available === false}
                action={() => navigate("create")}
              />
              {p.hosted && (
                <GateChoice
                  label={applyLabel}
                  submenu="gating"
                  disabled={g.available === false || !p.sample.plots.some((plot) => plot.kind !== "spectrum")}
                  detail={<ChevronRight size={14} />}
                  action={() => navigate("gating")}
                />
              )}
              <GateChoice
                label={owner ? (zh ? "打开所属图" : "Open owning plot") : zh ? "选择门" : "Select gate"}
                title={owner?.name}
                action={run(() => p.onSelect(g))}
              />
              {p.onCopy && (
                <GateChoice
                  label={copyable?.partition ? (zh ? "复制整组门" : "Copy group") : (zh ? "复制门" : "Copy gate")}
                  disabled={!copyable}
                  command={p.hosted ? "copy" : undefined}
                  detail={p.hosted && <kbd aria-hidden="true">Ctrl+C</kbd>}
                  action={adjust(() => {
                    if (p.hosted) transfer("copy");
                    else if (geometry && owner) p.onCopy?.(geometry, owner);
                  })}
                />
              )}
              {p.hosted && (
                <GateChoice
                  label={copyable?.partition ? (zh ? "创建整组门副本" : "Duplicate group") : (zh ? "创建门副本" : "Duplicate gate")}
                  disabled={!plan?.duplicate}
                  command="duplicate"
                  title={plan?.duplicate ? owner?.name : zh ? "此门无法在所属图创建副本" : "Cannot duplicate this gate on its plot"}
                  detail={<kbd aria-hidden="true">Ctrl+D</kbd>}
                  action={adjust(() => transfer("duplicate"))}
                />
              )}
              <hr />
              {isLogicalGate(g) && <GateChoice
                label={zh ? "编辑逻辑门" : "Edit logical gate"}
                disabled={g.can_rename === false}
                action={run(() => p.onRename(g))}
              />}
              <GateChoice
                label={zh ? "重命名" : "Rename"}
                edit="F2"
                disabled={g.can_rename === false}
                title={g.can_rename === false ? t("controlGates.protectedName") : undefined}
                action={run(() => rename(g))}
              />
              {quadrant && (
                <GateChoice
                  label={zh ? "复位象限倾角" : "Reset quadrant angles"}
                  disabled={g.available === false}
                  action={run(() => void p.onRun(() => setGate(g.id, {shape: resetQuadrant(quadrant)})))}
                />
              )}
              {marker && (
                <GateChoice
                  label={(zh ? "按 CD 标记命名" : "Name with CD marker") + " · " + marker.name}
                  title={marker.issue ?? marker.name}
                  disabled={!!marker.issue}
                  action={run(() => p.onRename(g, marker.name))}
                />
              )}
              {group && (
                <GateChoice
                  label={group.label}
                  title={group.title}
                  disabled={group.disabled}
                  action={run(() => void p.onRun(() => setGate(g.id, {partition: group.payload})))}
                />
              )}
              <GateChoice
                label={zh ? "删除门" : "Delete gate"}
                edit="Delete"
                disabled={g.can_delete === false}
                title={g.can_delete === false ? t("controlGates.protectedGate") : undefined}
                action={run(() => p.onDelete(g))}
              />
              <hr />
              <GateChoice
                label={zh ? "颜色和格式…" : "Color and format…"}
                detail={<i style={{ background: gateColor(g.id, p.format(g), p.styles?.get(g.id)) }} />}
                action={run(() => p.onEditStyle(g))}
              />
              {p.onPlotFormat && g.owner_plot_id && p.sample.plots.some(plot=>plot.id===g.owner_plot_id && plot.kind!=="spectrum") &&
                <GateChoice label={zh ? "图形格式…" : "Plot format…"} disabled={p.busy}
                  title={p.sample.plots.find(plot=>plot.id===g.owner_plot_id)?.name}
                  action={run(()=>p.onPlotFormat?.(g.owner_plot_id!))}/>}
            </>
          )}
          {multi && (
            <>
              <GateChoice label={zh ? "删除所选门" : "Delete selected gates"} edit="Delete" action={run(reviewSelected)} />
              <hr />
            </>
          )}
          <GateChoice submenu="ink" label={inkLabel} detail={<i className={mixedInk ? "gm-mixed" : undefined}
            style={mixedInk ? undefined : {background:swatches[0]}}/>} action={()=>navigate("ink")}/>
          {option("colorMembers", zh ? "显示门颜色" : "Show color")}
          <div className="gm-priority" role="group" aria-label={priorityLabel}>
            <GateChoice label={zh ? "调整颜色优先级" : priorityLabel} action={adjust(prioritize)} />
            {shortcut("top",zh?"置顶":"To top",<ArrowUpToLine size={13}/>)}
            {shortcut("up",zh?"上移":"Up",<ArrowUp size={13}/>)}
            {shortcut("down",zh?"下移":"Down",<ArrowDown size={13}/>)}
            {shortcut("bottom",zh?"置底":"To bottom",<ArrowDownToLine size={13}/>)}
          </div>
          {option("name", zh ? "显示门名" : "Show name")}
          {option("percent", zh ? "显示百分比" : "Show percentage")}
          {(p.onGatingML || (!multi && p.onExport)) && (
            <>
              <hr />
              {!multi && p.onExport && (
                <GateChoice
                  label={zh ? "导出事件…" : "Export events…"}
                  disabled={g.available === false}
                  action={run(() => p.onExport?.(g))}
                />
              )}
              {p.onGatingML && (
                <>
                  <GateChoice
                    label={multi
                      ? zh ? "所选门及依赖 · Gating-ML" : "Selected + parents · Gating-ML"
                      : zh ? "导出 Gating-ML…" : "Export Gating-ML…"}
                    action={run(() => p.onGatingML?.(multi ? gates : g))}
                  />
                  <GateChoice
                    label={zh ? "全部门 · Gating-ML" : "All gates · Gating-ML"}
                    action={run(() => p.onGatingML?.())}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
    </GateMenu>
  );
}
