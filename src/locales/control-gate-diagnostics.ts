/** Independent UI translations; raw diagnostics and scientific identifiers stay unchanged. */
export const controlGateDiagnosticMessages = {
  "controlGateDiagnostic.1": {
    "en": "Control-gate generation requires known raw parameters",
    "zh-CN": "生成对照门需要已知的原始参数"
  },
  "controlGateDiagnostic.2": {
    "en": "Generated control-gate group does not exist",
    "zh-CN": "自动生成的对照门组不存在"
  },
  "controlGateDiagnostic.3": {
    "en": "Control-gate generation requires uncompensated source and scatter axes",
    "zh-CN": "生成对照门需要未补偿的来源轴和散点轴"
  },
  "controlGateDiagnostic.4": {
    "en": "Inspection parameters must be unique",
    "zh-CN": "检查图的参数不能重复"
  },
  "controlGateDiagnostic.5": {
    "en": "Regeneration must keep the generated group's source and inspection parameters",
    "zh-CN": "重新生成时必须保留此门组的来源参数和检查图参数"
  },
  "controlGateDiagnostic.6": {
    "en": "Ten or fewer sample events: existing or initial geometry retained",
    "zh-CN": "样本事件数不超过 10，已保留现有或初始门形状"
  },
  "controlGateDiagnostic.7": {
    "en": "FSC or SSC parameter is unavailable; histogram population falls back to All",
    "zh-CN": "缺少 FSC 或 SSC 参数，直方图改用全部事件群体"
  },
  "controlGateDiagnostic.8": {
    "en": "Invalid generated control-gate provenance",
    "zh-CN": "自动生成对照门的来源记录无效"
  },
  "controlGateDiagnostic.9": {
    "en": "Invalid generated control-gate membership",
    "zh-CN": "自动生成对照门的成员关系无效"
  },
  "controlGateDiagnostic.10": {
    "en": "Invalid generated control-gate manual flags",
    "zh-CN": "自动生成对照门的手动调整标记无效"
  },
  "controlGateDiagnostic.11": {
    "en": "Control histogram autoscale requires finite nonempty values and a positive channel range",
    "zh-CN": "对照直方图自动缩放需要非空有限数值和正的通道范围"
  },
  "controlGateDiagnostic.12": {
    "en": "Control histogram autoscale has a degenerate range",
    "zh-CN": "对照直方图的自动缩放范围退化"
  },
  "controlGateDiagnostic.13": {
    "en": "automatic Logicle range must be finite, greater than one and within float32",
    "zh-CN": "自动 Logicle 范围必须为有限数值、大于 1 且在 float32 范围内"
  },
  "controlGateDiagnostic.14": {
    "en": "automatic Logicle input contains nonfinite events",
    "zh-CN": "自动 Logicle 输入包含非有限事件值"
  },
  "controlGateDiagnostic.15": {
    "en": "ordinary stain proposals require explicit Log10 or Logicle parameters",
    "zh-CN": "染色对照门建议需要明确的 Log10 或 Logicle 参数"
  },
  "controlGateDiagnostic.16": {
    "en": "stain proposal axis bounds must be finite and increasing",
    "zh-CN": "染色对照门建议的轴边界必须为有限数值且递增"
  },
  "controlGateDiagnostic.17": {
    "en": "stain proposal input contains nonfinite events",
    "zh-CN": "染色对照门建议的输入包含非有限事件值"
  },
  "controlGateDiagnostic.18": {
    "en": "transformed stain event exceeds float32 range",
    "zh-CN": "变换后的染色事件值超出 float32 范围"
  },
  "controlGateDiagnostic.19": {
    "en": "stain gate endpoint exceeds float32 range",
    "zh-CN": "染色门端点超出 float32 范围"
  },
  "controlGateDiagnostic.20": {
    "en": "log10 excluded {count} nonpositive events",
    "zh-CN": "Log10 变换排除了 {count} 个非正值事件"
  },
  "controlGateDiagnostic.21": {
    "en": "{count} events are outside the histogram bounds",
    "zh-CN": "有 {count} 个事件位于直方图边界之外"
  },
  "controlGateDiagnostic.22": {
    "en": "single peak interpreted as positive because a shared negative is assigned",
    "zh-CN": "已指定共享阴性对照，因此将单峰解释为阳性"
  },
  "controlGateDiagnostic.23": {
    "en": "single peak interpreted as negative; the proposed positive range may be empty",
    "zh-CN": "将单峰解释为阴性，建议的阳性区间可能为空"
  },
  "controlGateDiagnostic.24": {
    "en": "a raw gate endpoint cannot be shown on the histogram transform",
    "zh-CN": "某个原始门端点无法在当前直方图变换中显示"
  },
  "controlGateDiagnostic.25": {
    "en": "a proposed range contains no parent-population events",
    "zh-CN": "某个建议区间内没有父群体事件"
  },
  "controlGateDiagnostic.26": {
    "en": "Scatter auto gate requires equal columns and more than 10 events",
    "zh-CN": "散点自动门需要等长数据列和超过 10 个事件"
  },
  "controlGateDiagnostic.27": {
    "en": "Scatter auto gate requires finite channel ranges greater than one",
    "zh-CN": "散点自动门的通道范围必须为有限数值且大于 1"
  },
  "controlGateDiagnostic.28": {
    "en": "Scatter auto gate requires more than 10 finite event pairs",
    "zh-CN": "散点自动门需要超过 10 对有限事件值"
  },
  "controlGateDiagnostic.29": {
    "en": "Independent adaptive-density contour proposal; vendor numerical equivalence is unverified; Main does not establish singlet purity",
    "zh-CN": "独立实现的自适应密度轮廓建议尚未验证与原软件的数值等价性；Main 门不能证明单细胞纯度"
  },
  "controlGateDiagnostic.30": {
    "en": "Excluded {count} nonfinite event pairs from scatter auto gating",
    "zh-CN": "散点自动门排除了 {count} 对非有限事件值"
  },
  "controlGateDiagnostic.31": {
    "en": "Scatter pass {pass} selected an open boundary contour, closed with a straight segment",
    "zh-CN": "散点第 {pass} 轮选择了开放边界轮廓，并用直线段闭合"
  },
  "controlGateDiagnostic.32": {
    "en": "Polygon simplification used the eight-point uniform fallback",
    "zh-CN": "多边形简化使用了均匀取 8 点的后备方法"
  },
  "controlGateDiagnostic.33": {
    "en": "Scatter contour contains no input events after simplification",
    "zh-CN": "简化后的散点轮廓不包含输入事件"
  },
  "controlGateDiagnostic.34": {
    "en": "Scatter auto gate cannot fit a constant or degenerate axis",
    "zh-CN": "散点自动门无法拟合恒定或退化的轴"
  },
  "controlGateDiagnostic.35": {
    "en": "Scatter auto gate autoscale is empty after channel-range confinement",
    "zh-CN": "散点自动门在限制到通道范围后没有可用的缩放区间"
  },
  "controlGateDiagnostic.36": {
    "en": "Scatter auto gate refinement produced a degenerate range",
    "zh-CN": "散点自动门细化后产生了退化范围"
  },
  "controlGateDiagnostic.37": {
    "en": "Scatter auto gate has too few events within its density grid",
    "zh-CN": "散点自动门的密度网格内事件过少"
  },
  "controlGateDiagnostic.38": {
    "en": "Scatter density has no positive mass levels",
    "zh-CN": "散点密度没有正的质量层级"
  },
  "controlGateDiagnostic.39": {
    "en": "Scatter pilot density has collapsed adaptive mass levels",
    "zh-CN": "散点初始密度的自适应质量层级退化"
  },
  "controlGateDiagnostic.40": {
    "en": "Scatter density mass is empty or nonfinite",
    "zh-CN": "散点密度质量为空或非有限值"
  },
  "controlGateDiagnostic.41": {
    "en": "Scatter density has no valid mass threshold",
    "zh-CN": "散点密度没有有效的质量阈值"
  },
  "controlGateDiagnostic.42": {
    "en": "Scatter density has no usable contour",
    "zh-CN": "散点密度没有可用轮廓"
  },
  "controlGateDiagnostic.43": {
    "en": "Scatter contour is degenerate",
    "zh-CN": "散点轮廓退化"
  },
  "controlGateDiagnostic.44": {
    "en": "Scatter contour collapsed during simplification",
    "zh-CN": "散点轮廓在简化过程中退化"
  },
  "degenerate_transformed_bounds": {
    "en": "Transformed histogram bounds are degenerate.",
    "zh-CN": "变换后的直方图边界退化。"
  },
  "empty_parent_population": {
    "en": "The parent population contains no events.",
    "zh-CN": "父群体中没有事件。"
  },
  "no_accepted_peaks": {
    "en": "No peak met the detection criteria.",
    "zh-CN": "没有峰满足检测条件。"
  },
  "too_many_peaks": {
    "en": "More than two peaks remain; review the retained gate ranges.",
    "zh-CN": "仍存在超过两个峰，请检查保留的门区间。"
  },
  "degenerate_proposed_ranges": {
    "en": "The proposed gate ranges are degenerate.",
    "zh-CN": "建议的门区间退化。"
  }
} as const;
