export const spectralSpecimenMessages = {
  "specimen.ownerBaseline": {en:"Saved specimen reference", "zh-CN":"已保存的标本参考"},
  "aggregate.writebackHelp": {en:"Apply writes residual contributions back to the final selected donors and members owning autofluorescence sources. For a member owning several sources, all its owned residual columns are updated. Private reference overrides are retained.", "zh-CN":"应用会将残余补偿贡献写回最终选中的供体及拥有自发荧光来源的成员。同一成员拥有多个来源时，其全部所属残余列都会更新。私有参考覆盖会保留。"},
  "aggregate.restoreHelp": {en:"Restore copies this family's baseline source columns across all receivers, excluding current library sources. Choosing a control rebases its columns. Apply saves the draft; Cancel discards it.", "zh-CN":"恢复将该类型基线来源列复制到所有接收通道，排除当前参考库来源。选择对照会更新相应来源列的恢复基线。应用保存草稿，取消放弃草稿。"},
  "aggregate.libraryPairPending": {en:"A library pair has not been previewed. Preview or discard this pair before other reference changes, Clear, Restore or Apply.", "zh-CN":"有一对参考库选择尚未预览。请先预览或丢弃这对选择，再进行其他参考修改、清除、恢复或应用。"},
  "aggregate.pairedSeparateSelection": {en:"Separate height / area sources", "zh-CN":"高度与面积使用独立来源"},
  "aggregate.libraryPairFor": {en:"Paired libraries for {source}", "zh-CN":"{source} 的配对参考库"},
  "aggregate.libraryPair.height": {en:"Height library", "zh-CN":"高度参考库"},
  "aggregate.libraryPair.area": {en:"Area library", "zh-CN":"面积参考库"},
  "aggregate.libraryPairFor.height": {en:"Height library for {source}", "zh-CN":"{source} 的高度参考库"},
  "aggregate.libraryPairFor.area": {en:"Area library for {source}", "zh-CN":"{source} 的面积参考库"},
  "aggregate.libraryPairHelp": {en:"Select each signal family's library explicitly. Preview stages the pair; the final Apply saves it with the residual draft.", "zh-CN":"请分别明确选择两个信号类型的参考库。预览会暂存这对选择，最终应用时与残余补偿草稿一并保存。"},
  "aggregate.previewLibraryPair": {en:"Preview library pair", "zh-CN":"预览配对参考库"},
  "aggregate.discardLibraryPair": {en:"Discard library pair selection", "zh-CN":"丢弃配对参考库选择"},
  "aggregate.open": {en:"Edit aggregate references and residuals", "zh-CN":"编辑汇总参考与残余补偿"},
  "aggregate.title": {en:"Aggregate references and residual compensation", "zh-CN":"汇总参考与残余补偿"},
  "aggregate.close": {en:"Close aggregate spectral draft", "zh-CN":"关闭汇总光谱草稿"},
  "aggregate.cleanRequired": {en:"Save or discard configuration changes before opening the aggregate editor.", "zh-CN":"打开汇总编辑器前，请保存或放弃当前配置修改。"},
  "aggregate.help": {en:"Edit the specimen's global reference selections and owned residual contributions. Member-specific reference overrides remain separate. Apply saves this entire draft; Cancel discards it.", "zh-CN":"编辑试样的全局参考选择及所属残余补偿贡献。成员专属的参考覆盖仍独立保留。应用将保存整份草稿，取消则全部放弃。"},
  "aggregate.previewHelp": {en:"This preview shows reference and residual models only. Sample events and plots are recalculated after Apply, according to each member's update mode.", "zh-CN":"这里只预览参考与残余补偿模型。应用后才会根据各成员的更新模式重新计算样本事件与图表。"},
  "aggregate.pairedHelp": {en:"Each source selector updates its paired height and area references together. Residual coefficients remain independent within each family.", "zh-CN":"每个来源选择器会同时更新配对的高度与面积参考。残余补偿系数在各信号类型内独立处理。"},
  "aggregate.fullResidualHelp": {en:"Sources with a saved full residual matrix can edit receivers in both signal families. Other sources keep their family restrictions. Saved diagonal values are read-only; Restore retains them, while Clear resets selected source columns to identity.", "zh-CN":"保存完整残余矩阵的来源可编辑两个信号类型的接收通道，其他来源仍受类型限制。保存的对角值只读；恢复会保留这些值，清除则将所选来源列重置为单位列。"},
  "aggregate.pending": {en:"Updating aggregate draft preview… Editing is paused; Cancel remains available.", "zh-CN":"正在更新汇总草稿预览……编辑暂时停止，仍可取消。"},
  "aggregate.unsaved": {en:"Unsaved aggregate draft. The specimen and its members have not changed.", "zh-CN":"汇总草稿尚未保存，试样及其成员尚未改变。"},
  "aggregate.failureHelp": {en:"The last successful draft is retained. Correct the edit or cancel.", "zh-CN":"已保留上一次成功的草稿。请修正修改或取消。"},
  "aggregate.references": {en:"Global reference selections", "zh-CN":"全局参考选择"},
  "aggregate.globalSelection": {en:"Selected global source", "zh-CN":"所选全局来源"},
  "aggregate.referenceFor": {en:"Aggregate reference for {source}", "zh-CN":"{source} 的汇总参考"},
  "aggregate.residual": {en:"Aggregate residual matrix", "zh-CN":"汇总残余矩阵"},
  "aggregate.matrixHelp": {en:"Rows are source contributions; columns are receivers. Values are percentages. Library source rows are read-only. Changing the displayed family preserves the full matrix.", "zh-CN":"行为来源贡献，列为接收通道，数值为百分比。参考库来源行只读。切换显示的信号类型会保留完整矩阵。"},
  "aggregate.family": {en:"Displayed signal family", "zh-CN":"显示的信号类型"},
  "aggregate.readOnly": {en:"Read-only source", "zh-CN":"只读来源"},
  "aggregate.noFamily": {en:"No numerical outputs in this family.", "zh-CN":"该信号类型没有数值输出。"},
  "aggregate.invalidMatrix": {en:"Keep read-only cells unchanged. Enter finite percentages from −99% to 99% in editable cells; cross-family edits require an eligible full residual source.", "zh-CN":"请保留只读单元格的原值，在可编辑单元格输入 −99% 至 99% 的有限百分比；跨类型编辑需要具备完整残余矩阵的来源。"},
  "aggregate.applyFailed": {en:"The aggregate draft could not be applied. Its changes remain unsaved.", "zh-CN":"无法应用汇总草稿，修改仍未保存。"},
  "aggregate.memberEffects": {en:"Member update preview", "zh-CN":"成员更新预览"},
  "aggregate.updateHelp": {en:"Automatic members receive the new model on Apply. Manual members keep their applied model and receive a pending model for later refresh. Private reference overrides are retained.", "zh-CN":"自动更新成员将在应用时接收新模型。手动更新成员保留已应用模型，并接收可供稍后刷新的待更新模型。专属参考覆盖会保留。"},
  "aggregate.autoEffect": {en:"Update on Apply", "zh-CN":"应用时更新"},
  "aggregate.manualEffect": {en:"Keep applied model; stage update", "zh-CN":"保留已应用模型，暂存更新"},
  "aggregate.modelOutputs": {en:"Outputs kept / applied", "zh-CN":"保留或应用的输出"},
  "aggregate.pendingOutputs": {en:"Pending outputs", "zh-CN":"待更新输出"},
  "specimen.manage": {"en":"Manage spectral specimen","zh-CN":"管理光谱试样"},
  "specimen.open": {
    "en": "Spectral control specimen",
    "zh-CN": "光谱对照试样"
  },
  "specimen.description": {
    "en": "Assemble named source contributions from control members. Each donor supplies its local reference and owned residual columns; applied member models stay separate.",
    "zh-CN": "从对照成员组装具名来源贡献。供体提供本地参考及其所属残余列，成员的已应用模型保持独立。"
  },
  "specimen.select": {
    "en": "Saved specimen",
    "zh-CN": "已保存试样"
  },
  "specimen.new": {
    "en": "New specimen",
    "zh-CN": "新建试样"
  },
  "specimen.name": {
    "en": "Specimen name",
    "zh-CN": "试样名称"
  },
  "specimen.detectors": {
    "en": "Detector order",
    "zh-CN": "检测器顺序"
  },
  "specimen.sources": {
    "en": "Selected source contributions",
    "zh-CN": "所选来源贡献"
  },
  "specimen.source": {
    "en": "Source name",
    "zh-CN": "来源名称"
  },
  "specimen.donor": {
    "en": "Selected donor",
    "zh-CN": "所选供体"
  },
  "specimen.role": {
    "en": "Source role",
    "zh-CN": "来源角色"
  },
  "specimen.dye": {
    "en": "Dye",
    "zh-CN": "染料"
  },
  "specimen.af": {
    "en": "Autofluorescence",
    "zh-CN": "自发荧光"
  },
  "specimen.unstained": {
    "en": "Unstained sample identity",
    "zh-CN": "未染色样本标识"
  },
  "specimen.addSource": {
    "en": "Add source",
    "zh-CN": "添加来源"
  },
  "specimen.removeSource": {
    "en": "Remove source {source}",
    "zh-CN": "移除来源 {source}"
  },
  "specimen.choose": {
    "en": "Select…",
    "zh-CN": "请选择…"
  },
  "specimen.none": {
    "en": "None",
    "zh-CN": "无"
  },
  "specimen.members": {
    "en": "Control members",
    "zh-CN": "对照成员"
  },
  "specimen.memberHelp": {
    "en": "Include each donor as a member and assign its owned source names. Other sources are inherited from the selected donors. Only owned sources can use a member-specific donor override.",
    "zh-CN": "将每个供体加入成员并指定其所属来源名称。其他来源继承所选供体。仅所属来源可指定当前成员专用的替代供体。"
  },
  "specimen.include": {
    "en": "Include {sample}",
    "zh-CN": "加入 {sample}"
  },
  "specimen.own": {
    "en": "Own source",
    "zh-CN": "所属来源"
  },
  "specimen.override": {
    "en": "Member-specific donor",
    "zh-CN": "成员专用供体"
  },
  "specimen.inherit": {
    "en": "Use own local contribution or selected donor",
    "zh-CN": "使用本地所属贡献或所选供体"
  },
  "specimen.automatic": {
    "en": "Apply member updates automatically",
    "zh-CN": "自动应用成员更新"
  },
  "specimen.manualHelp": {
    "en": "When automatic updates are off, new effective models wait for an explicit specimen refresh.",
    "zh-CN": "关闭自动更新时，新的有效模型将等待显式刷新试样后应用。"
  },
  "specimen.activeUnstained": {
    "en": "Active unstained sample",
    "zh-CN": "活动未染色样本"
  },
  "specimen.enabled": {
    "en": "Enabled for this member",
    "zh-CN": "为此成员启用"
  },
  "specimen.backgrounds": {
    "en": "Raw detector backgrounds",
    "zh-CN": "原始检测器背景"
  },
  "specimen.backgroundHelp": {
    "en": "Select existing gates in raw detector coordinates. The active unstained identity chooses the background and relevant autofluorescence source for each member.",
    "zh-CN": "选择原始检测器坐标中的已有门。活动未染色标识为每个成员选择背景及相关自发荧光来源。"
  },
  "specimen.addBackground": {
    "en": "Add background",
    "zh-CN": "添加背景"
  },
  "specimen.sample": {
    "en": "Sample",
    "zh-CN": "样本"
  },
  "specimen.gate": {
    "en": "Population gate",
    "zh-CN": "群体门"
  },
  "specimen.removeBackground": {
    "en": "Remove background {index}",
    "zh-CN": "移除背景 {index}"
  },
  "specimen.solver": {
    "en": "Specimen solver",
    "zh-CN": "试样求解器"
  },
  "specimen.weights": {
    "en": "Fixed detector weights, in detector order",
    "zh-CN": "按检测器顺序排列的固定权重"
  },
  "specimen.eventCustom": {
    "en": "Customize event noise for {detector}",
    "zh-CN": "自定义 {detector} 的事件噪声"
  },
  "specimen.review": {
    "en": "Review configuration",
    "zh-CN": "检查配置"
  },
  "specimen.reviewTitle": {
    "en": "Review specimen changes",
    "zh-CN": "检查试样变更"
  },
  "specimen.reviewHelp": {
    "en": "Applying replaces this specimen configuration and updates eligible member models. Manual members retain their current applied model until refresh. Review source ownership and donor assignments before applying.",
    "zh-CN": "应用将替换此试样配置并更新符合条件的成员模型。手动成员会保留当前已应用模型，直到刷新。应用前请检查来源归属和供体分配。"
  },
  "specimen.apply": {
    "en": "Apply specimen configuration",
    "zh-CN": "应用试样配置"
  },
  "specimen.back": {
    "en": "Back to editing",
    "zh-CN": "返回编辑"
  },
  "specimen.refresh": {
    "en": "Refresh all specimen members",
    "zh-CN": "刷新全部试样成员"
  },
  "specimen.refreshHelp": {
    "en": "Refresh first recalculates pending control reference spectra, then applies the latest effective models to all members, including members with automatic updates off. Automatic update preferences are preserved.",
    "zh-CN": "刷新会先重新计算待更新的对照参考光谱，再将最新有效模型应用于全部成员，包括关闭自动更新的成员。自动更新设置保持不变。"
  },
  "specimen.referenceAttention": {
    "en": "Control reference spectra requiring attention",
    "zh-CN": "需要处理的对照参考光谱"
  },
  "specimen.referencePending": {
    "en": "Reference spectrum needs recalculation",
    "zh-CN": "参考光谱待重新计算"
  },
  "specimen.referenceInvalid": {
    "en": "Reference spectrum is invalid",
    "zh-CN": "参考光谱无效"
  },
  "specimen.remove": {
    "en": "Remove specimen; retain applied models",
    "zh-CN": "移除试样，保留已应用模型"
  },
  "specimen.removeHelp": {
    "en": "Removing the specimen stops aggregation and retains each member’s current applied model.",
    "zh-CN": "移除试样会停止聚合，并保留各成员当前已应用模型。"
  },
  "specimen.saved": {
    "en": "Saved specimen state",
    "zh-CN": "已保存试样状态"
  },
  "specimen.valid": {
    "en": "Valid",
    "zh-CN": "有效"
  },
  "specimen.invalid": {
    "en": "Invalid; last applied model retained",
    "zh-CN": "无效；保留最后应用的模型"
  },
  "specimen.pending": {
    "en": "Updates pending",
    "zh-CN": "有待应用更新"
  },
  "specimen.current": {
    "en": "Applied model is current",
    "zh-CN": "已应用模型为最新"
  },
  "specimen.local": {
    "en": "Local source model",
    "zh-CN": "本地来源模型"
  },
  "specimen.localHelp": {
    "en": "This editor changes this control’s local source contribution. Its applied model is assembled separately by the specimen.",
    "zh-CN": "此编辑器修改当前对照的本地来源贡献。其已应用模型由试样独立组装。"
  },
  "specimen.localEmpty": {
    "en": "This member has no local source model. Create a local reference only if it owns a source.",
    "zh-CN": "此成员没有本地来源模型。仅在其拥有来源时创建本地参考。"
  },
  "specimen.residualOwned": {
    "en": "Only residual source rows owned by this member can be edited. Other rows come from specimen donors.",
    "zh-CN": "仅可编辑当前成员所属的残余来源行。其他行来自试样供体。"
  },
  "specimen.residualNoOwn": {
    "en": "This member owns no residual source rows. Edit the selected donor or specimen configuration.",
    "zh-CN": "此成员没有所属残余来源行。请编辑所选供体或试样配置。"
  },
  "specimen.workspace": {
    "en": "Spectral specimen state for {sample}",
    "zh-CN": "{sample} 的光谱试样状态"
  },
  "specimen.memberBadge": {
    "en": "Spectral member: {name}",
    "zh-CN": "光谱成员：{name}"
  },
  "specimen.draftInvalid": {
    "en": "Provide a name, detector channels, unique sources with owned member donors, and valid background gates. The detector count must cover the selected sources.",
    "zh-CN": "请填写名称、检测通道、具有所属成员供体的唯一来源及有效背景门。检测器数量须覆盖所选来源数。"
  },
  "specimen.failed": {
    "en": "The specimen operation did not complete. Review the reported error.",
    "zh-CN": "试样操作未完成，请检查错误信息。"
  },
  "specimen.summary": {
    "en": "{sources} sources · {members} members · {manual} manual members",
    "zh-CN": "{sources} 个来源 · {members} 个成员 · {manual} 个手动成员"
  },
  "specimen.localAvailable": {
    "en": "Local contribution available",
    "zh-CN": "本地贡献可用"
  },
  "specimen.localAbsent": {
    "en": "No local contribution",
    "zh-CN": "无本地贡献"
  },
  "specimen.applied": {
    "en": "Applied output sources",
    "zh-CN": "已应用输出来源"
  },
  "specimen.pendingModel": {
    "en": "Pending output sources",
    "zh-CN": "待应用输出来源"
  },
  "specimen.ownFor": {
    "en": "Own {source} for {sample}",
    "zh-CN": "为 {sample} 指定所属来源 {source}"
  },
  "specimen.enableFor": {
    "en": "Enable {source} for {sample}",
    "zh-CN": "为 {sample} 启用 {source}"
  },
  "specimen.overrideFor": {
    "en": "Donor override for {source} in {sample}",
    "zh-CN": "{sample} 的 {source} 替代供体"
  },
  "specimen.autoFor": {
    "en": "Automatically update {sample}",
    "zh-CN": "自动更新 {sample}"
  },
  "specimen.unstainedFor": {
    "en": "Active unstained sample for {sample}",
    "zh-CN": "{sample} 的活动未染色样本"
  }
,
"specimen.effectiveSources":{"en": "Selected source → donor", "zh-CN": "所选来源 → 供体"},
"specimen.updateMode":{"en": "Update mode", "zh-CN": "更新模式"},
"specimen.manual":{"en": "Manual; retain applied until refresh", "zh-CN": "手动；保留已应用模型直到刷新"},
"specimen.automaticMode":{"en": "Automatic", "zh-CN": "自动"},
"specimen.noActiveSource":{"en": "No active source; this member will be invalid", "zh-CN": "没有活动来源；此成员将无效"},
"specimen.reviewResolved":{"en": "Resolved member contributions", "zh-CN": "解析后的成员贡献"}
} as const;
