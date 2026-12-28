export const spectralSpecimenDiagnosticMessages = {
  "diagnostic.aggregate8": {en:"Paired library selection requires two matching family sources", "zh-CN":"配对参考库选择需要两个匹配信号类型的来源"},
  "diagnostic.aggregate0": {en:"Aggregate residual axes do not match the draft", "zh-CN":"汇总残余补偿坐标轴与草稿不匹配"},
  "diagnostic.aggregate1": {en:"Aggregate residual values require finite coefficients, unit diagonal and isolated families", "zh-CN":"汇总残余补偿系数必须为有限值、对角线为一，且信号类型相互隔离"},
  "diagnostic.aggregate2": {en:"Library source residual columns are read-only", "zh-CN":"参考库来源的残余补偿列为只读"},
  "diagnostic.aggregate3": {en:"Aggregate spectral draft is stale; reopen the editor", "zh-CN":"汇总光谱草稿已过期，请重新打开编辑器"},
  "diagnostic.aggregate4": {en:"Aggregate spectral Apply requires one to 512 operations", "zh-CN":"应用汇总光谱草稿需要 1 至 512 个操作"},
  "diagnostic.aggregate5": {en:"Aggregate reference source does not exist", "zh-CN":"汇总参考来源不存在"},
  "diagnostic.aggregate6": {en:"No aggregate residual sources in the selected family", "zh-CN":"所选信号类型没有汇总残余补偿来源"},

  "specimenDiagnostic.declarationLimit": {"en":"Spectral specimen requires unique detectors and at most 1024 declared sources","zh-CN":"光谱试样要求检测器唯一，声明的来源最多为 1024 个"},
  "specimenDiagnostic.ownedOverrides": {"en":"Spectral overrides are restricted to the member's owned sources","zh-CN":"光谱替代项仅限当前成员所属的来源"},
  "specimenDiagnostic.invalidAssembly": {"en":"Spectral specimen assembly is invalid","zh-CN":"光谱试样组装无效"},
  "specimenDiagnostic.detached": {"en":"Detached source reference setup requires explicit standalone Apply","zh-CN":"已解除试样关联的来源参考配置需要显式独立应用"},
  "specimenDiagnostic.0": {
    "en": "Spectral specimen sources require named output channels",
    "zh-CN": "光谱试样来源需要具名输出通道"
  },
  "specimenDiagnostic.1": {
    "en": "Local spectral source model is missing source {name}",
    "zh-CN": "本地光谱来源模型缺少来源 {name}"
  },
  "specimenDiagnostic.2": {
    "en": "Spectral specimen sample does not exist",
    "zh-CN": "光谱试样样本不存在"
  },
  "specimenDiagnostic.3": {
    "en": "Spectral specimen IDs and names must be nonempty and unique",
    "zh-CN": "光谱试样标识及名称必须非空且唯一"
  },
  "specimenDiagnostic.4": {
    "en": "Spectral specimen requires unique detectors and 1..=detector-count sources",
    "zh-CN": "光谱试样要求唯一检测器，来源数量须为 1 至检测器数量"
  },
  "specimenDiagnostic.5": {
    "en": "Spectral specimen source names must be unique and nonempty",
    "zh-CN": "光谱试样来源名称必须非空且唯一"
  },
  "specimenDiagnostic.6": {
    "en": "AF specimen sources require an unstained sample",
    "zh-CN": "自发荧光试样来源需要未染色样本"
  },
  "specimenDiagnostic.7": {
    "en": "A sample can belong to only one spectral specimen",
    "zh-CN": "一个样本只能属于一个光谱试样"
  },
  "specimenDiagnostic.8": {
    "en": "Spectral specimen membership cannot overlap ordinary compensation links or authority",
    "zh-CN": "光谱试样成员不能同时具有普通补偿链接或对照权限"
  },
  "specimenDiagnostic.9": {
    "en": "Owned and disabled sources must be unique specimen source names",
    "zh-CN": "所属及禁用来源必须为唯一的试样来源名称"
  },
  "specimenDiagnostic.10": {
    "en": "Missing spectral specimen member snapshot",
    "zh-CN": "缺少光谱试样成员快照"
  },
  "specimenDiagnostic.11": {
    "en": "Missing local spectral control state",
    "zh-CN": "缺少本地光谱对照状态"
  },
  "specimenDiagnostic.12": {
    "en": "Spectral control membership does not match its specimen",
    "zh-CN": "光谱对照成员归属与试样不一致"
  },
  "specimenDiagnostic.13": {
    "en": "Spectral source models require a spectral solver",
    "zh-CN": "光谱来源模型需要光谱求解器"
  },
  "specimenDiagnostic.14": {
    "en": "Local spectral source model lacks a specimen detector",
    "zh-CN": "本地光谱来源模型缺少试样检测器"
  },
  "specimenDiagnostic.15": {
    "en": "Owned spectral sources require an independent local source model",
    "zh-CN": "所属光谱来源需要独立的本地来源模型"
  },
  "specimenDiagnostic.16": {
    "en": "Local residual columns must reference owned sources and finite specimen targets",
    "zh-CN": "本地残余列必须引用所属来源，且试样目标系数须为有限值"
  },
  "specimenDiagnostic.17": {
    "en": "Spectral source overrides must be unique specimen source names",
    "zh-CN": "光谱来源替代项必须为唯一的试样来源名称"
  },
  "specimenDiagnostic.18": {
    "en": "Specimen backgrounds require one nonempty gate assignment per sample",
    "zh-CN": "试样背景要求每个样本指定一个非空群体门"
  },
  "specimenDiagnostic.19": {
    "en": "Spectral specimen solver must be LS or WLS",
    "zh-CN": "光谱试样求解器必须使用 LS 或 WLS"
  },
  "specimenDiagnostic.20": {
    "en": "Spectral control points to a missing specimen membership",
    "zh-CN": "光谱对照指向不存在的试样成员关系"
  },
  "specimenDiagnostic.21": {
    "en": "A spectral donor must be a specimen member owning the selected source",
    "zh-CN": "光谱供体必须是拥有所选来源的试样成员"
  },
  "specimenDiagnostic.22": {
    "en": "No active spectral sources remain for this specimen member",
    "zh-CN": "此试样成员没有剩余的活动光谱来源"
  },
  "specimenDiagnostic.23": {
    "en": "Spectral donor snapshot does not exist",
    "zh-CN": "光谱供体快照不存在"
  },
  "specimenDiagnostic.24": {
    "en": "Selected local spectral source fit is invalid",
    "zh-CN": "所选本地光谱来源拟合无效"
  },
  "specimenDiagnostic.25": {
    "en": "Spectral donor has no independent local source state",
    "zh-CN": "光谱供体没有独立的本地来源状态"
  },
  "specimenDiagnostic.26": {
    "en": "Selected spectral donor has no source model",
    "zh-CN": "所选光谱供体没有来源模型"
  },
  "specimenDiagnostic.27": {
    "en": "Spectral donor detector is absent",
    "zh-CN": "光谱供体检测器不存在"
  },
  "specimenDiagnostic.28": {
    "en": "Specimen background population is invalid",
    "zh-CN": "试样背景群体无效"
  },
  "specimenDiagnostic.29": {
    "en": "Spectral specimen does not exist",
    "zh-CN": "光谱试样不存在"
  },
  "specimenDiagnostic.30": {
    "en": "Unknown spectral specimen command",
    "zh-CN": "未知光谱试样命令"
  },
  "specimenDiagnostic.31": {
    "en": "Detach from the spectral specimen before clearing its processing model",
    "zh-CN": "清除处理模型前，请先解除光谱试样成员关系"
  },
  "specimenDiagnostic.32": {
    "en": "Spectral specimen members require spectral source models",
    "zh-CN": "光谱试样成员需要光谱来源模型"
  },
  "specimenDiagnostic.33": {
    "en": "Spectral member has no local source state",
    "zh-CN": "光谱成员没有本地来源状态"
  },
  "specimenDiagnostic.34": {
    "en": "Only owned spectral source residual columns can be edited on a specimen member",
    "zh-CN": "试样成员只能编辑其所属光谱来源的残余列"
  },
  "specimenDiagnostic.35": {
    "en": "This specimen member owns no editable spectral source references",
    "zh-CN": "此试样成员没有可编辑的所属光谱来源参考"
  },
  "specimenDiagnostic.36": {
    "en": "Spectral specimens require project version 6",
    "zh-CN": "包含光谱试样的项目必须使用 v6 格式"
  }
} as const;
