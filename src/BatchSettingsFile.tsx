import BatchViews from "./BatchViews";
import { readBatchTemplate } from "./batch-template";
import { useState } from "react";
import { FolderOpen, Save } from "lucide-react";
import { limit, loadSettings, saveSettings, type BatchSettings } from "./batch-settings";
import type { BatchSource, Label } from "./batch-data";

export default function BatchSettingsFile({
  source,
  settings,
  restore,
  l,
  disabled,
}: {
  source: BatchSource;
  settings: BatchSettings;
  restore: (s: BatchSettings) => void;
  l: Label;
  disabled?: boolean;
}) {
  const [message, setMessage] = useState("");
  const tooLarge = l("Settings file exceeds 2 MiB.", "配置文件超过 2 MiB。");
  const save = () => {
    const blob = new Blob([saveSettings(source, settings)], { type: "application/json" });
    if (blob.size > limit) {
      setMessage(tooLarge);
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "CytoGlint-" + settings.type + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    setMessage("");
  };
  const load = async (file: File) => {
    try {
      if (file.size > limit) throw Error(tooLarge);
      const text = await file.text();
      if (readBatchTemplate(text, settings.type, l)) {
        setMessage(l("Right-click Tables or Heat maps → New from template…", "请右键统计表或热图目录，选择「从模板新建…」。"));
        return;
      }
      restore(loadSettings(text, source, settings.type, l));
      setMessage(l("Restored", "已恢复"));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <BatchViews source={source} settings={settings} l={l} restore={restore} disabled={disabled} />
      <button
        onClick={save}
        disabled={disabled}
        title={l(
          "JSON with layout, filters and sample names. No event data.",
          "JSON 含布局、筛选条件及样本名，不含事件数据。",
        )}
      >
        <Save size={13} />
        {l("Save settings", "保存配置")}
      </button>
      <label className="bt-file">
        <FolderOpen size={13} />
        {l("Load settings", "恢复配置")}
        <input
          type="file"
          accept=".json"
          aria-label={l("Load settings", "恢复配置")}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void load(file);
          }}
        />
      </label>
      {message && <span role="status">{message}</span>}
    </>
  );
}
