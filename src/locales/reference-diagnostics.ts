export const referenceDiagnosticMessages = {
  "referenceDiagnostic.32": {"en":"Reference negative mode and gate selection disagree","zh-CN":"参考阴性群体的选择方式与门不一致"},
  "referenceDiagnostic.33": {"en":"Automatic reference negative population is unavailable","zh-CN":"自动选择的参考阴性群体不可用"},
  "referenceDiagnostic.34": {"en":"Reference negative selection modes require project version 30","zh-CN":"参考阴性群体选择方式需要项目版本 30"},
  "referenceDiagnostic.0": {
    "en": "Reference spectrum requires matching detector counts between 1 and 1024",
    "zh-CN": "参考光谱要求阴阳性检测器数一致，且为 1 至 1024"
  },
  "referenceDiagnostic.1": {
    "en": "Reference spectrum normalization detector is out of range",
    "zh-CN": "参考光谱归一化检测器超出范围"
  },
  "referenceDiagnostic.2": {
    "en": "Reference spectrum detector and quality populations must contain paired events",
    "zh-CN": "参考光谱检测器群体和质量检查群体的事件必须一一对应"
  },
  "referenceDiagnostic.3": {
    "en": "Reference spectrum populations contain nonfinite values",
    "zh-CN": "参考光谱群体包含非有限数值"
  },
  "referenceDiagnostic.4": {
    "en": "Reference spectrum population statistic overflowed",
    "zh-CN": "参考光谱群体统计量溢出"
  },
  "referenceDiagnostic.5": {
    "en": "The entirely nonpositive negative spectrum was discarded; positive centers were used directly",
    "zh-CN": "所有阴性光谱统计量均非正，已舍弃阴性向量并直接使用阳性中心值"
  },
  "referenceDiagnostic.6": {
    "en": "Negative reference differences were clipped to zero before normalization",
    "zh-CN": "负参考信号差已在归一化前截为零"
  },
  "referenceDiagnostic.7": {
    "en": "Reference generation requires a spectral unmixing solver",
    "zh-CN": "生成参考光谱需要光谱解混求解器"
  },
  "referenceDiagnostic.8": {
    "en": "Reference detector identities do not match the applied solver",
    "zh-CN": "参考检测器标识与已应用的求解器不匹配"
  },
  "referenceDiagnostic.9": {
    "en": "Reference control or target sample does not exist",
    "zh-CN": "参考对照或目标样本不存在"
  },
  "referenceDiagnostic.10": {
    "en": "Reference setup requires 1..=1024 detectors and no more sources than detectors",
    "zh-CN": "参考设置需要 1 至 1024 个检测器，且来源数不得超过检测器数"
  },
  "referenceDiagnostic.11": {
    "en": "Reference detector names must be unique",
    "zh-CN": "参考检测器名称必须唯一"
  },
  "referenceDiagnostic.12": {
    "en": "Reference source names and ranges must be valid, unique and distinct from raw detectors",
    "zh-CN": "参考来源名称和范围必须有效，名称必须唯一且不得与原始检测器重名"
  },
  "referenceDiagnostic.13": {
    "en": "Reference control population does not exist in its sample",
    "zh-CN": "参考对照群体不在指定样本中"
  },
  "referenceDiagnostic.14": {
    "en": "Reference positive and negative populations must be different",
    "zh-CN": "参考光谱的阳性和阴性群体必须不同"
  },
  "referenceDiagnostic.15": {
    "en": "Reference normalization detector name must not be empty",
    "zh-CN": "参考归一化检测器名称不得为空"
  },
  "referenceDiagnostic.16": {
    "en": "Applied spectral model no longer matches the reference setup identities",
    "zh-CN": "已应用的光谱模型不再匹配参考设置的标识"
  },
  "referenceDiagnostic.17": {
    "en": "Cannot map legacy residual outputs into named reference sources",
    "zh-CN": "无法将旧版残余输出映射到命名的参考来源"
  },
  "referenceDiagnostic.18": {
    "en": "Changing reference sources requires clearing incompatible residual compensation first",
    "zh-CN": "更改参考来源前需要先清除不兼容的残余补偿"
  },
  "referenceDiagnostic.19": {
    "en": "Reference positive population must be a plot-owned geometric gate",
    "zh-CN": "参考阳性群体必须是属于某个图的几何门"
  },
  "referenceDiagnostic.20": {
    "en": "Reference quality axis must be an original raw detector",
    "zh-CN": "参考质量检查轴必须使用原始检测器"
  },
  "referenceDiagnostic.21": {
    "en": "Reference quality channel must match the positive gate's raw X axis",
    "zh-CN": "参考质量检查通道必须匹配阳性门的原始 X 轴"
  },
  "referenceDiagnostic.22": {
    "en": "Reference normalization detector {detector} is absent; using the data peak",
    "zh-CN": "缺少参考归一化检测器 {detector}，将使用数据峰值"
  },
  "referenceDiagnostic.23": {
    "en": "Reference controls failed quality or normalization checks",
    "zh-CN": "参考对照未通过质量或归一化检查"
  },
  "referenceDiagnostic.24": {
    "en": "Reference setup is held while the sample links to a compensation control",
    "zh-CN": "样本链接到补偿对照期间，参考设置暂缓更新"
  },
  "referenceDiagnostic.25": {
    "en": "Reference controls are invalid",
    "zh-CN": "参考对照无效"
  },
  "referenceDiagnostic.26": {
    "en": "Reference setup became invalid under the proposed processing model",
    "zh-CN": "参考设置在拟应用的处理模型下变为无效"
  },
  "referenceDiagnostic.27": {
    "en": "This sample has no persistent reference setup",
    "zh-CN": "此样本没有已保存的参考设置"
  },
  "referenceDiagnostic.28": {
    "en": "Missing reference automatic-update state",
    "zh-CN": "缺少参考自动更新状态"
  },
  "referenceDiagnostic.29": {
    "en": "Unknown reference setup command",
    "zh-CN": "未知的参考设置命令"
  },
  "referenceDiagnostic.30": {
    "en": "Cannot return to automatic while reference controls are invalid",
    "zh-CN": "参考对照无效时无法恢复自动更新"
  },
  "referenceDiagnostic.31": {
    "en": "Reference setup target does not match its owning sample",
    "zh-CN": "参考设置的目标与所属样本不匹配"
  },
  "insufficient_positive_events": {
    "en": "At least one positive event is required.",
    "zh-CN": "至少需要 1 个阳性事件。"
  },
  "insufficient_negative_events": {
    "en": "At least two negative events are required.",
    "zh-CN": "至少需要 2 个阴性事件。"
  },
  "invalid_negative_sd": {
    "en": "Negative population SD must be greater than zero.",
    "zh-CN": "阴性群体标准差必须大于零。"
  },
  "insufficient_stain_index": {
    "en": "Stain index must be at least 2.",
    "zh-CN": "染色指数必须至少为 2。"
  },
  "positive_below_threshold": {
    "en": "At least one positive detector statistic must reach 1.",
    "zh-CN": "至少一个阳性检测器统计量须达到 1。"
  },
  "difference_below_threshold": {
    "en": "At least one clipped reference difference must reach 1.",
    "zh-CN": "至少一个截零后的参考信号差须达到 1。"
  },
  "normalization_below_threshold": {
    "en": "The selected normalization signal must reach 1.",
    "zh-CN": "选定的归一化信号须达到 1。"
  }
};
