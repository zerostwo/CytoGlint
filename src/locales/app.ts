export const appMessages: Record<string, { en: string; "zh-CN": string }> = {
  "app.logicleBelowZero": {en:"Below-zero range", "zh-CN":"零以下范围"},
  "app.axisBelowZero": {en:"{axis} below-zero range", "zh-CN":"{axis} 轴零以下范围"},
  "app.logicleCustom": {en:"Custom parameters", "zh-CN":"自定义参数"},
  "app.logicleAutomatic": {en:"Automatic", "zh-CN":"自动"},
  "app.axisAutoLogicle": {en:"Calculate {axis} automatic Logicle", "zh-CN":"自动计算 {axis} 轴 Logicle"},
  "app.parameters": {
    en: "Parameters",
    "zh-CN": "参数",
  },
  "app.exported": {
    en: "Project exported",
    "zh-CN": "项目已导出",
  },
  "app.subtitle": {
    en: "Flow cytometry analysis",
    "zh-CN": "流式细胞分析",
  },
  "app.localWorkspace": {
    en: "Local workspace",
    "zh-CN": "本地工作空间",
  },
  "app.local": {
    en: "LOCAL",
    "zh-CN": "本地",
  },
  "app.samples": {
    en: "Samples",
    "zh-CN": "样本",
  },
  "app.importFcs": {
    en: "Import FCS",
    "zh-CN": "导入 FCS",
  },
  "app.importNcf": {
    en: "Import NCF snapshot",
    "zh-CN": "导入 NCF 快照",
  },
  "app.restoreNcfOrdinary": { en: "Restore NCF ordinary controls", "zh-CN": "恢复 NCF 普通补偿对照" },
  "app.restoreNcfSpectral": { en: "Restore NCF spectral controls", "zh-CN": "恢复 NCF 光谱对照" },
  "app.ncfSpectralRecovery": { en: "NCF spectral recovery report", "zh-CN": "NCF 光谱恢复报告" },
  "app.ncfSpectralCounts": { en: "{controls} controls · {updated} updated on import", "zh-CN": "{controls} 个对照 · 导入时更新 {updated} 个" },
  "app.ncfRecovery": { en: "NCF recovery report", "zh-CN": "NCF 恢复报告" },
  "app.ncfRecoveryOwner": { en: "Control specimen {id}", "zh-CN": "对照标本 {id}" },
  "app.ncfRecoveryCounts": { en: "{donors} controls · {recipients} linked samples · {updated} updated on import", "zh-CN": "{donors} 个对照 · {recipients} 个链接样本 · 导入时更新 {updated} 个" },
  "app.ncfRecoveryRestored": { en: "Restored", "zh-CN": "已恢复" },
  "app.ncfRecoverySnapshot": { en: "Independent snapshot", "zh-CN": "独立快照" },
  "app.addSample": {
    en: "Add sample",
    "zh-CN": "添加样本",
  },
  "app.eventSeparator": {
    en: "events ·",
    "zh-CN": "事件 ·",
  },
  "app.channels": {
    en: "Channels",
    "zh-CN": "通道",
  },
  "app.controlBadge": {
    en: "· Compensation control",
    "zh-CN": "· 补偿控制",
  },
  "app.linkedBadge": {
    en: "· Linked",
    "zh-CN": "· 已链接",
  },
  "app.emptySamples": {
    en: "Import FCS or open the demo",
    "zh-CN": "导入 FCS 或打开演示数据",
  },
  "app.gates": {
    en: "Gate hierarchy",
    "zh-CN": "门控层级",
  },
  "app.allEvents": {
    en: "All events",
    "zh-CN": "全部事件",
  },
  "app.firstGate": {
    en: "Draw your first gate",
    "zh-CN": "在图中绘制第一个门",
  },
  "app.explorePopulation": {
    en: "Explore a cell population",
    "zh-CN": "从细胞群体开始探索",
  },
  "app.engine": {
    en: "Local Rust engine",
    "zh-CN": "本地 Rust 计算引擎",
  },
  "app.device": {
    en: "Data stays on this device",
    "zh-CN": "数据留在当前设备",
  },
  "app.version": {
    en: "CytoGlint · Preview 0.1.13",
    "zh-CN": "CytoGlint · 预览版 0.1.13",
  },
  "app.workspace": {
    en: "Workspace",
    "zh-CN": "工作空间",
  },
  "app.populationAnalysis": {
    en: "Cell population analysis",
    "zh-CN": "细胞群体分析",
  },
  "app.downloadProject": { en: "Download JSON", "zh-CN":"下载 JSON" },
  "app.openProject": {
    en: "Open project",
    "zh-CN": "打开项目",
  },
  "app.saveProject": {
    en: "Save project",
    "zh-CN": "保存项目",
  },
  "app.eyebrow": {
    en: "EXPLORE YOUR CELLS",
    "zh-CN": "探索细胞群体",
  },
  "app.heading": {
    en: "See your cell populations clearly",
    "zh-CN": "让细胞群体清晰可见",
  },
  "app.description": {
    en: "From raw events to gated statistics, every step runs locally.",
    "zh-CN": "从原始事件到门控统计，在本地完成每一步。",
  },
  "app.demoLoaded": {
    en: "Loaded 50,000 synthetic demo events",
    "zh-CN": "已载入 50,000 个合成演示事件",
  },
  "app.demo": {
    en: "Demo data",
    "zh-CN": "演示数据",
  },
  "app.dismissError": {
    en: "Dismiss error",
    "zh-CN": "关闭错误",
  },
  "app.dismissNotice": {
    en: "Dismiss notification",
    "zh-CN": "关闭提示",
  },
  "app.currentSample": {
    en: "Current sample",
    "zh-CN": "当前样本",
  },
  "app.loading": {
    en: "Waiting for data",
    "zh-CN": "等待载入",
  },
  "app.totalEvents": {
    en: "Total events",
    "zh-CN": "总事件数",
  },
  "app.events": {
    en: "events",
    "zh-CN": "事件",
  },
  "app.populationPrefix": {
    en: "Population ·",
    "zh-CN": "当前群体 ·",
  },
  "app.signal": {
    en: "Signal processing",
    "zh-CN": "信号处理",
  },
  "app.unmixed": {
    en: "Unmixed",
    "zh-CN": "已解混",
  },
  "app.compensated": {
    en: "Compensated",
    "zh-CN": "已应用补偿",
  },
  "app.raw": {
    en: "Raw signal",
    "zh-CN": "原始信号",
  },
  "app.distribution": {
    en: "Population distribution",
    "zh-CN": "群体分布",
  },
  "app.reference": {
    en: "Reference spectra",
    "zh-CN": "参考光谱",
  },
  "app.sharing": {
    en: "Share compensation",
    "zh-CN": "补偿共享",
  },
  "app.quickShortcut": {
    en: "Compensation bars · Alt + Q",
    "zh-CN": "补偿条 · Alt + Q",
  },
  "app.quick": {
    en: "Compensation bars",
    "zh-CN": "补偿条",
  },
  "app.advanced": {
    en: "Advanced analysis",
    "zh-CN": "高级分析",
  },
  "app.compensation": {
    en: "Compensation settings",
    "zh-CN": "补偿设置",
  },
  "app.compensationReset": {
    en: "Compensation reset",
    "zh-CN": "补偿已重置",
  },
  "app.clearAll": {
    en: "Clear all compensation",
    "zh-CN": "清除全部补偿",
  },
  "app.density": {
    en: "Density",
    "zh-CN": "密度",
  },
  "app.scatter": {
    en: "Scatter",
    "zh-CN": "散点",
  },
  "app.gateToolbar": {
    en: "Gate drawing tools",
    "zh-CN": "门控绘图工具",
  },
  "app.select": {
    en: "Select",
    "zh-CN": "选择",
  },
  "app.rectangle": {
    en: "Rectangle gate",
    "zh-CN": "矩形门",
  },
  "app.polygon": {
    en: "Polygon gate",
    "zh-CN": "多边形门",
  },
  "app.ellipse": {
    en: "Ellipse gate",
    "zh-CN": "椭圆门",
  },
  "app.selectHint": {
    en: "Click a gate to view population statistics",
    "zh-CN": "点击门查看群体统计",
  },
  "app.polygonHint": {
    en: "Click vertices; double-click to close · Esc cancels",
    "zh-CN": "逐点点击，双击闭合 · Esc 取消",
  },
  "app.dragHint": {
    en: "Drag to draw a gate · Esc cancels",
    "zh-CN": "拖动绘制门 · Esc 取消",
  },
  "app.gateName": {
    en: "Gate name",
    "zh-CN": "门名称",
  },
  "app.newGateName": {
    en: "New gate name",
    "zh-CN": "新门名称",
  },
  "app.parent": {
    en: "Parent population",
    "zh-CN": "父群体",
  },
  "app.newGateParent": {
    en: "New gate parent population",
    "zh-CN": "新门父群体",
  },
  "app.gateDataHint": {
    en: "Full-data gating · Axes and transforms are saved with each gate",
    "zh-CN": "完整数据门控 · 坐标和变换随门保存",
  },
  "app.startingEngine": {
    en: "Starting the local analysis engine…",
    "zh-CN": "正在启动本地分析引擎…",
  },
  "app.plotPreview": {
    en: "Plot preview",
    "zh-CN": "绘图预览",
  },
  "app.eventNoun": {
    en: "events",
    "zh-CN": "事件",
  },
  "app.matchingGates": {
    en: "Only gates matching these axes and transforms are shown",
    "zh-CN": "仅叠加匹配当前坐标轴与变换的门",
  },
  "app.fullEvents": {
    en: "Gating and statistics use all events",
    "zh-CN": "门控与统计使用全部事件",
  },
  "app.computing": {
    en: "Computing…",
    "zh-CN": "计算中…",
  },
  "app.statistics": {
    en: "Population statistics",
    "zh-CN": "群体统计",
  },
  "app.exportData": {
    en: "Export data",
    "zh-CN": "导出数据",
  },
  "app.closeExport": {
    en: "Close export menu",
    "zh-CN": "关闭导出菜单",
  },
  "app.exportAll": {
    en: "All events ·",
    "zh-CN": "全部事件 ·",
  },
  "app.exportGate": {
    en: "Selected gate ·",
    "zh-CN": "所选门 ·",
  },
  "app.validEvents": {
    en: "Valid events",
    "zh-CN": "有效事件",
  },
  "app.median": {
    en: "Median",
    "zh-CN": "中位数",
  },
  "app.mean": {
    en: "Mean",
    "zh-CN": "均值",
  },
  "app.sd": {
    en: "Standard deviation",
    "zh-CN": "标准差",
  },
  "app.cv": {
    en: "CV (%)",
    "zh-CN": "CV (%)",
  },
  "app.emptyStats": {
    en: "Import a sample to see full-population statistics",
    "zh-CN": "导入样本后显示完整群体统计",
  },
  "app.independent": {
    en: "Independent implementation · Synthetic validation does not establish NovoExpress equivalence",
    "zh-CN": "独立实现 · 合成数据验证不代表与 NovoExpress 数值等价",
  },
  "app.processing": {
    en: "Processing",
    "zh-CN": "正在处理",
  },
  "app.ready": {
    en: "Workspace ready",
    "zh-CN": "工作空间就绪",
  },
  "app.residualCleared": {
    en: "Residual compensation cleared; reference unmixing retained",
    "zh-CN": "已清除残余，保留参考解混",
  },
  "app.compensationApplied": {
    en: "Compensation applied to all events",
    "zh-CN": "补偿已应用于全部事件",
  },
  "app.referenceApplied": {
    en: "Reference spectra applied",
    "zh-CN": "参考光谱已应用",
  },
  "analysis.histogram": {
    en: "Histogram",
    "zh-CN": "直方图",
  },
  "analysis.proliferation": {
    en: "Proliferation · Generation mixture",
    "zh-CN": "增殖 · 代际混合模型",
  },
  "analysis.fitTotal": {
    en: "Total fit",
    "zh-CN": "拟合总量",
  },
  "analysis.chart": {
    en: "Full-population histogram and model fit curves",
    "zh-CN": "完整群体直方图和模型拟合曲线",
  },
  "analysis.logSignal": {
    en: "Log₁₀ signal intensity",
    "zh-CN": "Log₁₀ 信号强度",
  },
  "analysis.linearSignal": {
    en: "Linear signal intensity",
    "zh-CN": "线性信号强度",
  },
  "analysis.fullHistogram": {
    en: "Full-event histogram",
    "zh-CN": "完整事件直方图",
  },
  "analysis.invalidBins": {
    en: "Bins must be an integer between 16 and 512.",
    "zh-CN": "分箱数须为 16–512 的整数。",
  },
  "analysis.invalidRange": {
    en: "Maximum must exceed minimum, and both bounds must be finite.",
    "zh-CN": "最大值必须大于最小值，且范围必须为有限数值。",
  },
  "analysis.eyebrow": {
    en: "FULL POPULATION ANALYSIS",
    "zh-CN": "完整群体分析",
  },
  "analysis.close": {
    en: "Close advanced analysis",
    "zh-CN": "关闭高级分析",
  },
  "analysis.caution": {
    en: "Experimental models; not compared with NovoExpress outputs. Synthetic demos are not validated DNA or proliferation experiment data.",
    "zh-CN":
      "实验性模型；尚未与 NovoExpress 输出对照。合成演示数据并非经验证的 DNA 或增殖实验数据。",
  },
  "analysis.type": {
    en: "Analysis type",
    "zh-CN": "分析类型",
  },
  "analysis.typeLabel": {
    en: "Advanced analysis type",
    "zh-CN": "高级分析类型",
  },
  "analysis.channel": {
    en: "Signal channel",
    "zh-CN": "信号通道",
  },
  "analysis.channelLabel": {
    en: "Advanced analysis channel",
    "zh-CN": "高级分析通道",
  },
  "analysis.bins": {
    en: "Bins",
    "zh-CN": "分箱数",
  },
  "analysis.binsLabel": {
    en: "Histogram bins",
    "zh-CN": "直方图分箱数",
  },
  "analysis.min": {
    en: "Lower bound",
    "zh-CN": "范围下界",
  },
  "analysis.max": {
    en: "Upper bound",
    "zh-CN": "范围上界",
  },
  "analysis.g1Mean": {
    en: "Initial G1 mean",
    "zh-CN": "G1 均值初值",
  },
  "analysis.g2Mean": {
    en: "Initial G2 mean",
    "zh-CN": "G2 均值初值",
  },
  "analysis.g1Sd": {
    en: "Initial G1 standard deviation",
    "zh-CN": "G1 标准差初值",
  },
  "analysis.g2Sd": {
    en: "Initial G2 standard deviation",
    "zh-CN": "G2 标准差初值",
  },
  "analysis.parentMean": {
    en: "Parent peak Log₁₀",
    "zh-CN": "亲代峰 Log₁₀",
  },
  "analysis.sigma": {
    en: "Peak width σ (Log₁₀)",
    "zh-CN": "峰宽 σ (Log₁₀)",
  },
  "analysis.generations": {
    en: "Generations",
    "zh-CN": "代数",
  },
  "analysis.ratio": {
    en: "Daughter / parent intensity ratio",
    "zh-CN": "子代 / 亲代强度比",
  },
  "analysis.proliferationHint": {
    en: "Bounds, parent peak and peak width use Log₁₀ coordinates; nonpositive values are excluded. The daughter / parent intensity ratio is usually 0.5.",
    "zh-CN":
      "范围、亲代峰和峰宽均使用 Log₁₀ 坐标；非正值过滤后再分析。子代 / 亲代强度比通常为 0.5。",
  },
  "analysis.dnaHint": {
    en: "DNA analysis uses linear intensity. Choose a DNA channel and exclude debris and doublets before setting G1 / G2 peaks and bounds.",
    "zh-CN":
      "DNA 分析使用线性强度。请先选择合适的 DNA 通道并排除碎片、双细胞，再设定 G1 / G2 峰与范围。",
  },
  "analysis.calculate": {
    en: "Calculate histogram",
    "zh-CN": "计算直方图",
  },
  "analysis.runFit": {
    en: "Run experimental fit",
    "zh-CN": "运行实验性拟合",
  },
  "analysis.rerunBeforeExport": {
    en: "Parameters changed; run again before exporting",
    "zh-CN": "参数已变化，请重新运行后导出",
  },
  "analysis.export": {
    en: "Export result JSON",
    "zh-CN": "导出结果 JSON",
  },
  "analysis.stale": {
    en: "Parameters changed; the previous result is shown below",
    "zh-CN": "参数已变更，下方仍为上次结果",
  },
  "analysis.computing": {
    en: "Computing across the full population…",
    "zh-CN": "正在对完整群体计算…",
  },
  "analysis.converged": {
    en: "Converged · Experimental review still required",
    "zh-CN": "已收敛 · 仍需实验判断",
  },
  "analysis.unconverged": {
    en: "Not converged · Do not treat as a successful fit",
    "zh-CN": "未收敛 · 不能作为成功拟合",
  },
  "analysis.indices": {
    en: "Proliferation indices",
    "zh-CN": "增殖指标",
  },
  "analysis.parameters": {
    en: "Model parameters",
    "zh-CN": "模型参数",
  },
  "analysis.empty": {
    en: "Set the channel and bounds to calculate the full-population histogram",
    "zh-CN": "设置通道与范围，计算完整群体直方图",
  },
  "analysis.noAutoFit": {
    en: "Selecting a model does not start a fit",
    "zh-CN": "选择模型不会自动运行拟合",
  },
  "plot.canvas": {
    en: "Flow cytometry scatter plot; select a gate shape in the toolbar, then draw on the plot",
    "zh-CN": "流式细胞散点图；使用工具栏选择门形状后在图中绘制",
  },
  "plot.empty": {
    en: "Import an FCS file to explore your data",
    "zh-CN": "导入 FCS 文件，开始探索你的数据",
  },
  "app.linear": {
    en: "Linear",
    "zh-CN": "线性",
  },
  "app.log10": {
    en: "Log₁₀",
    "zh-CN": "Log₁₀",
  },
  "app.asinh": {
    en: "Asinh",
    "zh-CN": "Asinh",
  },
  "app.logicle": {
    en: "Biexponential (Logicle)",
    "zh-CN": "双指数 (Logicle)",
  },
  "app.axisChannel": {
    en: "{axis} axis channel",
    "zh-CN": "{axis} 轴通道",
  },
  "app.axisTransform": {
    en: "{axis} axis transform",
    "zh-CN": "{axis} 轴变换",
  },
  "app.axisCofactor": {
    en: "{axis} axis Asinh cofactor",
    "zh-CN": "{axis} 轴 Asinh 系数",
  },
  "app.axisLogicle": {
    en: "{axis} axis Logicle {parameter}",
    "zh-CN": "{axis} 轴 Logicle {parameter}",
  },
  "app.deleteGateChildren": {
    en: "Delete {name} and its child gates",
    "zh-CN": "删除 {name} 及子门",
  },
  "app.deleteGate": {
    en: "Delete gate {name}",
    "zh-CN": "删除门 {name}",
  },
  "app.percentTotal": {
    en: "{percent}% of total",
    "zh-CN": "占总事件 {percent}%",
  },
  "app.exportedAll": {
    en: "Exported all events as {format}",
    "zh-CN": "已导出全部事件 {format}",
  },
  "app.exportedGate": {
    en: "Exported selected gate as {format}",
    "zh-CN": "已导出所选门 {format}",
  },
  "app.statsCompensated": {
    en: "Statistics use compensated linear signals across all {count} events in the current population; nonfinite values are excluded.",
    "zh-CN":
      "统计基于补偿后线性信号，覆盖当前群体全部 {count} 个事件；非有限值不参与统计。",
  },
  "app.statsRaw": {
    en: "Statistics use raw linear signals across all {count} events in the current population; nonfinite values are excluded.",
    "zh-CN":
      "统计基于原始线性信号，覆盖当前群体全部 {count} 个事件；非有限值不参与统计。",
  },
  "app.displayLanguage": {
    en: "Display language",
    "zh-CN": "显示语言",
  },
  "analysis.generation": {
    en: "Generation {index}",
    "zh-CN": "第 {index} 代",
  },
  "analysis.populationHint": {
    en: "All {count} events. Inspect the histogram before setting model parameters for your experiment.",
    "zh-CN": "全部 {count} 个事件。先检查直方图，再根据实验设置模型参数。",
  },
  "analysis.parameterLabel": {
    en: "Analysis parameter {parameter}",
    "zh-CN": "分析参数 {parameter}",
  },
  "analysis.includedExcluded": {
    en: "Included {included} · Excluded {excluded}",
    "zh-CN": "纳入 {included} · 排除 {excluded}",
  },
  "analysis.iterations": {
    en: "Iterations {count}",
    "zh-CN": "迭代 {count}",
  },
  "analysis.djf": {
    en: "DNA · Dean–Jett–Fox",
    "zh-CN": "DNA · Dean–Jett–Fox",
  },
  "analysis.watson": {
    en: "DNA · Watson pragmatic",
    "zh-CN": "DNA · Watson 实用模型",
  },
};
