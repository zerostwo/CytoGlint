export const referenceMessages = {
  "ref.negativeAutomatic": {"en":"Automatic (Negative / Main)","zh-CN":"自动（Negative / Main）"},
  "ref.negativeAllEvents": {"en":"All Events","zh-CN":"全部事件"},
  "ref.negativeSelectionHelp": {"en":"Automatic uses Negative in the single-stain sample or Main in an external control. All Events uses every raw event. For the active unstained control, creating Main reassigns All Events to Main; other custom gates remain selected.","zh-CN":"自动选择使用单染样本的 Negative 或外部对照的 Main；全部事件使用所有原始事件。为当前未染对照创建 Main 后，全部事件会重新关联到 Main，其他自定义门保持原选择。"},
  "ref.open": {
    "en": "Generate from controls",
    "zh-CN": "从对照生成"
  },
  "ref.manualWarning": {
    "en": "A saved control setup is active. Automatic updates or Recalculate will replace manual reference coefficients and background settings. Turn off automatic updates to defer gate-driven changes.",
    "zh-CN": "已保存对照设置。自动更新或重新计算会替换手工参考系数和背景设置；关闭自动更新可暂缓门编辑引起的更新。"
  },
  "ref.close": {
    "en": "Close control reference setup",
    "zh-CN": "关闭对照光谱设置"
  },
  "ref.back": {
    "en": "Back to reference editor",
    "zh-CN": "返回参考光谱编辑器"
  },
  "ref.title": {
    "en": "Generate reference spectra",
    "zh-CN": "生成参考光谱"
  },
  "ref.description": {
    "en": "Assign positive and negative populations for each single-stain control. Preview the measured spectra before applying them.",
    "zh-CN": "为每个单染对照分配阳性和阴性群体，预览测得的光谱后再应用。"
  },
  "ref.target": {
    "en": "Target sample: {name}",
    "zh-CN": "目标样本：{name}"
  },
  "ref.choose": {
    "en": "Select…",
    "zh-CN": "请选择…"
  },
  "ref.missingSample": {
    "en": "Unavailable sample: {name}",
    "zh-CN": "样本不可用：{name}"
  },
  "ref.missingGate": {
    "en": "Unavailable gate: {name}",
    "zh-CN": "门不可用：{name}"
  },
  "ref.saved": {
    "en": "Saved control setup",
    "zh-CN": "已保存的对照设置"
  },
  "ref.valid": {
    "en": "Reference controls are valid.",
    "zh-CN": "参考对照有效。"
  },
  "ref.invalid": {
    "en": "Reference controls are invalid. The previously applied matrix is retained.",
    "zh-CN": "参考对照无效，保留之前应用的矩阵。"
  },
  "ref.liveHelp": {
    "en": "Gate changes recalculate the reference when automatic updates are enabled. Detector noise settings and residual compensation are preserved.",
    "zh-CN": "启用自动更新后，门变化将重新计算参考光谱，并保留检测器噪声设置和残余补偿。"
  },
  "ref.comparison": {
    "en": "Applied and calculated reference ratios",
    "zh-CN": "已应用和计算得到的参考比值"
  },
  "ref.detector": {
    "en": "Detector",
    "zh-CN": "检测器"
  },
  "ref.automatic": {
    "en": "From controls",
    "zh-CN": "来自对照"
  },
  "ref.refresh": {
    "en": "Recalculate saved controls",
    "zh-CN": "重新计算已保存对照"
  },
  "ref.detach": {
    "en": "Detach control setup",
    "zh-CN": "解除对照关联"
  },
  "ref.autoUpdate": {
    "en": "Update references automatically when gates change",
    "zh-CN": "门变化时自动更新参考光谱"
  },
  "ref.needsUpdate": {
    "en": "Control populations changed. Recalculate to update the applied reference.",
    "zh-CN": "对照群体已改变，请重新计算以更新应用的参考光谱。"
  },
  "ref.setup": {
    "en": "Control assignments",
    "zh-CN": "对照分配"
  },
  "ref.statistic": {
    "en": "Reference statistic",
    "zh-CN": "参考统计量"
  },
  "ref.negativeMode": {
    "en": "Negative control assignment",
    "zh-CN": "阴性对照分配方式"
  },
  "ref.individual": {
    "en": "Assign per source",
    "zh-CN": "逐来源分配"
  },
  "ref.shared": {
    "en": "Use shared unstained control",
    "zh-CN": "使用共享未染对照"
  },
  "ref.sharedSample": {
    "en": "Shared unstained sample",
    "zh-CN": "共享未染样本"
  },
  "ref.sharedGate": {
    "en": "Shared negative population",
    "zh-CN": "共享阴性群体"
  },
  "ref.controlNumber": {
    "en": "Reference control #{number}",
    "zh-CN": "参考对照 #{number}"
  },
  "ref.remove": {
    "en": "Remove reference control {number}",
    "zh-CN": "移除参考对照 {number}"
  },
  "ref.source": {
    "en": "Dye / output name",
    "zh-CN": "染料 / 输出名称"
  },
  "ref.sourceFor": {
    "en": "Reference control {number}: output name",
    "zh-CN": "参考对照 {number}：输出名称"
  },
  "ref.positiveSample": {
    "en": "Single-stain sample",
    "zh-CN": "单染样本"
  },
  "ref.sampleFor": {
    "en": "Reference control {number}: single-stain sample",
    "zh-CN": "参考对照 {number}：单染样本"
  },
  "ref.positiveGate": {
    "en": "Positive population",
    "zh-CN": "阳性群体"
  },
  "ref.positiveFor": {
    "en": "Reference control {number}: positive population",
    "zh-CN": "参考对照 {number}：阳性群体"
  },
  "ref.negativeSample": {
    "en": "Negative sample",
    "zh-CN": "阴性样本"
  },
  "ref.negativeSampleFor": {
    "en": "Reference control {number}: negative sample",
    "zh-CN": "参考对照 {number}：阴性样本"
  },
  "ref.negativeGate": {
    "en": "Negative population",
    "zh-CN": "阴性群体"
  },
  "ref.negativeFor": {
    "en": "Reference control {number}: negative population",
    "zh-CN": "参考对照 {number}：阴性群体"
  },
  "ref.normalization": {
    "en": "Normalization detector",
    "zh-CN": "归一化检测器"
  },
  "ref.normalizationFor": {
    "en": "Reference control {number}: normalization detector",
    "zh-CN": "参考对照 {number}：归一化检测器"
  },
  "ref.dataPeak": {
    "en": "Data peak (largest difference)",
    "zh-CN": "数据峰值（最大信号差）"
  },
  "ref.qualityChannel": {
    "en": "Quality check uses the positive plot X detector: {name}",
    "zh-CN": "质量检查使用阳性门图的 X 检测器：{name}"
  },
  "ref.qualityHelp": {
    "en": "Choose a positive gate on a raw-detector plot.",
    "zh-CN": "请在原始检测器图上选择阳性门。"
  },
  "ref.add": {
    "en": "Add single-stain control",
    "zh-CN": "添加单染对照"
  },
  "ref.algorithmHelp": {
    "en": "Uses all gated raw events. Quality requires at least one positive event, two negative events, nonzero negative SD and stain index ≥ 2. Reference differences are clipped at zero and normalized; normalization signal must be ≥ 1.",
    "zh-CN": "使用门内全部原始事件。质量检查要求至少 1 个阳性事件、2 个阴性事件、非零阴性标准差和染色指数 ≥ 2。参考信号差截零后归一化，归一化信号须 ≥ 1。"
  },
  "ref.solverHelp": {
    "en": "Existing compatible unmixing and residual settings are retained; a new spectral model uses event-based detector weights.",
    "zh-CN": "保留兼容的现有解混和残余设置；新光谱模型使用逐事件检测器权重。"
  },
  "ref.incomplete": {
    "en": "Select detectors, unique output names and distinct positive/negative populations for every control.",
    "zh-CN": "请选择检测器，并为每个对照填写唯一输出名称和不同的阴阳性群体。"
  },
  "ref.preview": {
    "en": "Calculated reference preview",
    "zh-CN": "参考光谱计算预览"
  },
  "ref.previewValid": {
    "en": "All controls and the assembled matrix passed validation. Apply to update the sample.",
    "zh-CN": "所有对照和组装矩阵均通过验证，点击应用以更新样本。"
  },
  "ref.previewInvalid": {
    "en": "The reference cannot be applied. Review the control diagnostics below.",
    "zh-CN": "参考光谱无法应用，请检查下方对照诊断。"
  },
  "ref.matrix": {
    "en": "Detector-by-source reference ratios",
    "zh-CN": "检测器 × 来源参考比值"
  },
  "ref.coefficient": {
    "en": "Reference ratio for {source} on {detector}",
    "zh-CN": "{source} 在 {detector} 的参考比值"
  },
  "ref.diagnostics": {
    "en": "Population quality and normalization",
    "zh-CN": "群体质量和归一化"
  },
  "ref.negativeEvents": {
    "en": "Negative events",
    "zh-CN": "阴性事件数"
  },
  "ref.positiveEvents": {
    "en": "Positive events",
    "zh-CN": "阳性事件数"
  },
  "ref.stainIndex": {
    "en": "Stain index",
    "zh-CN": "染色指数"
  },
  "ref.denominator": {
    "en": "Normalization signal",
    "zh-CN": "归一化信号"
  },
  "ref.negativeDiscarded": {
    "en": "{name}: all negative detector statistics were nonpositive; positive statistics were used without subtraction.",
    "zh-CN": "{name}：所有阴性检测器统计量均非正，直接使用阳性统计量而不减去阴性值。"
  },
  "ref.calculate": {
    "en": "Calculate reference preview",
    "zh-CN": "计算参考光谱预览"
  },
  "ref.apply": {
    "en": "Apply generated references",
    "zh-CN": "应用生成的参考光谱"
  },
  "ref.actionFailed": {
    "en": "Reference setup could not be updated. Review the error and retry.",
    "zh-CN": "无法更新参考设置，请检查错误后重试。"
  },
  "ref.workspaceStatus": {
    "en": "Reference status for sample {name}",
    "zh-CN": "样本 {name} 的参考光谱状态"
  },
  "ref.manage": {
    "en": "Reference settings",
    "zh-CN": "参考光谱设置"
  }
};
