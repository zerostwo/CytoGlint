export const autofluorescenceMessages = {
  "af.title": {
    "en": "Autofluorescence references",
    "zh-CN": "自发荧光参考"
  },
  "af.activeSample": {
    "en": "Active unstained sample",
    "zh-CN": "当前未染样本"
  },
  "af.activeHelp": {
    "en": "Only enabled AF references from the active unstained sample are used. A valid active AF reference replaces fixed background subtraction for that sample.",
    "zh-CN": "仅使用当前未染样本已启用的 AF 参考；有效的当前 AF 参考会替代该样本的固定背景扣除。"
  },
  "af.add": {
    "en": "Add AF reference",
    "zh-CN": "添加 AF 参考"
  },
  "af.row": {
    "en": "AF source #{number}",
    "zh-CN": "AF 来源 #{number}"
  },
  "af.enabled": {
    "en": "Enable AF reference {number}",
    "zh-CN": "启用 AF 参考 {number}"
  },
  "af.remove": {
    "en": "Remove AF reference {number}",
    "zh-CN": "移除 AF 参考 {number}"
  },
  "af.name": {
    "en": "AF reference {number}: output name",
    "zh-CN": "AF 参考 {number}：输出名称"
  },
  "af.sample": {
    "en": "AF reference {number}: unstained sample",
    "zh-CN": "AF 参考 {number}：未染样本"
  },
  "af.positive": {
    "en": "AF reference {number}: positive population",
    "zh-CN": "AF 参考 {number}：阳性群体"
  },
  "af.negativeSample": {
    "en": "AF reference {number}: optional negative sample",
    "zh-CN": "AF 参考 {number}：可选阴性样本"
  },
  "af.negative": {
    "en": "AF reference {number}: negative population",
    "zh-CN": "AF 参考 {number}：阴性群体"
  },
  "af.optionalNegative": {
    "en": "Optional negative sample",
    "zh-CN": "可选阴性样本"
  },
  "af.noNegative": {
    "en": "No negative subtraction",
    "zh-CN": "不扣除阴性群体"
  },
  "af.help": {
    "en": "Uses raw population mean or median and normalizes to the highest detector value. No stain-index test is applied. Negative controls are optional.",
    "zh-CN": "使用原始群体均值或中位数，并按最大检测器值归一化；不做染色指数检查，阴性对照可不选。"
  },
  "af.preview": {
    "en": "Autofluorescence preview",
    "zh-CN": "自发荧光预览"
  },
  "af.status": {
    "en": "AF status",
    "zh-CN": "AF 状态"
  },
  "af.active": {
    "en": "Included in unmixing",
    "zh-CN": "参与解混"
  },
  "af.disabled": {
    "en": "AF reference disabled",
    "zh-CN": "AF 参考已关闭"
  },
  "af.inactive_unstained": {
    "en": "Different active unstained sample",
    "zh-CN": "不属于当前未染样本"
  },
  "af.valid": {
    "en": "Valid AF reference",
    "zh-CN": "有效 AF 参考"
  },
  "af.empty_positive_population": {
    "en": "The AF positive population contains no events.",
    "zh-CN": "AF 阳性群体不包含事件。"
  },
  "af.positive_below_threshold": {
    "en": "At least one AF positive detector center must reach 1.",
    "zh-CN": "至少一个 AF 阳性检测器中心值须达到 1。"
  },
  "af.difference_below_threshold": {
    "en": "At least one AF detector difference must reach 1.",
    "zh-CN": "至少一个 AF 检测器差值须达到 1。"
  },
  "bg.reason.autofluorescence": {
    "en": "Fixed background subtraction is suppressed by an active AF reference from this unstained sample.",
    "zh-CN": "此未染样本的当前 AF 参考已替代固定背景扣除。"
  },
  "bg.reason.inactive_unstained": {
    "en": "This background belongs to a different unstained sample and is not applied.",
    "zh-CN": "此背景来自其他未染样本，未被应用。"
  },
  "afDiagnostic.detectors": {
    "en": "Autofluorescence requires between 1 and 1024 matching detector columns",
    "zh-CN": "自发荧光需要 1 至 1024 个匹配的检测器列"
  },
  "afDiagnostic.population": {
    "en": "Autofluorescence populations require equal finite detector columns within the dataset size limit",
    "zh-CN": "自发荧光群体的检测器列须等长且数值有限，并符合数据集大小限制"
  },
  "afDiagnostic.overflow": {
    "en": "Autofluorescence population statistic overflowed",
    "zh-CN": "自发荧光群体统计量溢出"
  },
  "afDiagnostic.positiveMissing":{"en":"Autofluorescence positive population does not exist in its sample","zh-CN":"自发荧光阳性群体不存在于所选样本中"},
  "afDiagnostic.negativeMissing":{"en":"Autofluorescence negative population does not exist in its sample","zh-CN":"自发荧光阴性群体不存在于所选样本中"},
  "afDiagnostic.samePopulation":{"en":"Autofluorescence positive and negative populations must be different","zh-CN":"自发荧光阳性与阴性群体必须不同"},
  "afDiagnostic.invalidControls":{"en":"Autofluorescence controls failed signal or population checks","zh-CN":"自发荧光对照未通过信号或群体检查"} ,
  "afDiagnostic.activeMissing":{"en":"Active unstained sample does not exist","zh-CN":"当前未染样本不存在"}
};
