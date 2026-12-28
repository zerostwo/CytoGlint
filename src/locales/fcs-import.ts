export const fcsImportMessages = {
  "fcsImport.editable": {en:"Editable FCS · original values restored at import", "zh-CN":"可编辑 FCS · 导入时已还原原始值"},
  "fcsImport.editableGain": {en:"Post gain", "zh-CN":"后增益"},
  "fcsImport.editableComp": {en:"Compensation", "zh-CN":"补偿矩阵"},
  "fcsImportDiagnostic.editableDamaged": {en:"Invalid or damaged editable FCS", "zh-CN":"可编辑 FCS 不完整或已损坏，未导入。"},
  "fcsImportDiagnostic.editableMismatch": {en:"Invalid editable FCS. Original and final measurements do not agree", "zh-CN":"原始值和调整参数无法重现 FCS 事件，未导入。"},
  "fcsImportDiagnostic.editableSize": {en:"Editable FCS is too large", "zh-CN":"可编辑 FCS 的原始事件超过 128 MiB。"},
  "fcsImportDiagnostic.editableTemplate": {en:"Import editable FCS without a control or post gain template", "zh-CN":"请取消对照或后增益模板后再导入可编辑 FCS。"},
  "fcsImport.instrumentInvalidated": {en: "The acquisition gain mode or laser powers changed. These reference spectra and backgrounds are unavailable; choose compatible references before using dye results. Archived source data is preserved.", "zh-CN": "采集增益模式或激光功率发生变化，这些参考光谱与背景已失效。使用染料结果前请选用兼容的参考；归档来源数据仍保留。"},
  "fcsImport.calibrationContext": {en: "References retain the source FCS calibration and gain-adaptation rules. Missing acquisition fields remain unknown; full instrument matching is not established.", "zh-CN": "参考保留来源 FCS 的校准信息与增益适配规则。缺失的采集字段保持未知，尚未确认完整仪器匹配。"},
  "fcsImport.spectralRestored": {en: "FCS import: detector units, reference spectra, background and residual setup were restored.", "zh-CN": "FCS 导入：已恢复检测器单位、参考光谱、背景及残余补偿设置。"},
  "fcsImport.spectralHelp": {en: "Original detector values are preserved. Reference and residual edits use the restored input basis; reopening keeps the accepted model.", "zh-CN": "原始检测器数值保持不变。参考光谱与残余编辑使用恢复后的输入基底，重新打开项目保留已接受的模型。"},
  "fcsImportDiagnostic.spectralRestored": {en: "Detector spectral input was validated; reference spectra, background and residual setup were restored", "zh-CN": "检测器光谱输入已通过验证，参考光谱、背景和残余设置已恢复"},
  "fcsImportDiagnostic.stage0": {"en": "Dye disabled by imported spectral setup", "zh-CN": "染料已被导入的光谱设置禁用"},
  "fcsImportDiagnostic.stage1": {"en": "Autofluorescence source does not belong to the active unstained owner", "zh-CN": "自发荧光来源不属于当前未染色所有者"},
  "fcsImportDiagnostic.stage2": {"en": "Dye has no available imported reference spectrum", "zh-CN": "染料没有可用的导入参考光谱"},
  "fcsImportDiagnostic.stage3": {"en": "Duplicate only-unmixed DATA parameter identity: {name}", "zh-CN": "已解混数据的参数身份重复：{name}"},
  "fcsImportDiagnostic.stage4": {"en": "Ambiguous only-unmixed Time parameter identity", "zh-CN": "已解混输入的时间参数身份含混"},
  "fcsImportDiagnostic.stage5": {"en": "Only-unmixed source events must retain every archived input column", "zh-CN": "已解混来源事件必须保留归档输入的全部列"},
  "fcsImportDiagnostic.stage6": {"en": "Only-unmixed column {name} has no exact dye or nonfluorescence identity", "zh-CN": "已解混列 {name} 没有明确的染料或非荧光参数身份"},
  "fcsImportDiagnostic.stage7": {"en": "Residual compensation requires an unmixing stage or stored pre-unmixed dye input", "zh-CN": "残余补偿需要解混阶段结果或已存储的解混染料输入"},
  "fcsImportDiagnostic.unmixed0": {"en": "Only-unmixed input permits residual compensation edits only; detector observations are unavailable", "zh-CN": "仅解混数据只允许编辑残余补偿；没有可用的检测器观测数据"},
  "fcsImportDiagnostic.unmixed1": {"en": "Stored dye compensation requires a source-bound only-unmixed import", "zh-CN": "存储的染料补偿必须来自具有原始来源记录的仅解混导入"},
  "fcsImportDiagnostic.unmixed2": {"en": "Only-unmixed inputs support residual-only copy, not full compensation replacement", "zh-CN": "仅解混数据只支持复制残余补偿，不能替换完整补偿"},
  "fcsImportDiagnostic.unmixed3": {"en": "Only-unmixed input has no detector observations for reference replacement", "zh-CN": "仅解混数据没有用于替换参考光谱的检测器观测数据"},
  "fcsImportDiagnostic.unmixed4": {"en": "Residual copy requires a spectral or stored dye target", "zh-CN": "复制残余补偿需要光谱模型或存储染料数据目标"},
  "fcsImportDiagnostic.unmixed5": {"en": "Residual copy requires spectral or stored dye models", "zh-CN": "复制残余补偿需要光谱模型或存储染料模型"},
  "fcsImportDiagnostic.unmixed6": {"en": "Only-unmixed input requires a supported stored dye basis for residual editing", "zh-CN": "编辑残余补偿需要受支持的已存储解混染料数据"},
  "fcsImportDiagnostic.unmixed7": {"en": "Only-unmixed input has no detector observations for ordinary matrix editing", "zh-CN": "仅解混数据没有用于编辑传统补偿矩阵的检测器观测数据"},
  "fcsImportDiagnostic.unmixed8": {"en": "Only-unmixed input has no detector observations for control fitting", "zh-CN": "仅解混数据没有用于拟合对照的检测器观测数据"},
  "fcsImportDiagnostic.unmixed9": {"en": "Unsupported only-unmixed source declares prior CytoGlint / FlowForge processing", "zh-CN": "此已解混来源声明经过 CytoGlint / FlowForge 处理，未再次应用残余补偿"},
  "fcsImportDiagnostic.unmixed10": {"en": "Missing only-unmixed metadata", "zh-CN": "缺少已解混输入元数据"},
  "fcsImportDiagnostic.unmixed11": {"en": "Unsupported only-unmixed method; LS or event-weighted LS provenance is required", "zh-CN": "不支持此已解混方法；需要 LS 或逐事件加权 LS 来源记录"},
  "fcsImportDiagnostic.unmixed12": {"en": "Unsupported only-unmixed storage: this import requires F32 DATA to preserve decoder rounding", "zh-CN": "不支持此已解混存储类型：当前导入要求 F32 数据以保留解码舍入行为"},
  "fcsImportDiagnostic.unmixed13": {"en": "Unsupported only-unmixed large-range decoder convention", "zh-CN": "尚不支持此已解混输入的大量程解码约定"},
  "fcsImportDiagnostic.unmixed14": {"en": "Invalid only-unmixed amplification metadata", "zh-CN": "已解混输入的放大器元数据无效"},
  "fcsImportDiagnostic.unmixed15": {"en": "Unsupported nonlinear only-unmixed input", "zh-CN": "尚不支持非线性的已解混输入"},
  "fcsImportDiagnostic.unmixed16": {"en": "Unsupported only-unmixed per-parameter storage", "zh-CN": "尚不支持此已解混输入的逐参数存储类型"},
  "fcsImportDiagnostic.unmixed17": {"en": "Only-unmixed input requires exact source spectra parameter identities", "zh-CN": "已解混输入需要明确的来源光谱参数身份"},
  "fcsImportDiagnostic.unmixed18": {"en": "Unsupported only-unmixed pulse parameter identity; H/A suffix must match its source spectra section", "zh-CN": "已解混脉冲参数身份不受支持；H/A 后缀必须与来源光谱分组一致"},
  "fcsImportDiagnostic.unmixed19": {"en": "Duplicate only-unmixed parameter identity across pulse families", "zh-CN": "已解混参数身份在不同脉冲类型间重复"},
  "fcsImportDiagnostic.unmixed20": {"en": "Conflicting only-unmixed AF identity metadata", "zh-CN": "已解混输入的自发荧光身份元数据冲突"},
  "fcsImportDiagnostic.unmixed21": {"en": "Only-unmixed input contains no enabled available dye columns", "zh-CN": "已解混输入没有已启用且可用的染料列"},
  "fcsImportDiagnostic.unmixed22": {"en": "Residual parameter {name} is absent, disabled, or has no reference spectrum", "zh-CN": "残余参数 {name} 缺失、已禁用或没有参考光谱"},
  "fcsImportDiagnostic.unmixed23": {"en": "Invalid only-unmixed TIMESTEP", "zh-CN": "已解混输入的时间步长无效"},
  "fcsImportDiagnostic.unmixed24": {"en": "Invalid only-unmixed Time conversion", "zh-CN": "已解混输入的时间转换无效"},
  "fcsImportDiagnostic.unmixed25": {"en": "Only-unmixed recipe has no source stage evidence", "zh-CN": "已解混解释配方缺少来源处理阶段依据"},
  "fcsImportDiagnostic.unmixed26": {"en": "Only-unmixed recipe does not match original metadata", "zh-CN": "已解混解释配方与原始元数据不一致"},
  "fcsImportDiagnostic.unmixed27": {"en": "Only-unmixed Time conversion overflowed", "zh-CN": "已解混输入的时间转换溢出"},
  "fcsImportDiagnostic.unmixed28": {"en": "Only-unmixed input permits residual adjustment, not reference-model replacement", "zh-CN": "已解混输入只允许调整残余补偿，不能替换参考模型"},
  "fcsImportDiagnostic.unmixed29": {"en": "Only-unmixed input requires a validated dye basis for residual adjustment", "zh-CN": "调整残余补偿需要经过验证的已解混染料基底"},
  "fcsImport.unmixedRestored": {en: "FCS import: pre-residual dye values were retained and the imported residual setup was restored.", "zh-CN": "FCS 导入：已保留残余补偿前的染料值，并恢复导入的残余补偿设置。"},
  "fcsImport.unmixedHelp": {en: "This file contains already-unmixed dye values. Residual edits use the preserved dye basis. Detector measurements are unavailable, so reference replacement and new unmixing are disabled.", "zh-CN": "此文件包含已解混的染料值。残余编辑使用保留的染料基底。由于缺少检测器测量值，参考替换和重新解混不可用。"},
  "fcsImport.residualCopyOnly": {en: "Only residual compensation can be copied when an already-unmixed sample is selected. Each recipient keeps its own dye values.", "zh-CN": "选择已解混样本时只能复制残余补偿。每个接收样本保留自己的染料值。"},
  "fcsImport.domainMatched": {en: "FCS import: the embedded compensation matrix was matched to all measured fluorescence parameters and applied at import.", "zh-CN": "FCS 导入：内嵌补偿矩阵已匹配全部已测量的荧光参数，并在导入时应用。"},
  "fcsImport.noFluorescence": {en: "FCS import: no fluorescence channels are available for compensation; no compensation matrix was applied.", "zh-CN": "FCS 导入：没有可应用补偿的荧光通道，未应用补偿矩阵。"},
  "fcsImportDiagnostic.domainMatched": {en: "Embedded ordinary compensation was expanded to the imported fluorescence domain", "zh-CN": "内嵌常规补偿已扩展到导入的荧光参数域"},
  "fcsImportDiagnostic.noFluorescence": {en: "Embedded compensation has no eligible fluorescence parameters", "zh-CN": "内嵌补偿没有适用的荧光参数"},
  "fcsImport.nativeIdentityRestored": {en: "Detector identities and input units were restored; source names and values are preserved. Resetting compensation keeps this import interpretation.", "zh-CN": "已恢复检测器身份和输入单位，并保留来源名称及数值。重置补偿保留这一导入解释。"},
  "fcsImport.detectorMapping": {en: "Imported detector mapping: {mapping}", "zh-CN": "导入检测器映射：{mapping}"},
  "fcsImportDiagnostic.nativeInteger": {en: "Native detector identity must be a signed 32-bit integer", "zh-CN": "原生检测器编号必须是有符号 32 位整数"},
  "fcsImportDiagnostic.nativeCollision": {en: "Native detector mapping produces duplicate parameter identities", "zh-CN": "原生检测器映射产生了重复的参数身份"},
  "fcsImportDiagnostic.nativeBasisOnly": {en: "Native detector import basis was validated; no embedded compensation matrix", "zh-CN": "已验证原生检测器导入基准；文件没有内嵌补偿矩阵"},
  "fcsImportDiagnostic.parameterGain": {en: "Instrument $PnG metadata is retained separately; it is not an additional postgain correction.", "zh-CN": "仪器 $PnG 元数据单独保留，不将其作为额外的后增益校正。"},
  "fcsImportDiagnostic.uncompensatedPopulation": {en: "Ordinary specimen control populations contain nonfinite uncompensated values", "zh-CN": "普通补偿标本的对照群体包含非有限的未补偿数值"},
  "fcsImportDiagnostic.basis0": {"en": "Import-basis keyword has ambiguous case variants", "zh-CN": "导入数值基准的关键字存在大小写歧义"},
  "fcsImportDiagnostic.basis1": {"en": "Import-basis values must be complete, finite and positive", "zh-CN": "导入数值基准要求每个通道都有完整、有限且大于零的增益或缩放值"},
  "fcsImportDiagnostic.basis2": {"en": "Import-basis parameter index is outside the imported channel domain", "zh-CN": "导入数值基准的参数编号超出已导入通道范围"},
  "fcsImportDiagnostic.basis3": {"en": "Processed import with legacy hardware compensation is not supported", "zh-CN": "暂不支持包含旧式硬件补偿的已处理数据导入"},
  "fcsImportDiagnostic.basis4": {"en": "Native detector identity remapping requires a separate import convention", "zh-CN": "原生检测器编号重映射尚需单独的导入支持"},
  "fcsImportDiagnostic.basis5": {"en": "Random baseline restoration cannot be reconstructed deterministically", "zh-CN": "无法确定性重建随机基线恢复结果"},
  "fcsImportDiagnostic.basis6": {"en": "Empty post-gain/scale markers do not define an import basis", "zh-CN": "空的后增益或缩放标记不能定义导入数值基准"},
  "fcsImportDiagnostic.basis7": {"en": "Gain/scale reconstruction currently requires floating-point FCS data", "zh-CN": "增益或缩放恢复目前要求浮点 FCS 数据"},
  "fcsImportDiagnostic.basis8": {"en": "Integer parameter reconstruction is not supported", "zh-CN": "暂不支持整数参数恢复"},
  "fcsImportDiagnostic.basis9": {"en": "Instrument-specific parameter ranges and decoder conventions require a separate import path", "zh-CN": "该仪器的参数量程和解码约定尚需单独的导入支持"},
  "fcsImportDiagnostic.basis10": {"en": "Combined gain and scale divisor overflows or underflows", "zh-CN": "增益与缩放的乘积上溢或下溢"},
  "fcsImportDiagnostic.basis11": {"en": "Time conversion overflows", "zh-CN": "时间单位转换上溢"},
  "fcsImportDiagnostic.basis12": {"en": "Reconstructed parameter range is not finite and positive", "zh-CN": "恢复后的参数量程不是有限正数"},
  "fcsImportDiagnostic.basis13": {"en": "FCS import basis does not match its original source metadata", "zh-CN": "FCS 导入数值基准与原始来源元数据不一致"},
  "fcsImportDiagnostic.basis14": {"en": "FCS import-basis conversion overflowed a finite event value", "zh-CN": "FCS 导入单位转换使有限事件值上溢"},
  "fcsImportDiagnostic.basis15": {"en": "FCS import restoration matrix is singular", "zh-CN": "FCS 导入恢复矩阵为奇异矩阵"},
  "fcsImportDiagnostic.basis16": {"en": "FCS import-basis restoration overflowed finite event values", "zh-CN": "FCS 导入矩阵恢复使有限事件值上溢"},
  "fcsImportDiagnostic.basis17": {"en": "Instrument gain/scale import basis was validated; no embedded compensation matrix", "zh-CN": "已验证仪器增益或缩放导入基准；文件没有内嵌补偿矩阵"},
  "fcsImport.basisRestored": {
    en: "Import units were restored; source values are preserved. Resetting compensation keeps these restored units.",
    "zh-CN": "导入时已恢复数值单位，并保留来源数值。重置补偿仍使用恢复后的单位。"
  },
  "fcsImport.history": {
    "en": "FCS import outcome for {name}",
    "zh-CN": "{name} 的 FCS 导入结果"
  },
  "fcsImport.applied": {
    "en": "FCS import: embedded compensation was applied at import.",
    "zh-CN": "FCS 导入：导入时已应用内嵌补偿。"
  },
  "fcsImport.invalid": {
    "en": "FCS import: invalid embedded compensation was not applied.",
    "zh-CN": "FCS 导入：内嵌补偿无效，导入时未应用。"
  },
  "fcsImport.unsupported": {
    "en": "FCS import: unsupported compensation metadata was not applied.",
    "zh-CN": "FCS 导入：补偿元数据暂不支持，导入时未应用。"
  },
  "fcsImport.retained": {
    "en": "Original events were retained at import. Review compensation before analysis.",
    "zh-CN": "导入时已保留原始事件。请在分析前检查补偿设置。"
  },
  "fcsImport.review": {
    "en": "Review compensation",
    "zh-CN": "检查补偿设置"
  },
  "fcsImportDiagnostic.0": {
    "en": "Embedded compensation was not applied because the file declares prior CytoGlint / FlowForge processing",
    "zh-CN": "文件声明已由 CytoGlint / FlowForge 处理，导入时未应用内嵌补偿"
  },
  "fcsImportDiagnostic.1": {
    "en": "Embedded compensation was not applied because instrument post-gain or scale metadata requires an unsupported unit conversion",
    "zh-CN": "仪器增益后或缩放元数据需要暂不支持的单位转换，导入时未应用内嵌补偿"
  },
  "fcsImportDiagnostic.2": {
    "en": "Embedded compensation was not applied because NCUnmixed is true or is not a recognized boolean",
    "zh-CN": "NCUnmixed 为 true 或不是可识别的布尔值，导入时未应用内嵌补偿"
  },
  "fcsImportDiagnostic.3": {
    "en": "Embedded compensation was not applied because spectral metadata requires a separate unmixing import",
    "zh-CN": "光谱元数据需要单独的解混导入，导入时未应用内嵌补偿"
  },
  "fcsImportDiagnostic.4": {
    "en": "Embedded compensation was not applied because FACSDiscover S8 processing semantics are not supported",
    "zh-CN": "暂不支持 FACSDiscover S8 的处理语义，导入时未应用内嵌补偿"
  },
  "fcsImportDiagnostic.5": {
    "en": "Embedded compensation was not applied because parameter amplifier metadata is nonlinear or malformed",
    "zh-CN": "参数放大器元数据为非线性或格式错误，导入时未应用内嵌补偿"
  },
  "fcsImportDiagnostic.6": {
    "en": "Spillover dimension is missing",
    "zh-CN": "缺少溢出矩阵维度"
  },
  "fcsImportDiagnostic.7": {
    "en": "Spillover dimension must be a positive integer",
    "zh-CN": "溢出矩阵维度必须为正整数"
  },
  "fcsImportDiagnostic.8": {
    "en": "Spillover dimension exceeds the supported channel bounds",
    "zh-CN": "溢出矩阵维度超出支持的通道范围"
  },
  "fcsImportDiagnostic.9": {
    "en": "Spillover token count does not match its declared dimension",
    "zh-CN": "溢出矩阵字段数与声明的维度不一致"
  },
  "fcsImportDiagnostic.10": {
    "en": "Spillover channel labels must be nonempty",
    "zh-CN": "溢出矩阵通道标签不能为空"
  },
  "fcsImportDiagnostic.11": {
    "en": "Spillover index labels must all be positive integers",
    "zh-CN": "溢出矩阵索引标签必须全部为正整数"
  },
  "fcsImportDiagnostic.12": {
    "en": "Spillover parameter index is out of range",
    "zh-CN": "溢出矩阵参数索引超出范围"
  },
  "fcsImportDiagnostic.13": {
    "en": "Spillover channel name does not match an imported parameter",
    "zh-CN": "溢出矩阵通道名称与导入参数不匹配"
  },
  "fcsImportDiagnostic.14": {
    "en": "Spillover channel name is ambiguous in the imported parameters",
    "zh-CN": "溢出矩阵通道名称在导入参数中不唯一"
  },
  "fcsImportDiagnostic.15": {
    "en": "Spillover channel selection contains duplicates",
    "zh-CN": "溢出矩阵所选通道包含重复项"
  },
  "fcsImportDiagnostic.16": {
    "en": "Spillover refers to an unavailable event channel",
    "zh-CN": "溢出矩阵引用了不可用的事件通道"
  },
  "fcsImportDiagnostic.17": {
    "en": "Spillover coefficients must be finite numbers",
    "zh-CN": "溢出系数必须为有限数值"
  },
  "fcsImportDiagnostic.18": {
    "en": "Spillover matrix is singular or fails numerical validation",
    "zh-CN": "溢出矩阵奇异或未通过数值验证"
  },
  "fcsImportDiagnostic.19": {
    "en": "Compensation keyword is ambiguous because multiple case variants are present",
    "zh-CN": "补偿关键字存在多种大小写变体，含义不唯一"
  },
  "fcsImportDiagnostic.20": {
    "en": "Embedded ordinary compensation was validated and selected for import",
    "zh-CN": "内嵌常规补偿已通过验证并被选用于导入"
  },
  "fcsImportDiagnostic.21": {
    "en": "Legacy COMP or DFC compensation requires an unsupported import convention",
    "zh-CN": "旧版 COMP 或 DFC 补偿需要暂不支持的导入约定"
  },
  "fcsImportDiagnostic.22": {
    "en": "Imported compensation could not be applied; original events retained",
    "zh-CN": "无法应用导入的补偿；已保留原始事件"
  },
  "fcsImportDiagnostic.23": {
    "en": "Invalid FCS compensation import report",
    "zh-CN": "FCS 补偿导入报告无效"
  },
  "fcsImportDiagnostic.24": {
    "en": "FCS compensation import report requires project version 44",
    "zh-CN": "FCS 补偿导入报告需要项目版本 44"
  }
};
