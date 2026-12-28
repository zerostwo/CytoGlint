export const diagnosticMessages: Record<string, {en:string; "zh-CN":string}> = {
  "diagnostic.message1": {
    "en": "WLS requires strictly positive inverse-variance weights.",
    "zh-CN": "WLS须提供严格正的逆方差权重"
  },
  "diagnostic.message2": {
    "en": "Ordinary compensation does not accept spectral outputs or a residual matrix.",
    "zh-CN": "传统补偿不接受光谱输出或残余矩阵"
  },
  "diagnostic.message3": {
    "en": "Spectral residual compensation requires different source channels and a percentage from -99 to 99.",
    "zh-CN": "光谱残余补偿须使用不同源通道，百分比为-99至99"
  },
  "diagnostic.message4": {
    "en": "Spectral output names must differ from original channel names.",
    "zh-CN": "光谱输出名称不能与原始通道重复"
  },
  "diagnostic.message5": {
    "en": "Spectral output dimensions overflowed.",
    "zh-CN": "光谱输出尺寸溢出"
  },
  "diagnostic.message6": {
    "en": "Spectral output exceeds the supported in-memory size limit.",
    "zh-CN": "光谱输出数据量超过内存安全上限"
  },
  "diagnostic.message7": {
    "en": "Invalid spectral output channel count, names, or ranges.",
    "zh-CN": "光谱输出通道数量、名称或范围无效"
  },
  "diagnostic.message8": {
    "en": "The original channel count exceeds the supported limit.",
    "zh-CN": "原始通道数量超限"
  },
  "diagnostic.message9": {
    "en": "The reference matrix must have detector rows and source columns, with at least as many detectors as sources.",
    "zh-CN": "参考矩阵须为探测器行×源列，探测器数量不可少于源数量"
  },
  "diagnostic.message10": {
    "en": "Only spectral unmixing models have a residual compensation stage.",
    "zh-CN": "只有光谱解混模型具有残余补偿阶段"
  },
  "diagnostic.message11": {
    "en": "Quick compensation cannot be used on scatter or time channels.",
    "zh-CN": "快速补偿不能用于散射或时间通道"
  },
  "diagnostic.message12": {
    "en": "This quick compensation operation cannot convert an LS/WLS model to ordinary compensation.",
    "zh-CN": "快速补偿仅支持传统补偿；LS/WLS不可转换"
  },
  "diagnostic.message13": {
    "en": "Quick compensation must be between 0 and 800 percent.",
    "zh-CN": "快速补偿百分比须在0至800之间"
  },
  "diagnostic.message14": {
    "en": "Select two different valid channels for quick compensation.",
    "zh-CN": "快速补偿须选择两个不同的有效通道"
  },
  "diagnostic.message15": {
    "en": "Unknown compensation method.",
    "zh-CN": "未知补偿方法"
  },
  "diagnostic.message16": {
    "en": "Weights must be finite positive numbers matching the channel count.",
    "zh-CN": "权重必须为匹配通道数的有限正数"
  },
  "diagnostic.message17": {
    "en": "Residual spillover matrix diagonal entries must be 1.",
    "zh-CN": "残余溢出矩阵对角线必须为1"
  },
  "diagnostic.message18": {
    "en": "The residual matrix must be square and match the number of unmixed sources.",
    "zh-CN": "残余矩阵须为解混源数量的方阵"
  },
  "diagnostic.message19": {
    "en": "Residual compensation requires LS/WLS-unmixed input.",
    "zh-CN": "残余补偿需要LS/WLS解混输入"
  },
  "diagnostic.message20": {
    "en": "The source axis is not an output of the current unmixing model.",
    "zh-CN": "源轴不是当前解混输出"
  },
  "diagnostic.message21": {
    "en": "The source channel is not in the current compensation model.",
    "zh-CN": "源通道不在当前补偿模型中"
  },
  "diagnostic.message22": {
    "en": "The target axis is not an output of the current unmixing model.",
    "zh-CN": "目标轴不是当前解混输出"
  },
  "diagnostic.message23": {
    "en": "The target channel is not in the current compensation model.",
    "zh-CN": "目标通道不在当前补偿模型中"
  },
  "diagnostic.message24": {
    "en": "Compensation channels are invalid or duplicated.",
    "zh-CN": "补偿通道无效或重复"
  },
  "diagnostic.message25": {
    "en": "Cached unmixed source channel identities do not match.",
    "zh-CN": "解混缓存源通道身份不匹配"
  },
  "diagnostic.message26": {
    "en": "Cached unmixed channel dimensions do not match.",
    "zh-CN": "解混缓存通道维度不匹配"
  },
  "diagnostic.message27": {
    "en": "Reference-only copying requires an LS/WLS source model.",
    "zh-CN": "仅参考光谱复制需要 LS/WLS 来源"
  },
  "diagnostic.message28": {
    "en": "Compensation sharing requires a source and at least one target sample.",
    "zh-CN": "共享补偿必须指定来源和至少一个目标样本"
  },
  "diagnostic.message29": {
    "en": "Target samples must be nonempty, unique, and different from the source.",
    "zh-CN": "共享补偿目标不能空缺、重复或包含来源自身"
  },
  "diagnostic.message30": {
    "en": "Residual copying requires the same set of unmixed output names.",
    "zh-CN": "复制残余补偿要求相同的解混输出名称集合"
  },
  "diagnostic.message31": {
    "en": "Residual copying requires a target with an LS/WLS model.",
    "zh-CN": "复制残余补偿需要已配置 LS/WLS 的目标"
  },
  "diagnostic.message32": {
    "en": "Copy scope must be all, reference, or residual.",
    "zh-CN": "复制范围必须为 all、reference 或 residual"
  },
  "diagnostic.message33": {
    "en": "Persistent links support ordinary compensation only; spectral unmixing models can be copied independently.",
    "zh-CN": "持续链接仅支持传统补偿；光谱解混模型可独立复制"
  },
  "diagnostic.message34": {
    "en": "Sample {sample} has duplicate original channel name {channel}; compensation cannot be mapped reliably.",
    "zh-CN": "样本 {sample} 的原始通道名 {channel} 重复，无法可靠映射补偿"
  },
  "diagnostic.message35": {
    "en": "Residual compensation can only be copied between LS/WLS models.",
    "zh-CN": "残余补偿只能在 LS/WLS 模型之间复制"
  },
  "diagnostic.message36": {
    "en": "Residual matrix dimensions do not match the unmixed outputs.",
    "zh-CN": "残余补偿矩阵维度与解混输出不一致"
  },
  "diagnostic.message37": {
    "en": "Residual compensation is missing unmixed output {name}; matching dimensions alone are insufficient.",
    "zh-CN": "残余补偿缺少解混输出 {name}；不能仅凭维度匹配"
  },
  "diagnostic.message38": {
    "en": "Target sample {sample} is missing original channel {channel}, required by the compensation model.",
    "zh-CN": "目标样本 {sample} 缺少补偿模型所需原始通道 {channel}"
  },
  "diagnostic.message39": {
    "en": "Compensation links require samples in the same experiment group.",
    "zh-CN": "补偿链接仅适用于同一实验组的样本"
  },
  "diagnostic.message40": {
    "en": "A compensation link must point to another valid sample.",
    "zh-CN": "补偿链接必须指向另一个有效样本"
  },
  "diagnostic.message41": {
    "en": "Compensation links must run from a designated control to an ordinary sample.",
    "zh-CN": "补偿链接必须由指定补偿对照指向普通样本"
  },
  "diagnostic.message42": {
    "en": "Unmixed output names are missing or duplicated; residual compensation cannot be mapped.",
    "zh-CN": "解混输出名称缺失或重复，无法映射残余补偿"
  },
  "diagnostic.message43": {
    "en": "G1/G2 means must be positive, ordered, and within range. SD must lie between one quarter of a bin width and 40% of the peak separation.",
    "zh-CN": "G1/G2均值须为正、在范围内且有序，SD须介于1/4分箱宽度和两峰间距的40%之间"
  },
  "diagnostic.message44": {
    "en": "At least 100 events must fall within the fitting range. Check the channel, gate, and range.",
    "zh-CN": "拟合范围内至少需要100个事件；请检查通道、门和范围"
  },
  "diagnostic.message45": {
    "en": "Unknown advanced analysis method.",
    "zh-CN": "未知高级分析方法"
  },
  "diagnostic.message46": {
    "en": "Specify the number of generations, including generation 0.",
    "zh-CN": "请指定峰数 generations（含第0代）"
  },
  "diagnostic.message47": {
    "en": "Specify a finite numeric value for parameter {name}.",
    "zh-CN": "请指定有限数值参数 {name}"
  },
  "diagnostic.message48": {
    "en": "Check the generation count (1–16), dilution ratio (0.45–0.55), log10 range, and SD. All initial peaks must lie within the range.",
    "zh-CN": "请检查峰数(1–16)、稀释比(0.45–0.55)、log10范围和SD；所有初始峰须在范围内"
  },
  "diagnostic.message49": {
    "en": "The channel is invalid or the histogram bin count is outside 16–512.",
    "zh-CN": "通道无效或直方图分箱不在16至512之间"
  },
  "diagnostic.message50": {
    "en": "Gate event count does not match.",
    "zh-CN": "门事件数不匹配"
  },
  "diagnostic.message51": {
    "en": "The v2 project has processed data without a model or an explicit legacy provenance marker.",
    "zh-CN": "v2项目处理数据缺少模型，且没有显式旧项目来源标记"
  },
  "diagnostic.message52": {
    "en": "Unsupported command: {command}",
    "zh-CN": "不支持的命令: {command}"
  },
  "diagnostic.message53": {
    "en": "Unsupported project version.",
    "zh-CN": "不支持的项目版本"
  },
  "diagnostic.message54": {
    "en": "Events with nonpositive or nonfinite values unsupported by the current transform are not plotted; statistics still use the underlying analysis data.",
    "zh-CN": "当前变换不接受的非正或非有限事件未绘制；统计仍按原分析数据计算"
  },
  "diagnostic.message55": {
    "en": "The legacy processed-data marker is inconsistent with the model or data.",
    "zh-CN": "旧项目处理数据标记与模型或数据不一致"
  },
  "diagnostic.message56": {
    "en": "The legacy compensated data has no model. Reset compensation first.",
    "zh-CN": "旧项目补偿数据缺少模型；请先重置补偿"
  },
  "diagnostic.message57": {
    "en": "Unknown export format.",
    "zh-CN": "未知导出格式"
  },
  "diagnostic.message58": {
    "en": "Sample IDs are duplicated or empty.",
    "zh-CN": "样本ID重复或为空"
  },
  "diagnostic.message59": {
    "en": "Sample not found.",
    "zh-CN": "样本不存在"
  },
  "diagnostic.message60": {
    "en": "The sample has not been unmixed.",
    "zh-CN": "样本未解混"
  },
  "diagnostic.message61": {
    "en": "This FCS file contains amplification, gain, or time-scaling metadata. Original values are used; $PnE/$PnG/$TIMESTEP are not applied automatically.",
    "zh-CN": "此FCS含放大、增益或时间缩放元数据；当前使用文件原始数值，未自动应用 $PnE/$PnG/$TIMESTEP"
  },
  "diagnostic.message62": {
    "en": "The active sample does not exist.",
    "zh-CN": "活动样本不存在"
  },
  "diagnostic.message63": {
    "en": "Demo samples must contain 100 to 5,000,000 events.",
    "zh-CN": "演示样本事件数须为100至5000000"
  },
  "diagnostic.message64": {
    "en": "Parent gate not found.",
    "zh-CN": "父门不存在"
  },
  "diagnostic.message65": {
    "en": "The parent gate must exist and precede its child.",
    "zh-CN": "父门必须存在且在子门之前"
  },
  "diagnostic.message66": {
    "en": "The plot point limit must be between 100 and 100,000.",
    "zh-CN": "绘图点数须在100至100000之间"
  },
  "diagnostic.message67": {
    "en": "Missing sample ID.",
    "zh-CN": "缺少样本ID"
  },
  "diagnostic.message68": {
    "en": "Missing gate ID.",
    "zh-CN": "缺少门ID"
  },
  "diagnostic.message69": {
    "en": "The compensation model has no corresponding working data.",
    "zh-CN": "补偿模型缺少对应工作数据"
  },
  "diagnostic.message70": {
    "en": "Import an FCS file or load a demo sample first.",
    "zh-CN": "请先导入FCS或演示样本"
  },
  "diagnostic.message71": {
    "en": "Enter a gate name.",
    "zh-CN": "请输入门名称"
  },
  "diagnostic.message72": {
    "en": "Select valid channels.",
    "zh-CN": "请选择有效通道"
  },
  "diagnostic.message73": {
    "en": "Select a gate to export.",
    "zh-CN": "请选择要导出的门"
  },
  "diagnostic.message74": {
    "en": "Gate not found.",
    "zh-CN": "门不存在"
  },
  "diagnostic.message75": {
    "en": "The gate references a channel that does not exist.",
    "zh-CN": "门引用了不存在的通道"
  },
  "diagnostic.message76": {
    "en": "The gate channel index is out of range.",
    "zh-CN": "门通道越界"
  },
  "diagnostic.message77": {
    "en": "Invalid project JSON: {error}",
    "zh-CN": "项目JSON无效: {error}"
  },
  "diagnostic.message78": {
    "en": "Compensated data dimensions in the project do not match.",
    "zh-CN": "项目中补偿数据尺寸不匹配"
  },
  "diagnostic.message79": {
    "en": "Gate IDs in the project are duplicated or empty.",
    "zh-CN": "项目中门ID重复或为空"
  },
  "diagnostic.message80": {
    "en": "The project contains an invalid gate parent dependency.",
    "zh-CN": "项目中门的父依赖无效"
  },
  "diagnostic.message81": {
    "en": "The selected gate in the project does not exist.",
    "zh-CN": "项目选中的门不存在"
  },
  "diagnostic.message82": {
    "en": "A spectral unmixing model cannot replace an ordinary compensation control. Change its control role first.",
    "zh-CN": "不能把光谱解混覆盖到传统补偿对照；请先改变对照角色"
  },
  "diagnostic.message83": {
    "en": "Sharing mode must be copy or link.",
    "zh-CN": "共享方式须为copy或link"
  },
  "diagnostic.message84": {
    "en": "An experiment group can have only one authoritative compensation control.",
    "zh-CN": "同一实验组只能有一个权威补偿对照"
  },
  "diagnostic.message85": {
    "en": "The experiment group name must contain 1–256 bytes.",
    "zh-CN": "实验组名称须为1至256字节"
  },
  "diagnostic.message86": {
    "en": "Persistent linking only supports the complete ordinary compensation model.",
    "zh-CN": "持续链接仅支持完整传统补偿"
  },
  "diagnostic.message87": {
    "en": "Legacy data without a processing model cannot be reconstructed.",
    "zh-CN": "无法重建缺少模型的旧项目数据"
  },
  "diagnostic.message88": {
    "en": "Unknown compensation sharing command.",
    "zh-CN": "未知共享补偿命令"
  },
  "diagnostic.message89": {
    "en": "The source sample has no compensation model to share.",
    "zh-CN": "来源样本没有可共享的补偿模型"
  },
  "diagnostic.message90": {
    "en": "Sample not found: {id}",
    "zh-CN": "样本不存在: {id}"
  },
  "diagnostic.message91": {
    "en": "There is no compensation transaction to undo or redo.",
    "zh-CN": "没有可撤销或重做的补偿事务"
  },
  "diagnostic.message92": {
    "en": "The compensation transaction contains duplicate samples.",
    "zh-CN": "补偿事务含重复样本"
  },
  "diagnostic.message93": {
    "en": "A compensation control must have an independent ordinary compensation matrix.",
    "zh-CN": "补偿对照必须持有独立传统补偿矩阵"
  },
  "diagnostic.message94": {
    "en": "The compensation control has no matrix.",
    "zh-CN": "补偿对照没有矩阵"
  },
  "diagnostic.message95": {
    "en": "Apply an ordinary compensation matrix to the control first.",
    "zh-CN": "请先为对照应用传统补偿矩阵"
  },
  "diagnostic.message96": {
    "en": "Select unique samples.",
    "zh-CN": "请选择不重复的样本"
  },
  "diagnostic.message97": {
    "en": "Select the samples to unlink.",
    "zh-CN": "请选择需要取消链接的样本"
  },
  "diagnostic.message98": {
    "en": "The linked sample matrix does not match its control.",
    "zh-CN": "链接样本的矩阵与对照不一致"
  },
  "diagnostic.message99": {
    "en": "The linked compensation control does not exist.",
    "zh-CN": "链接的补偿对照不存在"
  },
  "diagnostic.message100": {
    "en": "A channel used by gate {name} would be removed or become ambiguous. Resolve that gate first.",
    "zh-CN": "门 {name} 使用的通道将被移除或变得不唯一；请先处理该门"
  },
  "diagnostic.message101": {
    "en": "The analysis engine could not start.",
    "zh-CN": "分析引擎无法启动"
  },
  "diagnostic.message102": {
    "en": "Flow cytometry",
    "zh-CN": "流式细胞分析"
  },
  "diagnostic.message103": {
    "en": "CytoGlint project",
    "zh-CN": "CytoGlint 项目"
  }
};
