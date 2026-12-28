export const nativeSourceMessages = {
  "nativeSources.diagnostic.localValidationUnavailable": {"en":"Native source change requires local reference validation; the complete native local matrix and parameter context is not yet available","zh-CN":"更改原生来源需要验证本地参考谱；完整的原生本地矩阵与参数上下文尚不可用"},
  "nativeSources.diagnostic.localValidationSelfIds": {"en":"Native local validation participation is unknown because this project lacks raw self-source IDs; restore the original NCF or explicitly set self sources","zh-CN":"此项目缺少原始自身来源 ID，无法确定哪些对照需要参与原生本地验证；请恢复原始 NCF 或显式设置自身来源"},
  "nativeSources.diagnostic.localValidationRegistry": {"en":"Native local validation participation requires the original source registry","zh-CN":"确定哪些对照参与原生本地验证需要原始来源注册表"},
  "nativeSources.referenceRecalculationPending": {"en":"Reference recalculation pending","zh-CN":"参考谱待重新计算"},
  "nativeSources.referenceValidationPending": {"en":"Reference validation pending","zh-CN":"参考谱待验证"},
  "nativeSources.eventUnmixingPending": {"en":"Event unmixing pending","zh-CN":"事件数据待解混"},
  "nativeSources.referenceChangeParameters": {"en":"Reference changes awaiting consumption: {parameters}","zh-CN":"等待处理的参考谱变更参数：{parameters}"},
  "nativeSources.diagnostic.afAcceptedMissing": {"en": "Native AF accepted residual matrix is missing", "zh-CN": "原生 AF 已接受残余矩阵缺失"},
  "nativeSources.diagnostic.afAcceptedCoverage": {"en": "Native AF accepted residual must cover accepted and owned source axes", "zh-CN": "原生 AF 已接受残余矩阵必须覆盖已接受及所属来源轴"},
  "nativeSources.diagnostic.afAcceptedProfile": {"en": "Native full accepted residual requires an AF profile", "zh-CN": "原生完整已接受残余矩阵需要 AF 配置"},
  "nativeSources.diagnostic.afVisibilitySeparate": {"en": "Independent AF parameter visibility requires separate live UI state; numerical disabling was not changed", "zh-CN": "独立的 AF 参数可见性需要单独的实时界面状态；数值禁用设置未更改"},
  "nativeSources.diagnostic.afOwnerDisagrees": {"en": "AF positive binding and saved fluorochrome owner disagree", "zh-CN": "AF 阳性群体绑定与保存的荧光染料归属不一致"},
  "nativeSources.diagnostic.afPopulationAcquired": {"en": "AF population must bind an acquired unstained sample", "zh-CN": "AF 群体必须绑定已有采集事件的未染样本"},
  "nativeSources.diagnostic.afRequiresAllDyes": {"en": "Native acquired AF restoration requires all-dyes control samples", "zh-CN": "原生已采集 AF 恢复需要采用全部染料组合的对照样本"},
  "nativeSources.diagnostic.afMissingAcquired": {"en": "Unstained setup has no acquired sample", "zh-CN": "未染设置中没有已采集样本"},
  "nativeSources.afInventory": {"en": "Unstained controls and AF ownership", "zh-CN": "未染对照与 AF 归属"},
  "nativeSources.afInventoryHelp": {"en": "Each AF parameter belongs to its positive-population sample. A negative population does not grant residual ownership. Source identities and population bindings are read-only here.", "zh-CN": "每个 AF 参数归属于其阳性群体样本。阴性群体不赋予残余列所有权。此处的来源身份与群体绑定为只读。"},
  "nativeSources.afOwners": {"en": "Unstained control ownership", "zh-CN": "未染对照归属"},
  "nativeSources.afIdentity": {"en": "Unstained identity", "zh-CN": "未染身份"},
  "nativeSources.afSample": {"en": "Sample", "zh-CN": "样本"},
  "nativeSources.afPublication": {"en": "Shared source selection", "zh-CN": "共享来源选择"},
  "nativeSources.afSelected": {"en": "Selected", "zh-CN": "已选中"},
  "nativeSources.afUnselected": {"en": "Not selected", "zh-CN": "未选中"},
  "nativeSources.afOwned": {"en": "Owned AF parameters", "zh-CN": "所属 AF 参数"},
  "nativeSources.afNoOwned": {"en": "None — background only", "zh-CN": "无 — 仅背景"},
  "nativeSources.afBindings": {"en": "AF population bindings", "zh-CN": "AF 群体绑定"},
  "nativeSources.afTag": {"en": "AF tag", "zh-CN": "AF 标签"},
  "nativeSources.afPositive": {"en": "Positive sample / population", "zh-CN": "阳性样本 / 群体"},
  "nativeSources.afNegative": {"en": "Negative sample / population", "zh-CN": "阴性样本 / 群体"},
  "nativeSources.afNoNegative": {"en": "No negative population", "zh-CN": "无阴性群体"},
  "nativeSources.afBackgroundSetting": {"en": "Background generation in saved setup", "zh-CN": "保存设置中的背景生成"},
  "nativeSources.afEnabled": {"en": "Enabled", "zh-CN": "已启用"},
  "nativeSources.afDisabled": {"en": "Disabled", "zh-CN": "已禁用"},
  "nativeSources.afBackgroundHelp": {"en": "Saved backgrounds can still be used when generation is disabled. Enabled AF from the active unstained control suppresses its corresponding background.", "zh-CN": "关闭背景生成后，已保存的背景仍可能参与计算。当前未染对照的已启用 AF 会抑制对应背景的扣除。"},
  "nativeSources.afControlHelp": {"en": "Review the unstained identity and AF populations for {sample} in {specimen}. Edit its permitted AF residual columns below. Applying changes may update shared references and other members; preview the affected samples first.", "zh-CN": "查看 {sample} 在 {specimen} 中的未染身份与 AF 群体。可在下方编辑获准的 AF 残余列。应用更改可能更新共享参考及其他成员；请先预览受影响的样本。"},
  "nativeSources.afOwnedHelp": {"en": "Owned AF parameters: {names}. Only residual columns permitted by the preview can be edited.", "zh-CN": "所属 AF 参数：{names}。仅可编辑预览允许的残余列。"},
  "nativeSources.afBackgroundOnly": {"en": "This unstained control has no owned AF parameters. Its residual matrix is read-only.", "zh-CN": "此未染对照没有所属 AF 参数，残余矩阵为只读。"},
  "nativeSources.diagnostic.afProfile": {"en": "Native AF profile requires complete, consistent acquired unstained ownership", "zh-CN": "原生 AF 配置需要完整且一致的已采集未染对照归属"},
  "nativeSources.diagnostic.afActiveOwner": {"en": "Native active unstained owner is missing", "zh-CN": "原生当前未染归属缺失"},
  "nativeSources.diagnostic.afRecipientCalibration": {"en": "Native background recipient calibration is missing", "zh-CN": "原生背景接收样本校准缺失"},
  "nativeSources.diagnostic.afDetectorLayout": {"en": "Native background detector layout is missing", "zh-CN": "原生背景探测器布局缺失"},
  "nativeSources.diagnostic.afLibraryMigration": {"en":"Native unstained library operations require identity migration support","zh-CN":"原生未染参考库操作需要身份迁移支持"},
  "nativeSources.diagnostic.afDuplicateBackground": {"en":"Native background identity is duplicated","zh-CN":"原生背景身份重复"},
  "nativeSources.diagnostic.afBackgroundValues": {"en":"Native saved background values are unavailable","zh-CN":"原生已保存背景数值不可用"},
  "nativeSources.diagnostic.afBackgroundDimensions": {"en":"Native saved background dimensions are invalid","zh-CN":"原生已保存背景维度无效"},
  "nativeSources.diagnostic.afVersion": {"en":"Native AF ownership requires project version 59","zh-CN":"原生 AF 归属需要项目版本 59"},
  "nativeSources.diagnostic.afNoPicker": {"en":"Native unstained controls do not expose main or self source choices","zh-CN":"原生未染对照不提供主来源或自身来源选择"},
  "nativeSources.diagnostic.afSourceMetadata": {"en":"Native unstained source metadata is missing","zh-CN":"原生未染来源元数据缺失"},
  "nativeSources.diagnostic.afSourceLayout": {"en":"Native unstained source detector layout differs","zh-CN":"原生未染来源的探测器布局不一致"},
  "nativeSources.diagnostic.afDisplaySource": {"en":"Native unstained display source is missing","zh-CN":"原生未染显示来源缺失"},
  "nativeSources.diagnostic.afControlAdmission": {"en":"Native unstained dialog requires an acquired all-dyes control with an accepted model and owned AF references","zh-CN":"原生未染窗口需要已有采集事件、采用全部染料组合并具有已应用模型及所属 AF 参考的对照"},
  "nativeSources.overlayCompare": {"en": "Compare reference sources", "zh-CN": "比较参考来源"},
  "nativeSources.overlayHelp": {"en": "Solid curves show the displayed reference; dashed curves show alternate sources. Curve visibility does not change the coefficient table or the draft.", "zh-CN": "实线显示当前参考谱，虚线显示替代来源。曲线可见性不会改变系数表或草稿。"},
  "nativeSources.overlayDyes": {"en": "Reference curve visibility", "zh-CN": "参考曲线可见性"},
  "nativeSources.overlayDye": {"en": "Show reference {dye}", "zh-CN": "显示参考 {dye}"},
  "nativeSources.overlayShowAll": {"en": "Show all reference dyes", "zh-CN": "显示所有参考染料"},
  "nativeSources.overlayHideAll": {"en": "Hide all reference dyes", "zh-CN": "隐藏所有参考染料"},
  "nativeSources.overlayShow": {"en": "Show {source} from {label}", "zh-CN": "显示 {source}，来源 {label}"},
  "nativeSources.overlaySeries": {"en": "Reference curve: {source} from {label}", "zh-CN": "参考曲线：{source}，来源 {label}"},
  "nativeSources.overlayPrimary": {"en": "Displayed reference (solid)", "zh-CN": "当前参考谱（实线）"},
  "nativeSources.overlayAlternate": {"en": "Alternate source (dashed)", "zh-CN": "替代来源（虚线）"},
  "nativeSources.overlayUnavailable": {"en": "Source comparison unavailable", "zh-CN": "来源比较不可用"},
  "nativeSources.overlayInvalid": {"en": "The alternate reference preview has invalid identities or display coefficients.", "zh-CN": "替代参考预览的标识或显示系数无效。"},
  "nativeSources.diagnostic.overlayContext": {"en": "Alternate reference source context is unavailable", "zh-CN": "替代参考来源的上下文不可用"},
  "nativeSources.diagnostic.overlayLayout": {"en": "Alternate reference curves require a physical detector layout", "zh-CN": "替代参考曲线需要物理探测器布局"},
  "nativeSources.diagnostic.overlayLabels": {"en": "Alternate reference source labels are ambiguous", "zh-CN": "替代参考来源标签存在歧义"},
  "nativeSources.diagnostic.overlayValues": {"en": "Alternate reference source values are unavailable", "zh-CN": "替代参考来源数值不可用"},
  "nativeSources.diagnostic.overlayProjection": {"en": "Alternate reference source could not be projected", "zh-CN": "无法投影替代参考来源"},
  "nativeSources.diagnostic.referenceValues": {"en":"Saved reference source values are unavailable","zh-CN":"已保存的参考谱来源数值不可用"},
  "nativeSources.diagnostic.referenceLayout": {"en":"Temporary reference display requires an accepted physical detector layout","zh-CN":"临时参考谱显示需要已应用的物理检测器布局"},
  "nativeSources.diagnostic.referenceMetadata": {"en":"Native reference metadata are unavailable","zh-CN":"原生参考谱元数据不可用"},
  "nativeSources.diagnostic.referenceSample": {"en":"Accepted sample reference spectra are unavailable","zh-CN":"已应用的样本参考谱不可用"},
  "nativeSources.diagnostic.referenceOwner": {"en":"Saved owner reference spectra are unavailable","zh-CN":"已保存的试样参考谱不可用"},
  "nativeSources.inspectReferences": {"en":"Inspect reference spectra","zh-CN":"查看参考谱"},
  "nativeSources.referenceRegion": {"en":"Reference spectrum inspection","zh-CN":"参考谱查看"},
  "nativeSources.referenceTable": {"en":"Reference coefficients (%)","zh-CN":"参考系数（%）"},
  "nativeSources.referenceCell": {"en":"Reference {source} at {detector} (%)","zh-CN":"参考 {source} 在 {detector} 的系数（%）"},
  "nativeSources.referenceCurve": {"en":"Reference spectra (%)","zh-CN":"参考谱（%）"},
  "nativeSources.referenceHeight": {"en":"Reference Height","zh-CN":"参考谱 Height（H）"},
  "nativeSources.referenceArea": {"en":"Reference Area","zh-CN":"参考谱 Area（A）"},
  "nativeSources.referenceFamily": {"en":"Reference pulse family","zh-CN":"参考谱脉冲家族"},
  "nativeSources.referenceMethod": {"en":"Reference unmixing method","zh-CN":"参考谱解混方法"},
  "nativeSources.referenceBasis.accepted_owner": {"en":"Accepted specimen reference","zh-CN":"已应用的试样参考谱"},
  "nativeSources.referenceBasis.accepted_sample": {"en":"Accepted control reference","zh-CN":"已应用的对照参考谱"},
  "nativeSources.referenceBasis.temporary_sources": {"en":"Temporary source reference","zh-CN":"临时来源参考谱"},
  "nativeSources.referenceHelp": {"en":"Read-only display coefficients, shown as percentages in reference-layout detector order. Negative spectrum values are clipped by the reference preview. Viewing a family does not change the draft.","zh-CN":"只读显示系数以百分比呈现，探测器保留参考布局顺序。参考预览已截断负谱值。切换查看家族不会改变草稿。"},
  "nativeSources.referenceUnavailable": {"en":"Reference spectra unavailable","zh-CN":"参考谱不可用"},
  "nativeSources.referenceInvalid": {"en":"The reference preview has invalid dimensions or display coefficients.","zh-CN":"参考预览的维度或显示系数无效。"},
  "nativeSources.referenceEmpty": {"en":"No reference sources and detectors are available in this pulse family.","zh-CN":"此脉冲家族没有可用的参考来源与探测器。"},
  "nativeSources.referenceLoading": {"en":"Reference spectra will appear after the draft preview loads.","zh-CN":"草稿预览加载后将显示参考谱。"},
  "nativeSources.referenceUpdating": {"en":"Updating the draft; showing the last completed reference preview.","zh-CN":"正在更新草稿；当前显示最近完成的参考预览。"},
  "nativeSources.height": {"en":"Height","zh-CN":"Height（H）"},
  "nativeSources.area": {"en":"Area","zh-CN":"Area（A）"},
  "nativeSources.clipboardHelp": {"en":"Copy percentage TSV with headers; Shift-click selects a range. Paste starts at the focused cell and attempts editable cells in row order, skipping invalid, diagonal and read-only entries. Ctrl/Cmd+C and Ctrl/Cmd+V are supported.","zh-CN":"复制带表头的百分比 TSV；Shift 单击可选择范围。粘贴从焦点单元格开始，按行顺序尝试可编辑单元格，跳过无效、对角及只读项。支持 Ctrl/Cmd+C 和 Ctrl/Cmd+V。"},
  "nativeSources.diagnostic.residual0": {"en": "Native control state is missing", "zh-CN": "原生对照状态缺失"},
  "nativeSources.diagnostic.residual1": {"en": "Native local model is missing", "zh-CN": "原生本地模型缺失"},
  "nativeSources.diagnostic.residual2": {"en": "Residual coefficient must be finite and between -1 and 1", "zh-CN": "残余系数必须为 −1 至 1 之间的有限数值"},
  "nativeSources.diagnostic.residual3": {"en": "Residual diagonal cells are read-only", "zh-CN": "残余对角单元格为只读"},
  "nativeSources.diagnostic.residual4": {"en": "Residual cell editing requires one height or area family", "zh-CN": "残余单元格编辑要求来源和接收参数属于同一 Height 或 Area 家族"},
  "nativeSources.diagnostic.residual5": {"en": "Residual cell is outside the current dialog output domain", "zh-CN": "残余单元格超出当前窗口的输出参数范围"},
  "nativeSources.diagnostic.residual6": {"en": "Residual source is read-only for the current source selection", "zh-CN": "当前来源选择下，此残余来源为只读"},
  "nativeSources.diagnostic.residual7": {"en": "Residual cell output is missing from the draft", "zh-CN": "草稿中缺少该残余单元格的输出参数"},
  "nativeSources.diagnostic.residual8": {"en": "Residual edit would make the matrix singular; previous value retained", "zh-CN": "残余编辑会使矩阵奇异，已保留此前数值"},
  "nativeSources.diagnostic.residual9": {"en": "Residual reset would make the matrix singular; previous matrix retained", "zh-CN": "残余重置会使矩阵奇异，已保留此前矩阵"},
  "nativeSources.diagnostic.residual10": {"en": "Residual paste supports at most 4096 cells", "zh-CN": "残余粘贴最多支持 4096 个单元格"},

  "nativeSources.residual": {"en":"Residual matrix","zh-CN":"残余矩阵"},
  "nativeSources.residualHelp": {"en":"Rows are sources and columns are receivers. Confirm percentages from −100 to 100. Source changes can replace residual columns and change edit permissions. Clear and Restore affect the current source family, including its hidden receiver coefficients.","zh-CN":"行为来源，列为接收参数。确认的百分比须在 −100 至 100 之间。来源更改可能替换残余列并改变编辑权限。清除和恢复作用于当前来源家族，包括其隐藏接收参数的系数。"},
  "nativeSources.pulse": {"en":"Residual pulse family","zh-CN":"残余脉冲家族"},
  "nativeSources.clear": {"en":"Clear residual","zh-CN":"清除残余"},
  "nativeSources.restore": {"en":"Restore residual","zh-CN":"恢复残余"},
  "nativeSources.cell": {"en":"Residual {source} to {receiver} (%)","zh-CN":"残余 {source} 至 {receiver}（%）"},
  "nativeSources.loading": {"en":"Loading the private matrix draft…","zh-CN":"正在加载私有矩阵草稿…"},
  "nativeSources.previewNeeded": {"en":"Preview changes to load or retry the matrix draft.","zh-CN":"请点击预览更改以加载或重试矩阵草稿。"},
  "nativeSources.reviewRequired": {"en":"The draft has changed. Preview changes before applying.","zh-CN":"草稿已更改，请先预览更改再应用。"},
  "nativeSources.pasteSkipped": {"en":"No editable cells with valid percentages were found in the pasted text.","zh-CN":"粘贴文本中没有可编辑且百分比有效的单元格。"},
  "nativeSources.pasteLimit": {"en":"A paste may contain at most 4096 editable cells.","zh-CN":"一次粘贴最多可包含 4096 个可编辑单元格。"},
  "nativeSources.cancelled": {"en":"The source and residual draft was cancelled.","zh-CN":"来源与残余草稿已取消。"},
  "nativeSources.diagnostic.controlBackground": {"en":"Native control dialog requires dye-only models without effective backgrounds or unstained sources","zh-CN":"原生对照来源窗口仅支持不含有效背景或未染来源的纯染料模型"},
  "nativeSources.diagnostic.control0": {"en": "Individual source choices may change only the target control's self source", "zh-CN": "个体来源选择只能更改目标对照自身的来源"},
  "nativeSources.diagnostic.control1": {"en": "Individual source choices require multiple candidates for the target control's own dye", "zh-CN": "个体来源选择要求目标对照所属染料具有多个候选来源"},
  "nativeSources.diagnostic.control2": {"en": "Native control dialog library row is missing", "zh-CN": "原生对照来源窗口中的库条目缺失"},
  "nativeSources.diagnostic.control3": {"en": "Native control dialog requires a control or library row", "zh-CN": "原生对照来源窗口需要对照或库条目"},
  "nativeSources.diagnostic.control4": {"en": "Native control dialog requires an accepted spectral model", "zh-CN": "原生对照来源窗口需要已应用的光谱模型"},
  "nativeSources.diagnostic.control5": {"en": "Native control dialog requires an acquired single-stain control with all-dyes assembly and independent accepted/local models", "zh-CN": "原生对照来源窗口需要已有采集事件、采用全部染料组合并具有独立已应用模型及本地模型的单染对照"},
  "nativeSources.diagnostic.control6": {"en": "Native control dialog requires the complete original source registry", "zh-CN": "原生对照来源窗口需要完整的原始来源记录"},
  "nativeSources.diagnostic.control7": {"en": "Native control dialog sample is missing", "zh-CN": "原生对照来源窗口的样本缺失"},
  "nativeSources.diagnostic.control8": {"en": "Native control dialog sample is outside the specimen", "zh-CN": "原生对照来源窗口的样本不属于此试样"},
  "nativeSources.diagnostic.control9": {"en": "Native control dialog target is not a native single-stain control", "zh-CN": "原生对照来源窗口的目标不是原生单染对照"},
  "nativeSources.diagnostic.control10": {"en": "Native self donor state is missing", "zh-CN": "原生自身参考供体状态缺失"},

  "nativeSources.controlEntry": {"en":"Select reference sources for {sample}","zh-CN":"选择 {sample} 的参考来源"},
  "nativeSources.controlButton": {"en":"Reference sources","zh-CN":"参考来源"},
  "nativeSources.controlTitle": {"en":"Reference sources for {sample}","zh-CN":"{sample} 的参考来源"},
  "nativeSources.controlApply": {"en":"Apply control source changes","zh-CN":"应用对照来源更改"},
  "nativeSources.controlHelp": {"en":"Choose sources for {sample} in {specimen}. Main source changes are limited to this control’s dye and update the shared selection. Its own reference can be chosen below. Applying either choice rebuilds the specimen and may update other members; preview the affected samples first.","zh-CN":"为 {sample} 选择 {specimen} 中的来源。主来源只能更改此对照所属的染料，并会更新共享选择。下方可选择此对照自身使用的参考。应用任一选择都会重建试样，并可能更新其他成员；请先预览受影响的样本。"},
  "nativeSources.affected": {"en":"Affected samples: {names}","zh-CN":"受影响的样本：{names}"},
  "nativeSources.scopeMismatch": {"en":"The preview belongs to a different source selection. Close and reopen this dialog.","zh-CN":"预览属于另一个来源选择，请关闭并重新打开此窗口。"},
  "nativeSources.title": {
    "en": "Select reference sources",
    "zh-CN": "选择参考来源"
  },
  "nativeSources.help": {
    "en": "Choose main sources for each dye. Height and area are changed together. Clearing one source selects the other source names for that dye; more than one source may remain checked. Preview the result before applying.",
    "zh-CN": "为每种染料选择主来源，Height 与 Area 将一起更改。取消某个来源会选中该染料的其他来源名称，因此可同时勾选多个来源。请先预览再应用。"
  },
  "nativeSources.generalReviewHelp": {
    "en": "Review the resolved sources below. Changing a main donor updates height and area together and rebuilds the shared model. Manual controls may need an explicit unmix refresh before derived events are available.",
    "zh-CN": "请检查下方解析后的来源。更改主供体会同时更新 Height 与 Area，并重建共享模型。手动更新的对照可能需要明确刷新解混，派生事件才会重新可用。"
  },
  "nativeSources.main": {
    "en": "Main source",
    "zh-CN": "主来源"
  },
  "nativeSources.dye": {
    "en": "Dye",
    "zh-CN": "染料"
  },
  "nativeSources.source": {
    "en": "Source",
    "zh-CN": "来源"
  },
  "nativeSources.control": {
    "en": "Control",
    "zh-CN": "对照"
  },
  "nativeSources.library": {
    "en": "Library",
    "zh-CN": "库"
  },
  "nativeSources.mainLabel": {
    "en": "Main source for {dye}: {source}",
    "zh-CN": "{dye} 的主来源：{source}"
  },
  "nativeSources.self": {
    "en": "Control-specific sources",
    "zh-CN": "对照专用来源"
  },
  "nativeSources.selfHelp": {
    "en": "Choose which reference each control uses for its own dye. This does not select the main source.",
    "zh-CN": "为每个对照选择其自身染料使用的参考，此操作不改变主来源选择。"
  },
  "nativeSources.selfLabel": {
    "en": "Source for {sample}: {dye}",
    "zh-CN": "{sample} 的来源：{dye}"
  },
  "nativeSources.mixed": {
    "en": "Different selections by parameter",
    "zh-CN": "各参数的选择不同"
  },
  "nativeSources.review": {
    "en": "Previewed changes",
    "zh-CN": "预览结果"
  },
  "nativeSources.outputs": {
    "en": "Resulting outputs: {names}",
    "zh-CN": "更改后的输出：{names}"
  },
  "nativeSources.removed": {
    "en": "Removed outputs: {names}",
    "zh-CN": "移除的输出：{names}"
  },
  "nativeSources.pending": {
    "en": "Samples awaiting manual update: {names}",
    "zh-CN": "等待手动更新的样本：{names}"
  },
  "nativeSources.cancel": {
    "en": "Cancel",
    "zh-CN": "取消"
  },
  "nativeSources.close": {
    "en": "Close",
    "zh-CN": "关闭"
  },
  "nativeSources.preview": {
    "en": "Preview changes",
    "zh-CN": "预览更改"
  },
  "nativeSources.apply": {
    "en": "Apply sources",
    "zh-CN": "应用来源"
  },
  "nativeSources.failed": {
    "en": "Source changes could not be applied. Your choices are retained.",
    "zh-CN": "无法应用来源更改，已保留您的选择。"
  },
  "nativeSources.selected": {
    "en": "Selected main source — {dye}: {source}",
    "zh-CN": "选中的主来源 — {dye}：{source}"
  },
  "nativeSources.diagnostic.pulseConflict": {
    "en": "Native H/A source choices disagree for the same dye",
    "zh-CN": "同一染料的原生 H/A 主来源选择不一致"
  },
  "nativeSources.diagnostic.0": {
    "en": "Native source Apply requires one to 512 operations",
    "zh-CN": "应用原生来源需要 1 至 512 项操作"
  },
  "nativeSources.diagnostic.1": {
    "en": "Native source preview is stale; preview the changes again",
    "zh-CN": "原生来源预览已过期，请重新预览更改"
  },
  "nativeSources.diagnostic.2": {
    "en": "Native source configuration changed; reopen the source dialog",
    "zh-CN": "原生来源配置已更改，请重新打开来源对话框"
  },
  "nativeSources.diagnostic.3": {
    "en": "Native source dialog requires the complete original source registry",
    "zh-CN": "原生来源对话框需要完整的原始来源注册表"
  },
  "nativeSources.diagnostic.4": {
    "en": "Native source actions require a control or library row",
    "zh-CN": "原生来源操作需要选择对照或库条目"
  },
  "nativeSources.diagnostic.5": {
    "en": "Native source action refers to an unknown source row",
    "zh-CN": "原生来源操作引用了未知来源条目"
  },
  "nativeSources.diagnostic.6": {
    "en": "Native source dialog control has no specimen member",
    "zh-CN": "原生来源对话框中的对照没有对应的试样成员"
  },
  "nativeSources.diagnostic.7": {
    "en": "Native self source belongs to another dye",
    "zh-CN": "原生对照专用来源属于另一种染料"
  },
  "nativeSources.diagnostic.8": {
    "en": "Native H/A self source choices disagree for the same dye",
    "zh-CN": "同一染料的原生 H/A 对照专用来源选择不一致"
  },
  "nativeSources.diagnostic.9": {
    "en": "Native self control lacks its saved output identity",
    "zh-CN": "原生专用对照缺少保存的输出标识"
  },
  "nativeSources.diagnostic.10": {
    "en": "Native self library lacks its saved pulse identity",
    "zh-CN": "原生专用库条目缺少保存的脉冲标识"
  },
  "nativeSources.diagnostic.11": {
    "en": "Native self-source action refers to an unknown control",
    "zh-CN": "原生对照专用来源操作引用了未知对照"
  },
  "nativeSources.diagnostic.12": {
    "en": "Native self-source dialog row is absent",
    "zh-CN": "缺少原生对照专用来源条目"
  },
  "nativeSources.diagnostic.13": {
    "en": "Native self-source event requires a control VM",
    "zh-CN": "原生对照专用来源操作需要对照条目"
  },
  "nativeSources.diagnostic.14": {
    "en": "Native control VM is missing during self-source publication",
    "zh-CN": "发布专用来源时缺少原生对照条目"
  },
  "nativeSources.diagnostic.15": {
    "en": "Native self-source member is absent",
    "zh-CN": "缺少原生对照专用来源成员"
  },
  "nativeSources.diagnostic.16": {
    "en": "Native source Apply requires between 1 and 1024 ordered actions",
    "zh-CN": "应用原生来源需要 1 至 1024 项有序操作"
  },
  "nativeSources.diagnostic.17": {
    "en": "Source-dialog Apply requires a native spectral specimen",
    "zh-CN": "来源对话框的应用操作需要原生光谱试样"
  },
  "nativeSources.diagnostic.18": {
    "en": "Native source Apply requires original acquisition context",
    "zh-CN": "应用原生来源需要原始采集上下文"
  },
  "nativeSources.diagnostic.19": {
    "en": "Native source Apply requires a complete source-dialog registry; this imported source has unresolved rows or identities",
    "zh-CN": "应用原生来源需要完整的来源注册表；此导入来源存在未解析的条目或标识"
  },
  "nativeSources.diagnostic.20": {
    "en": "Native source dialog has no control sample",
    "zh-CN": "原生来源对话框没有对照样本"
  },
  "nativeSources.diagnostic.21": {
    "en": "Native source dialog control sample is missing",
    "zh-CN": "原生来源对话框缺少对照样本"
  },
  "nativeSources.diagnostic.22": {
    "en": "Native source dialog owner model is unavailable",
    "zh-CN": "原生来源对话框的所属试样模型不可用"
  },
  "nativeSources.diagnostic.23": {
    "en": "Native source dialog control row is missing",
    "zh-CN": "原生来源对话框缺少对照条目"
  },
  "nativeSources.diagnostic.24": {
    "en": "Native source dialog library row is missing",
    "zh-CN": "原生来源对话框缺少库条目"
  },
  "nativeSources.diagnostic.25": {
    "en": "Native source dialog requires a control or library row",
    "zh-CN": "原生来源对话框需要对照或库条目"
  },
  "nativeSources.diagnostic.26": {
    "en": "Native source dialog control state is missing",
    "zh-CN": "原生来源对话框缺少对照状态"
  },
  "nativeSources.diagnostic.27": {
    "en": "Invalid native owner residual matrix",
    "zh-CN": "原生所属试样的残余矩阵无效"
  },
  "nativeSources.diagnostic.28": {
    "en": "Native owner residual state requires project version 58",
    "zh-CN": "原生所属试样的残余状态需要项目版本 58"
  }
};
