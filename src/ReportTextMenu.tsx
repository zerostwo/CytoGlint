import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ClipboardPaste, Copy, Scissors, TextSelect, Trash2, Type } from "lucide-react";
import ReportContext, { type ReportPoint } from "./ReportContext";
import { replaceReportText, textRange, type TextRange, type TextUpdate } from "./report-text-edit";

type Target = {
  point: ReportPoint;
  input: HTMLTextAreaElement;
  range: TextRange;
  value: string;
  fields?: boolean;
};

export function useReportTextMenu({
  input, item, layout, workspace, fields, zh, notify, insertField, update, history,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  item?: string;
  layout: object;
  workspace: object;
  fields: readonly (readonly string[])[];
  zh: boolean;
  notify: (message: string) => void;
  insertField: (name: string) => void;
  update: (change: TextUpdate | undefined) => void;
  history: (redo: boolean) => void;
}) {
  const [menu, show] = useState<Target>();
  const request = useRef(0);
  // Permission prompts may outlive the selected item, document, or report.
  useLayoutEffect(() => {
    show(undefined);
    return () => { request.current++; };
  }, [item, layout, workspace]);

  function open(left: number, top: number) {
    const node = input.current;
    if (!item || !node) return;
    request.current++;
    show({ point: { left, top, x: 0, y: 0, item }, input: node, range: textRange(node), value: node.value });
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!item || e.defaultPrevented || e.nativeEvent.isComposing || e.altKey) return;
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      history(key === "y" || e.shiftKey);
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      const { left, bottom } = e.currentTarget.getBoundingClientRect();
      if (!e.repeat) open(left, bottom);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const dismiss = () => {
    show(undefined);
    if (!menu || input.current !== menu.input || menu.input.value !== menu.value) return;
    const { position, selectionEnd = position, direction } = menu.range;
    menu.input.focus({ preventScroll: true });
    menu.input.setSelectionRange(position, selectionEnd, direction);
  };
  function actions(target: Target) {
    const { input: node, range, value } = target;
    const { position: start, selectionEnd: end = start } = range;
    const selected = value.slice(start, end);
    const replace = (text: string) => update(replaceReportText(value, range, text));
    async function clipboard(key: "X" | "C" | "V") {
      const version = ++request.current;
      const current = () => version === request.current && input.current === node && node.isConnected &&
        document.activeElement === node && node.value === value && node.selectionStart === start && node.selectionEnd === end;
      try {
        if (key === "V") {
          const text = await navigator.clipboard.readText();
          if (!current()) return;
          if (text) replace(text);
          else notify(zh ? "剪贴板中没有文字。" : "No text on the clipboard.");
        } else {
          await navigator.clipboard.writeText(selected);
          if (!current()) return;
          if (key === "X") replace("");
          else notify(zh ? "已复制文字" : "Text copied.");
        }
      } catch {
        // Leave the text selected so the browser's native shortcut can be used.
        if (current()) notify(zh ? "无法访问剪贴板，请按 Ctrl/⌘+" + key + "。" : "Clipboard unavailable. Use Ctrl/⌘+" + key + ".");
      }
    }
    const commands = [
      { name: zh ? "剪切" : "Cut", icon: Scissors, shortcut: "Ctrl+X", disabled: !selected, action: () => void clipboard("X") },
      { name: zh ? "复制" : "Copy", icon: Copy, shortcut: "Ctrl+C", disabled: !selected, action: () => void clipboard("C") },
      { name: zh ? "粘贴" : "Paste", icon: ClipboardPaste, shortcut: "Ctrl+V", action: () => void clipboard("V") },
    ];
    const selection = [
      { name: zh ? "删除" : "Delete", icon: Trash2, shortcut: "Delete", disabled: !selected, action: () => replace("") },
      { name: zh ? "全选" : "Select all", icon: TextSelect, shortcut: "Ctrl+A", disabled: !value, action: () => node.select() },
    ];
    const common = { point: target.point, close: dismiss, history };
    return target.fields ? (
      <ReportContext {...common} key="text-fields" back={() => show({ ...target, fields: false })}
        parentShortcuts={[...commands, ...selection]} groups={[
          [{ name: zh ? "‹  返回" : "‹  Back", action: () => show({ ...target, fields: false }) }],
          fields.map(([name, en, cn]) => ({ id: name, name: zh ? cn : en, action: () => insertField(name) })),
        ]}/>
    ) : (
      <ReportContext {...common} key="text" groups={[
        [{ name: zh ? "插入" : "Insert", icon: Type, expand: true, action: () => show({ ...target, fields: true }) }],
        commands, selection,
      ]}/>
    );
  }
  return { open, key, menu: item && menu?.point.item === item ? actions(menu) : null };
}
