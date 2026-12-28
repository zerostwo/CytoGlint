const zh:Record<string,string>={
  'Duplicate native library identities':'原生参考库存在重复身份',
  'Native import compatibility report does not match requested references':'原生导入兼容性报告与请求的参考不一致',
  'Duplicate native import instance identity':'原生导入实例身份重复',
  'Some staged references are no longer available for import':'部分暂存参考已无法导入',
  'Confirm the gain difference before continuing':'继续前请确认增益差异',
  'The target changed. Close and reopen Import from Library':'目标已改变，请关闭并重新打开“从参考库导入”',
  'The parent editor is busy. Retry after the current operation finishes':'上级编辑器正在处理操作，请等待完成后重试',
  'The parent residual matrix has invalid pending values':'上级残余矩阵存在无效的待处理数值',
  'The parent editor changed before the import preview completed':'导入预览完成前，上级编辑器已发生改变',
  "Native library import unavailable: acquisition import context was not captured":"无法从原生参考库导入：未保存采集时的导入上下文",
  "Invalid native import acquisition authority":"原生导入的采集来源依据无效",
  "Invalid native import preparation authority":"原生导入的准备依据无效",
  "Native import authority exceeds size limit":"原生导入的来源依据超出大小限制",
  "Missing NCF acquisition source binding":"缺少 NCF 采集来源绑定",
  "Native import requires the sample's own acquisition context":"原生导入需要该样本自身的采集上下文",
  "Native import authority disagrees with acquisition source binding":"原生导入的来源依据与采集来源绑定不一致",
  "Missing effective acquisition import evidence":"缺少有效的采集导入依据",
  "Native import predicates differ from acquisition source evidence":"原生导入的兼容条件与采集来源依据不一致",
  "Native import compatibility gains differ from acquisition":"原生导入的兼容增益与采集时不一致",
  "Native import hardware gain mode differs from acquisition":"原生导入的硬件增益模式与采集时不一致",
  "Native import laser powers differ from acquisition":"原生导入的激光功率与采集时不一致",
  "Native import permission differs from acquisition":"原生导入的许可条件与采集时不一致",
  "Native import enabled names differ from acquisition configuration":"原生导入的启用通道与采集配置不一致",
  "Native import preparation differs from acquired calibration":"原生导入的准备参数与采集校准不一致",
  "Native import layout differs from acquired parameters":"原生导入的通道布局与采集参数不一致",
  "Native library record exceeds size limit":"原生参考库记录超出大小限制",
  "Native library preflight exceeds record limit":"原生参考库兼容性检查超出记录数量限制",
  "Native import record exceeds the archive size limit":"原生导入记录超出档案大小限制",
  "Native import instance identity is invalid or duplicated":"原生导入实例身份无效或重复",
  "Native imported AF parameter is unavailable":"原生导入的自发荧光参数不可用",
  "Native imported output collides with another declaration":"原生导入的输出与现有声明冲突",
  "Native source import requires complete copied setup inventory":"原生来源导入需要完整的已复制参考清单",
  "Native source import requires a bounded nonempty batch":"原生来源导入至少需要一个参考，且不能超过批量限制",
  "Native source import target has changed; reopen Import":"原生来源导入目标已改变，请重新打开导入窗口",
  "Native import contains a repeated unstained catalog row":"原生导入包含重复的未染色参考",
  "Native source import requires detector observations":"原生来源导入需要探测器观测数据",
  "Frozen references require an independent sample":"冻结参考需要独立的普通样本",
  "Sample does not exist":"样本不存在",
  "Copied selection revision exhausted":"已复制参考的版本编号已达上限",
  "invalid recipient pulse layout":"接收样本的脉冲布局无效",
  "only acquired normal-sample preparation is currently supported":"目前仅支持已采集普通样本的导入准备",
  "unknown recipient gains require the unresolved temporary baseline workflow":"接收样本增益未知，需要尚未实现的临时基线流程",
  "invalid enabled recipient physical channels":"接收样本启用的物理通道无效",
  "Unknown instrument type":"仪器类型未知",
  "Unknown instrument subtype":"仪器子类型未知",
  "Data-less import requires verified current system instrument evidence":"无数据导入需要已核实的当前系统仪器依据",
  "Instrument equivalence depends on unspecified clinical/Chinese edition":"仪器是否等效取决于尚未指定的临床或中文版本",
  "Reference layout and signed values are structurally valid":"参考布局及有符号数值结构有效",
  "Target is a stored acquisition":"目标为已保存的采集样本",
  "Native import excludes third-party and only-unmixed inputs":"原生导入不支持第三方数据或仅含解混结果的数据",
  "Compare native instrument-name families":"比较原生仪器名称族",
  "Compare source-backed normalized configurations":"比较有来源依据的标准化配置",
  "Every checked candidate laser must exist in target hardware":"参考中每个已勾选的激光器必须存在于目标硬件中",
  "Candidate covers every enabled target fluorescence channel":"参考覆盖目标所有启用的荧光通道",
  "Nonempty candidate emission belongs to enabled target channels":"参考的非空发射通道属于目标的启用通道",
  "Checked source laser powers match target within 0.0001":"已勾选来源的激光功率与目标的差值不超过 0.0001",
  "Reference mode matches instrument capability mode":"参考增益模式与仪器能力模式一致",
  "Match the requested serial number":"匹配指定序列号",
  "All serial numbers":"所有序列号",
  "Exact gain filter compares target keys against a nonempty source map":"精确增益筛选将目标通道与非空来源增益表逐项比较",
  "Exact gain filter disabled":"未启用精确增益筛选",
  "Original gain difference >100 with either gain <200 needs confirmation":"原始增益差异超过 100 且任一增益低于 200，需要确认",
};
const rejectedPrefix='Native source import compatibility rejected: ';
export function nativeImportDiagnostic(message:string,locale:string):string {
  const chinese=locale==='zh-CN';
  // Older hosts include the full report here. Show only failed check details, never raw JSON.
  if(message.startsWith(rejectedPrefix)){
    const suffix=message.slice(rejectedPrefix.length),title=chinese?'原生来源导入兼容性检查未通过':'Native source import compatibility rejected';
    if(suffix.trimStart().startsWith('{')||suffix.trimStart().startsWith('[')){
      try{
        const report=JSON.parse(suffix) as {checks?:{status?:string;detail?:string}[]};
        const details=Array.isArray(report.checks)?report.checks.filter(check=>['incompatible','unavailable','filtered_out','confirmation_required'].includes(check.status??'')).map(check=>typeof check.detail==='string'?check.detail:'').filter(Boolean):[];
        return title+(details.length?': '+[...new Set(details)].slice(0,4).map(detail=>nativeImportDiagnostic(detail,locale)).join('; '):'');
      }catch{return title;}
    }
    return title+(suffix?': '+nativeImportDiagnostic(suffix,locale):'');
  }
  if(!chinese)return message;
  if(zh[message])return zh[message];
  const prefixes: [string,string][]=[
    ['Native library import preparation unavailable: ','原生参考库导入准备不可用：'],
    ['Native library import unavailable: unresolved ','原生参考库导入不可用，尚未解析：'],
    ['unknown or invalid ','未知或无效：'],
    ['origin gain missing channel ','原始增益缺少通道：'],
    ['Unsupported physical fluorescence channel ','不支持的物理荧光通道：'],
    ['Unknown physical channel ','未知物理通道：'],
    ['Missing ','缺少：'],['Null ','空值：'],['Invalid ','无效：'],
  ];
  for(const [prefix,translated] of prefixes)if(message.startsWith(prefix))return translated+nativeImportDiagnostic(message.slice(prefix.length),locale);
  const container=message.match(/^missing (.+) reference pulse container$/);
  return container?'缺少 '+container[1]+' 参考脉冲容器':message;
}
