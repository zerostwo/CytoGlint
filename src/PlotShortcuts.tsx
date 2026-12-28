import { useI18n } from "./i18n";

const groups = [
  [
    "Workspace",
    "工作区",
    [
      ["F4 / F3", "Next sample · with / without template at end", "下一样本 · 末管带模板 / 不带模板新建"],
      ["Ctrl + / −", "Next / previous in experiment manager", "实验管理器内切换下一 / 上一样本"],
      ["Ctrl [ / ]", "Previous / next sample", "上一个 / 下一个样本"],
      ["Ctrl / ⌘ O", "Open JSON or import FCS", "打开 JSON 或导入 FCS"],
      ["Ctrl / ⌘ N", "New blank experiment · File menu", "新建空白实验 · 文件菜单"],
      ["File ▾", "Close experiment · Ctrl W may close the tab", "关闭实验 · Ctrl W 可能直接关闭标签页"],
      ["Ctrl / ⌘ G", "Signatures and log", "项目签名与日志"],
      ["Ctrl / ⌘ S", "Save", "保存"],
      ["Ctrl / ⌘ Z", "Undo · Shift to redo", "撤销 · 加 Shift 重做"],
      ["Esc", "Exit tool or close dialog", "退出工具或关闭弹窗"],
    ],
  ],
  [
    "Plots",
    "绘图",
    [
      [
        "Ctrl 1–4",
        "New scatter / density / histogram / contour",
        "新建散点 / 密度 / 直方 / 等高线图",
      ],
      ["F2", "Edit focused axis or Bi handle", "输入当前轴范围或 Bi 零以下值"],
      ["Shift F10", "Plot menu from title", "图标题打开菜单"],
      ["Alt 1–4", "Change plot type", "切换图形类型"],
      ["Ctrl / ⌘ C", "Copy image when no gate is selected", "未选门时复制图像"],
      ["Ctrl D", "Duplicate selected gates or plot", "创建所选门或图的副本"],
      ["Ctrl A / F", "Auto / full range", "自动 / 完整范围"],
      ["Ctrl + / −", "Drag to zoom in / click to widen 20%", "框选放大 / 点击放宽 20%"],
      ["Ctrl M", "Pan", "平移"],
      ["Ctrl T / Alt T", "Threshold preview · Enter to pin", "阈值预览 · 回车固定"],
      ["← → / Home End", "Navigate the plot toolbar", "切换绘图工具或跳至首尾"],
    ],
  ],
  [
    "Gates",
    "圈门",
    [
      [
        "Ctrl R / P / E",
        "Rectangle / polygon / ellipse",
        "矩形 / 多边形 / 椭圆",
      ],
      ["Shift Enter", "Repeat gate from plot menu · Esc to exit", "图菜单连续圈门 · Esc 退出"],
      ["Ctrl Q / B", "Quadrant / bi-range", "象限 / 双区间"],
      ["Ctrl J / H / L", "Freehand / range / logic", "手绘 / 区间 / 逻辑"],
      [
        "Ctrl / ⌘ C · V",
        "Copy / paste compatible selected gate",
        "复制 / 粘贴选中的兼容门",
      ],
      ["Shift C", "Copy gate statistics · toggle headers", "复制门统计 · 切换表头"],
      ["Ctrl Shift C", "Copy gate statistics with headers", "复制门统计和表头"],
      ["← ↑ → ↓", "Nudge gate · Shift for 10 px", "微调选中门 · Shift 移动 10 像素"],
      ["F2 / Delete", "Rename / review deletion", "重命名 / 查看删除影响"],
    ],
  ],
  [
    "Analysis",
    "分析",
    [
      ["Alt Q", "Compensation bars", "补偿条"],
      ["Alt J", "Sample QC", "样本质控"],
      ["Alt M", "Auto compensation", "自动补偿"],
      ["Alt Shift J", "Batch QC", "批量质控"],
      ["Alt Shift M", "Match & preview controls", "对照匹配与预览"],
      ["Alt K", "Adjust coefficient", "微调系数"],
      ["Ctrl 5 / 6", "New cycle / proliferation plot", "新建周期 / 增殖图"],
      ["Alt 5 / 6", "Convert to cycle / proliferation", "当前图转为周期 / 增殖图"],
      ["Shift F10", "Experiment tree menu", "实验树菜单"],
    ],
  ],
] as const;
export function PlotShortcuts() {
  const zh = useI18n().locale === "zh-CN";
  return (
    <section className="ff-shortcuts">
      {groups.map(([en, cn, keys]) => (
        <section key={en}>
          <strong>{zh ? cn : en}</strong>
          {keys.map(([key, en, cn]) => (
            <div key={key}>
              <kbd>{key}</kbd>
              <span>{zh ? cn : en}</span>
            </div>
          ))}
        </section>
      ))}
    </section>
  );
}
