import { useId, useLayoutEffect, useRef, useState } from "react";
import { Save, X } from "lucide-react";

type Props = {
  initialName: string;
  zh: boolean;
  busy: boolean;
  cancel: () => void;
  confirm: (title: string) => void;
};

export function SaveVersionDialog({ initialName, zh, busy, cancel, confirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [name, setName] = useState(initialName);
  const title = name.trim();
  // Both save endpoints count Unicode code points after trimming.
  const length = Array.from(title).length;
  const invalid = length === 0 || length > 160;
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    input.current!.focus();
    input.current!.select();
    return () => panel.close();
  }, []);

  return (
    <dialog ref={dialog} className="save-version" aria-labelledby={id}
      onCancel={event => { event.preventDefault(); cancel(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s")
          event.preventDefault();
        if (event.key === "Enter" && (event.nativeEvent.isComposing || event.repeat))
          event.preventDefault();
      }}>
      <form onSubmit={event => {
        event.preventDefault();
        if (!busy && !invalid) confirm(title);
      }}>
        <header>
          <Save size={16} aria-hidden="true"/>
          <h2 id={id}>{zh ? "保存分析版本" : "Save analysis version"}</h2>
          <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={cancel}><X size={16}/></button>
        </header>
        <div>
          <label htmlFor={id + "-name"}>{zh ? "版本名称" : "Version name"}</label>
          <output htmlFor={id + "-name"} aria-live="off">{length} / 160</output>
          <input ref={input} id={id + "-name"} autoComplete="off" value={name} required
            aria-invalid={invalid} aria-describedby={invalid ? id + "-error" : undefined}
            onChange={event => setName(event.target.value)} />
          <span id={id + "-error"} role="status">{invalid && (length === 0
            ? (zh ? "请输入版本名称。" : "Enter a version name.")
            : (zh ? "名称不能超过 160 个字符。" : "Use at most 160 characters."))}</span>
        </div>
        <footer>
          <button type="button" onClick={cancel}>{zh ? "取消" : "Cancel"}</button>
          <button type="submit" disabled={busy || invalid}>{zh ? "保存" : "Save"}</button>
        </footer>
      </form>
    </dialog>
  );
}
