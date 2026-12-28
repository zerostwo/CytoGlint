import { FileOutput, Printer, SquareSigma } from "lucide-react";
import type { ReactNode } from "react";
import type { ViewLink } from "./BatchTree";
import type { Workspace } from "./types";
import type { Snapshot } from "./ncf-data";
import { hasMappedWells, newAnalysisView } from "./home-analysis";

type Props = {
  zh: boolean;
  workspace: Workspace;
  snapshot?: Snapshot | null;
  disabled: boolean;
  open: (link: ViewLink) => void;
  matrix: () => void;
  reports: () => void;
  lis: () => void;
};

// Distinct silhouettes keep the matrix and heat map legible beside the
// plate, plot-grid and table buttons at the toolbar's 14 px icon size.
function MatrixIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
      <path
        d="M3.5 1.5h-2v11h2m7-11h2v11h-2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <circle cx="5" cy="5" r="1.3" />
      <circle cx="9" cy="5" r="1" />
      <circle cx="5" cy="9" r="1" />
      <circle cx="9" cy="9" r="1.3" />
    </svg>
  );
}

function HeatIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
      {[0.35, 0.65, 1, 0.65, 1, 0.6, 1, 0.5, 0.3].map((opacity, i) => (
        <rect
          key={i}
          x={1 + (i % 3) * 4.2}
          y={1 + Math.floor(i / 3) * 4.2}
          width="3.4"
          height="3.4"
          rx=".5"
          opacity={opacity}
        />
      ))}
    </svg>
  );
}

export default function HomeAnalysis({ zh, workspace, snapshot, disabled, open, matrix, reports, lis }: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const mapped = hasMappedWells(workspace.samples, snapshot);
  const button = (name: string, icon: ReactNode, label: string, action: () => void, hint?: string) => (
    <button
      type="button"
      className={name}
      disabled={disabled || !!hint}
      aria-haspopup="dialog"
      aria-label={label}
      title={hint ? label + " · " + hint : label}
      onClick={action}
    >
      {icon}
    </button>
  );
  return (
    <>
      {button("home-matrix", <MatrixIcon />, l("Compensation matrix", "补偿矩阵"), matrix)}
      {button("home-stat-table", <SquareSigma size={14} />, l("New statistical table", "新建统计表"), () =>
        open(newAnalysisView("table", snapshot)),
      )}
      {button(
        "home-heat",
        <HeatIcon />,
        l("New heat map", "新建热图"),
        () => open(newAnalysisView("heat", snapshot)),
        mapped
          ? undefined
          : snapshot
            ? l("No mapped wells in this NCF", "NCF 中无已分配孔位")
            : l("Assign wells in Plate Manager", "请在孔板管理中分配孔位"),
      )}
      {button("home-print", <Printer size={14} />, l("Batch print reports", "批量打印报告"), reports)}
      {button("home-lis", <><FileOutput size={14} />LIS</>, l("Export to LIS", "导出到 LIS"), lis)}
    </>
  );
}
