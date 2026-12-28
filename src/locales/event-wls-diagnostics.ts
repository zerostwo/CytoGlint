export const eventWlsDiagnosticMessages = {
  "eventWlsDiagnostic.1": {
    "en": "Event-weighted WLS cannot use fixed inverse-variance weights",
    "zh-CN": "逐事件 WLS 不能同时使用固定逆方差权重"
  },
  "eventWlsDiagnostic.2": {
    "en": "Event-weight models must match the selected detector count",
    "zh-CN": "逐事件权重模型数必须匹配选定的检测器数"
  },
  "eventWlsDiagnostic.3": {
    "en": "Event-weight models require the wls_event method",
    "zh-CN": "逐事件权重模型仅适用于逐事件 WLS 方法"
  },
  "eventWlsDiagnostic.4": {
    "en": "Event weight model requires finite mfi0 >= 0, sd0 >= 1, cv_limit >= 0, alpha >= 0 and beta >= 0",
    "zh-CN": "事件权重模型参数必须为有限数值，且 mfi0 ≥ 0、sd0 ≥ 1、cv_limit ≥ 0、alpha ≥ 0、beta ≥ 0"
  },
  "eventWlsDiagnostic.5": {
    "en": "Event weighting requires a finite detector value",
    "zh-CN": "事件权重计算需要有限的检测器值"
  },
  "eventWlsDiagnostic.6": {
    "en": "Event weight denominator overflowed or produced a nonpositive multiplier",
    "zh-CN": "事件权重分母溢出或产生了非正乘数"
  },
  "eventWlsDiagnostic.7": {
    "en": "Event WLS requires 1..=1024 detector rows >= source columns and matching input channels",
    "zh-CN": "逐事件 WLS 需要 1 至 1024 个检测器行，行数不少于来源列数，且匹配输入通道"
  },
  "eventWlsDiagnostic.8": {
    "en": "Event WLS reference matrix must be rectangular and finite",
    "zh-CN": "逐事件 WLS 参考矩阵必须为矩形且数值有限"
  },
  "eventWlsDiagnostic.9": {
    "en": "Event WLS requires equal finite detector columns within the dataset size limit",
    "zh-CN": "逐事件 WLS 需要等长且数值有限的检测器列，并符合数据规模限制"
  },
  "eventWlsDiagnostic.10": {
    "en": "Event weight model count must match detector rows",
    "zh-CN": "事件权重模型数必须匹配检测器行数"
  },
  "eventWlsDiagnostic.11": {
    "en": "Event-weighted WLS clipped negative reference entries to zero before solving",
    "zh-CN": "逐事件 WLS 在求解前将负参考值截为零"
  },
  "eventWlsDiagnostic.12": {
    "en": "Square spectral systems use the unweighted least-squares fallback; event weights are not applied",
    "zh-CN": "方形光谱系统使用无权重最小二乘回退，不应用事件权重"
  },
  "eventWlsDiagnostic.13": {
    "en": "No events: rank and condition number describe the unweighted effective reference matrix",
    "zh-CN": "无事件：秩和条件数描述的是未加权的有效参考矩阵"
  },
  "eventWlsDiagnostic.14": {
    "en": "Event {event}: weighted reference matrix is zero or nonfinite",
    "zh-CN": "事件 {event}：加权参考矩阵为零或非有限值"
  },
  "eventWlsDiagnostic.15": {
    "en": "Event {event}: scaled observations overflowed",
    "zh-CN": "事件 {event}：缩放后的观测值溢出"
  },
  "eventWlsDiagnostic.16": {
    "en": "Event {event}: weighted condition diagnostic did not converge",
    "zh-CN": "事件 {event}：加权条件数诊断未收敛"
  },
  "eventWlsDiagnostic.17": {
    "en": "Event {event}: rank-deficient weighted reference matrix, rank {rank}/{sources}",
    "zh-CN": "事件 {event}：加权参考矩阵秩不足，秩为 {rank}/{sources}"
  },
  "eventWlsDiagnostic.18": {
    "en": "Event {event}: weighted reference matrix is too ill-conditioned (>1e12)",
    "zh-CN": "事件 {event}：加权参考矩阵过于病态（条件数 >1e12）"
  },
  "eventWlsDiagnostic.19": {
    "en": "Event {event}: unmixed result exceeds float32 range",
    "zh-CN": "事件 {event}：解混结果超出 float32 范围"
  },
  "eventWlsDiagnostic.20": {
    "en": "Event {event}: unweighted residual overflowed",
    "zh-CN": "事件 {event}：未加权残差溢出"
  },
  "eventWlsDiagnostic.21": {
    "en": "Event WLS residual RMS is nonfinite",
    "zh-CN": "逐事件 WLS 残差均方根为非有限值"
  },
  "eventWlsDiagnostic.22": {
    "en": "Event WLS diagnostics: rank is the minimum weighted rank; condition number is the maximum weighted 2-norm condition across events; residual RMS is unweighted",
    "zh-CN": "逐事件 WLS 诊断：秩为所有事件中的最小加权秩，条件数为最大加权二范数条件数，残差均方根未加权"
  },
  "eventWlsDiagnostic.23": {
    "en": "Event WLS condition number >1e6: results may amplify measurement noise",
    "zh-CN": "逐事件 WLS 条件数 >1e6，结果可能放大测量噪声"
  }
} as const;
