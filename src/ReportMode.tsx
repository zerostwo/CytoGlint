type Props = {
  zh: boolean;
  auto: boolean;
  canEdit?: boolean;
  rebuildSample?: boolean;
  onManual: () => void;
  onAuto: () => void;
};

// The Auto command toggles in both directions. Keep the explicit Manual
// shortcut and route both entry points through the same guarded conversion.
export default function ReportMode({zh, auto, canEdit = true, rebuildSample, onManual, onAuto}: Props) {
  return (
    <div className="report-tabs report-mode" role="group" aria-label={zh ? "报告模式" : "Report mode"}>
      <button type="button" className={"sr-auto" + (rebuildSample ? " ro-rebuild-sample" : "")}
        aria-pressed={auto} disabled={auto && !canEdit}
        title={auto ? (zh ? "切换到手动编辑" : "Switch to manual editing")
          : (zh ? "自动编排，锁定内容" : "Generate and protect the automatic report")}
        onClick={auto ? onManual : onAuto}>
        {zh ? "自动" : "Auto"}
      </button>
      <button type="button" className="sr-manual" aria-pressed={!auto} disabled={!canEdit}
        onClick={() => auto && onManual()}>
        {zh ? "手动编辑" : "Manual"}
      </button>
    </div>
  );
}
