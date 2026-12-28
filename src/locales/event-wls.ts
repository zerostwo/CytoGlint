export const eventWlsMessages = {
  "signal.methodEventWls": {
    "en": "WLS · Event-based detector weights",
    "zh-CN": "WLS · 逐事件检测器权重"
  },
  "signal.eventWeights": {
    "en": "Event-based weighting",
    "zh-CN": "逐事件权重"
  },
  "signal.eventWeightHelp": {
    "en": "Weights are recalculated from each event. Negative signals retain their sign. When detector and dye counts are equal, least squares is used.",
    "zh-CN": "根据每个事件重新计算权重，保留负信号的符号。检测器数与染料数相等时使用最小二乘。"
  },
  "signal.noiseMode": {
    "en": "Detector noise model",
    "zh-CN": "检测器噪声模型"
  },
  "signal.noiseDefault": {
    "en": "Default model",
    "zh-CN": "默认模型"
  },
  "signal.noiseShared": {
    "en": "One model for all detectors",
    "zh-CN": "所有检测器共用一个模型"
  },
  "signal.noiseDetector": {
    "en": "Models by detector",
    "zh-CN": "逐检测器设置模型"
  },
  "signal.customNoiseFor": {
    "en": "Custom model for {channel}",
    "zh-CN": "为 {channel} 设置自定义模型"
  },
  "signal.noiseChannel": {
    "en": "Detector",
    "zh-CN": "检测器"
  },
  "signal.allDetectors": {
    "en": "All detectors",
    "zh-CN": "全部检测器"
  },
  "signal.noiseFieldFor": {
    "en": "{channel}: noise model {field}",
    "zh-CN": "{channel} 的噪声模型参数 {field}"
  },
  "signal.noise.mfi0": {
    "en": "MFI₀",
    "zh-CN": "MFI₀"
  },
  "signal.noise.sd0": {
    "en": "SD₀",
    "zh-CN": "SD₀"
  },
  "signal.noise.cv_limit": {
    "en": "CV limit (%)",
    "zh-CN": "CV 上限 (%)"
  },
  "signal.noise.alpha": {
    "en": "α",
    "zh-CN": "α"
  },
  "signal.noise.beta": {
    "en": "β",
    "zh-CN": "β"
  },
  "signal.noiseModelError": {
    "en": "Noise-model values must be finite: SD₀ ≥ 1, and MFI₀, CV limit, α and β ≥ 0.",
    "zh-CN": "噪声模型参数必须为有限数值：SD₀ ≥ 1，MFI₀、CV 上限、α、β ≥ 0。"
  },
  "signal.eventReferenceError": {
    "en": "Reference ratios must form a finite detector-row × dye-column matrix.",
    "zh-CN": "参考比例必须为检测器行 × 染料列的有限数矩阵。"
  },
  "signal.eventReferenceHelp": {
    "en": "Event-based WLS treats nonpositive reference ratios as zero. The stored reference values and measured events are preserved.",
    "zh-CN": "逐事件 WLS 将非正参考比例按零处理，保留存储的参考值和测量事件。"
  }
} as const;
