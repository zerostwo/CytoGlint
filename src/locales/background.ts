export const backgroundMessages = {
  "bg.automaticMain": {
    "en": "Automatic Main (control scatter)",
    "zh-CN": "自动 Main（对照散点图）"
  },
  "bg.automaticMainHelp": {
    "en": "Automatic Main follows the current Main population on the control scatter plot. Without Main, dye references remain usable without background correction. Automatic samples update after gate changes; manual samples retain their applied model until refreshed. Choose a specific gate to keep an explicit population instead.",
    "zh-CN": "自动 Main 跟随对照散点图当前的 Main 群体。没有 Main 时，染料参考仍可使用，但不应用背景校正。门变化后自动样本更新；手动样本保留已应用模型，直至刷新。也可以选择具体门，固定使用该群体。"
  },
  "bg.reason.missing_control_main": {
    "en": "No control-scatter Main population is available. This result uses dye references without background correction.",
    "zh-CN": "没有可用的对照散点图 Main 群体。本次结果使用染料参考，不应用背景校正。"
  },
  "bg.controls": {
    "en": "Unstained background correction",
    "zh-CN": "未染背景校正"
  },
  "bg.enabled": {
    "en": "Subtract unstained background",
    "zh-CN": "扣除未染背景"
  },
  "bg.sample": {
    "en": "Background control sample",
    "zh-CN": "背景对照样本"
  },
  "bg.population": {
    "en": "Background population",
    "zh-CN": "背景群体"
  },
  "bg.fitHelp": {
    "en": "Uses the selected raw population and reference statistic. Negative detector centers are set to zero; no spectral normalization is applied to the background.",
    "zh-CN": "使用所选原始群体和参考统计量。负检测器中心值截零，背景不做光谱归一化。"
  },
  "bg.notSelected": {
    "en": "No background correction is applied until an unstained sample and population are selected. Disabling subtraction retains the selection.",
    "zh-CN": "选择未染样本和群体后才会应用背景校正；关闭扣除仍保留该选择。"
  },
  "bg.preview": {
    "en": "Background correction preview",
    "zh-CN": "背景校正预览"
  },
  "bg.events": {
    "en": "Background population: {count} events",
    "zh-CN": "背景群体：{count} 个事件"
  },
  "bg.measured": {
    "en": "Raw center",
    "zh-CN": "原始中心值"
  },
  "bg.subtract": {
    "en": "Detector subtraction",
    "zh-CN": "检测器扣除值"
  },
  "bg.restore": {
    "en": "Output offset restored",
    "zh-CN": "输出加回偏移"
  },
  "bg.valueFor": {
    "en": "Background subtraction for detector {name}",
    "zh-CN": "检测器 {name} 的背景扣除值"
  },
  "bg.restoreFor": {
    "en": "Background offset restored for source {name}",
    "zh-CN": "来源 {name} 的背景加回偏移"
  },
  "bg.order": {
    "en": "Event weights use the original signal. Background subtraction and output restoration occur before float32 output and residual compensation.",
    "zh-CN": "事件权重使用原始信号；先扣除背景并加回输出偏移，再转为 float32 并执行残余补偿。"
  },
  "bg.saved": {
    "en": "Saved spectral background",
    "zh-CN": "已保存的光谱背景"
  },
  "bg.useSaved": {
    "en": "Use saved background correction",
    "zh-CN": "使用已保存的背景校正"
  },
  "bg.changedIdentity": {
    "en": "Background channel identities changed. Regenerate the background from controls or turn off saved background correction before applying.",
    "zh-CN": "背景通道标识已改变，请从对照重新生成背景，或关闭已保存的背景校正后再应用。"
  },
  "bg.eventPolicy": {
    "en": "Event-weighted unmixing subtracts detector background without restoring output offsets.",
    "zh-CN": "逐事件加权解混扣除检测器背景，不加回输出偏移。"
  },
  "bg.lsPolicy": {
    "en": "LS restores background at each source normalization detector after unmixing. Fixed-weight WLS uses the same restoration convention.",
    "zh-CN": "LS 解混后加回各来源归一化检测器的背景；固定权重 WLS 使用相同加回约定。"
  },
  "bg.explicitHelp": {
    "en": "This model uses explicitly supplied output offsets. They are preserved when changing solvers.",
    "zh-CN": "此模型使用显式指定的输出偏移，切换求解器时保留这些值。"
  },
  "bg.reason.disabled": {
    "en": "Background correction is disabled.",
    "zh-CN": "背景校正已关闭。"
  },
  "bg.reason.not_selected": {
    "en": "No background population is selected.",
    "zh-CN": "未选择背景群体。"
  },
  "bg.reason.empty_population": {
    "en": "The background population contains no events.",
    "zh-CN": "背景群体不包含事件。"
  },
  "bg.reason.all_below_threshold": {
    "en": "At least one background detector center must reach 1.",
    "zh-CN": "至少一个背景检测器中心值须达到 1。"
  }
};
