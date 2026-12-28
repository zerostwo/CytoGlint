export const smartDiagnosticMessages:Record<string,{en:string;"zh-CN":string}> = {
  "smart.diagnostic0": {
    "en": "QC event count does not match the sample",
    "zh-CN": "QC 事件数与样本不符"
  },
  "smart.diagnostic1": {
    "en": "Invalid QC reason ranges",
    "zh-CN": "QC 原因区间无效"
  },
  "smart.diagnostic2": {
    "en": "Invalid SmartQC channels, time, window or threshold",
    "zh-CN": "SmartQC 通道、时间、窗口或阈值无效"
  },
  "smart.diagnostic3": {
    "en": "SmartQC requires at least eight complete windows",
    "zh-CN": "SmartQC 至少需要八个完整窗口"
  },
  "smart.diagnostic4": {
    "en": "Confirm a trusted target-negative anchor and valid adjustment bounds",
    "zh-CN": "请确认可信目标阴性群体及有效调整范围"
  },
  "smart.diagnostic5": {
    "en": "SmartComp requires an independent ordinary compensation sample",
    "zh-CN": "SmartComp 需要独立的普通补偿样本"
  },
  "smart.diagnostic6": {
    "en": "Apply an initial ordinary compensation matrix before SmartComp",
    "zh-CN": "使用 SmartComp 前请先应用初始普通补偿矩阵"
  },
  "smart.diagnostic7": {
    "en": "SmartComp requires ordinary compensation",
    "zh-CN": "SmartComp 需要普通补偿模型"
  },
  "smart.diagnostic8": {
    "en": "Source must be in the compensation matrix",
    "zh-CN": "来源通道必须属于补偿矩阵"
  },
  "smart.diagnostic9": {
    "en": "Target must be in the compensation matrix",
    "zh-CN": "目标通道必须属于补偿矩阵"
  },
  "smart.diagnostic10": {
    "en": "SmartComp requires a nonnegative baseline matrix",
    "zh-CN": "SmartComp 需要非负且对角线为 1 的基线矩阵"
  },
  "smart.diagnostic11": {
    "en": "Select a trusted target-negative population",
    "zh-CN": "请选择可信的目标阴性群体"
  },
  "smart.diagnostic12": {
    "en": "Baseline nuisance matrix is singular",
    "zh-CN": "基线其他通道子矩阵不可逆"
  },
  "smart.diagnostic13": {
    "en": "SmartComp requires at least 200 finite anchor events",
    "zh-CN": "SmartComp 至少需要 200 个有限锚定事件"
  },
  "smart.diagnostic14": {
    "en": "Anchor source has insufficient dynamic range",
    "zh-CN": "锚定群体来源信号的动态范围不足"
  },
  "smart.diagnostic15": {
    "en": "Suggested matrix is singular",
    "zh-CN": "建议矩阵不可逆"
  },
  "smart.diagnostic16": {
    "en": "SmartQC preview changed; calculate again",
    "zh-CN": "SmartQC 预览已变化，请重新计算"
  },
  "smart.diagnostic17": {
    "en": "SmartComp preview changed; calculate again",
    "zh-CN": "SmartComp 预览已变化，请重新计算"
  },
  "smart.diagnostic18": {
    "en": "SmartComp estimate is unstable or does not improve held-out residuals",
    "zh-CN": "SmartComp 估计不稳定，或未改善留出数据残差"
  },
  "smart.diagnostic19": {
    "en": "Gate limit reached",
    "zh-CN": "已达到门数量限制"
  },
  "smart.diagnostic20": {
    "en": "Smart analysis requires project version 8",
    "zh-CN": "智能分析需要版本 8 项目格式"
  },
  "smart.diagnostic21": {
    "en": "Unknown smart analysis command",
    "zh-CN": "未知智能分析命令"
  },
  "smart.smallSample": {
    "en": "At least 400 events are required (8 windows of 50).",
    "zh-CN": "至少需要 400 个事件（8 个窗口，每窗 50 个事件）。"
  },
  "smart.pickChannels": {
    "en": "Select at least one signal channel.",
    "zh-CN": "请至少选择一个信号通道。"
  },
  "smart.windowSize": {
    "en": "Use 50–100,000 events per window.",
    "zh-CN": "每个窗口需有 50 至 100,000 个事件。"
  },
  "smart.threshold": {
    "en": "Set the threshold between 3 and 20.",
    "zh-CN": "阈值需在 3 至 20 之间。"
  },
  "smart.needPair": {
    "en": "Choose two different detectors from the matrix.",
    "zh-CN": "请在矩阵中选择两个不同的检测器。"
  },
  "smart.createGate": {
    "en": "First gate a known target-negative population with at least 200 finite events.",
    "zh-CN": "请先圈出已确认对目标通道呈阴性的群体，至少包含 200 个有限值事件。"
  },
  "smart.maxChange": {
    "en": "Set the change limit between 0.0001 and 0.5.",
    "zh-CN": "调整上限需在 0.0001 至 0.5 之间。"
  },
  "smart.ridge": {
    "en": "Set the penalty between 0 and 1.",
    "zh-CN": "惩罚系数需在 0 至 1 之间。"
  },
  "smart.confirmNegative": {
    "en": "Confirm target negativity to preview.",
    "zh-CN": "确认目标阴性后自动预览。"
  },
  "smart.qcFlags": {
    "en": "Acquisition flags are review suggestions, not viability or biological classifications. Majority-stable acquisition is assumed.",
    "zh-CN": "假设采集过程大部分时间稳定。标记仅供复核，不能判断细胞活性或生物学类别。"
  },
  "smart.qcRate": {
    "en": "No time channel selected: event-rate checks were skipped.",
    "zh-CN": "未选择时间通道，已跳过事件速率检查。"
  },
  "smart.qcMany": {
    "en": "More than 25% of events are flagged. Review window plots and thresholds before using this selection.",
    "zh-CN": "标记事件超过 25%，使用前请复核采集窗口和阈值。"
  },
  "smart.compModel": {
    "en": "Research assistance: valid only if the selected population is target-negative and other matrix coefficients are correct.",
    "zh-CN": "仅在所选群体对目标通道呈阴性且其他补偿系数正确时适用。"
  },
  "smart.compLimits": {
    "en": "Bootstrap stability does not establish biological negativity. Correlated biology and spreading error cannot be resolved by this estimate.",
    "zh-CN": "自助抽样的稳定性无法证明生物学阴性。此估计无法校正生物学相关性与扩散误差。"
  },
  "smart.compAnchor": {
    "en": "Anchor membership is frozen for this estimate; changing gates or compensation requires a new preview.",
    "zh-CN": "本次估计固定阴性群体的事件归属，更改门或补偿后需要重新预览。"
  }
};
