export const userLibraryMessages:Record<string,{en:string;"zh-CN":string}> = {
 "nativeLibrary.jsonNumber":{"en":"Native archive JSON requires finite numbers","zh-CN":"原生归档 JSON 要求数值为有限数"},
 "nativeLibrary.jsonValue":{"en":"Native archive JSON requires plain JSON values","zh-CN":"原生归档 JSON 仅支持普通 JSON 值"},
 "nativeLibrary.jsonCycle":{"en":"Native archive JSON cannot contain cycles","zh-CN":"原生归档 JSON 不能包含循环引用"},
 "nativeLibrary.identity":{"en":"Native library record requires bounded identities and a positive revision","zh-CN":"原生库条目的标识长度必须受限，且修订号必须为正数"},
 "nativeLibrary.source":{"en":"Native library source identity is invalid","zh-CN":"原生库来源标识无效"},
 "nativeLibrary.calibration":{"en":"Native library calibration metadata is invalid","zh-CN":"原生库校准元数据无效"},
 "nativeLibrary.pulse":{"en":"Native library pulse metadata is invalid","zh-CN":"原生库脉冲元数据无效"},
 "nativeLibrary.instrument":{"en":"Native library instrument or emission evidence is invalid","zh-CN":"原生库仪器或发射通道证据无效"},
 "nativeLibrary.acquisition":{"en":"Native library owner acquisition metadata is invalid","zh-CN":"原生库所属来源的采集元数据无效"},
 "nativeLibrary.size":{"en":"Native library record exceeds the archive size limit","zh-CN":"原生库条目超出归档大小限制"},
 "nativeLibrary.limit":{"en":"Native library exceeds 10000 entries","zh-CN":"原生库超过 10000 个条目"},
 "nativeLibrary.duplicate":{"en":"Native library has duplicate record IDs","zh-CN":"原生库包含重复的条目 ID"},
 "nativeLibrary.unknownField":{"en":"Unknown native library archive field: {field}","zh-CN":"未知的原生库归档字段：{field}"},
 "nativeLibrary.format":{"en":"Unsupported native reference library format","zh-CN":"不支持的原生参考库格式"},
 "nativeLibrary.decision":{"en":"Invalid native library merge decision","zh-CN":"无效的原生库合并决策"},
 "nativeLibrary.existing":{"en":"Native library replacement requires an existing ID","zh-CN":"替换原生库条目需要已有的 ID"},
 "nativeLibrary.revision":{"en":"Native library revision overflow","zh-CN":"原生库修订号溢出"},
 "nativeLibrary.newId":{"en":"Keep both requires a new native library ID","zh-CN":"保留两者需要新的原生库 ID"},
 "nativeLibrary.usedId":{"en":"New native library ID is already in use","zh-CN":"新的原生库 ID 已被占用"},
 "nativeLibrary.missing":{"en":"Native library merge entries are missing","zh-CN":"原生库合并条目缺失"},
 "nativeLibrary.command":{"en":"Unknown native library command","zh-CN":"未知的原生库命令"},
 "nativeLibrary.transfer":{"en":"Invalid native library transfer: {error}","zh-CN":"原生库传输文件无效：{error}"},
 "nativeLibrary.durability":{"en":"Native library transfer committed but directory durability is uncertain: {error}","zh-CN":"原生库传输文件已提交，但目录持久化状态不确定：{error}"},
 "userLibrary.integerRange":{"en":"Library revision exceeds the portable integer range","zh-CN":"库修订号超出可移植整数范围"},
  "userLibrary.open": {
    "en": "User reference library",
    "zh-CN": "用户参考库"
  },
  "userLibrary.concurrent": {
    "en": "User library changed in another window; reload before applying",
    "zh-CN": "用户库已被另一窗口修改，请重新加载后再应用"
  },
  "userLibrary.version": {
    "en": "Unsupported user library format or generation",
    "zh-CN": "不支持的用户库格式或版本"
  },
  "userLibrary.limit": {
    "en": "User library exceeds 10000 entries",
    "zh-CN": "用户库超过 10000 个条目"
  },
  "userLibrary.storage": {
    "en": "User library storage unavailable",
    "zh-CN": "用户库存储不可用"
  },
  "userLibrary.blocked": {
    "en": "User library storage is blocked by another window",
    "zh-CN": "另一窗口阻止了用户库存储访问"
  },
  "userLibrary.read": {
    "en": "User library read failed",
    "zh-CN": "用户库读取失败"
  },
  "userLibrary.save": {
    "en": "User library save failed; draft retained",
    "zh-CN": "用户库保存失败，草稿已保留"
  },
  "userLibrary.projectChange": {
    "en": "Project library changed; review the import again",
    "zh-CN": "项目库已变化，请重新预览导入"
  },
  "userLibrary.projectFailure": {
    "en": "Project import failed; review retained",
    "zh-CN": "项目导入失败，预览已保留"
  },
  "userLibrary.decision": {
    "en": "Invalid library merge decision",
    "zh-CN": "无效的库合并决策"
  },
  "userLibrary.newId": {
    "en": "Keep both requires a new library ID",
    "zh-CN": "保留两者需要新的库 ID"
  },
  "userLibrary.usedId": {
    "en": "New library ID is already in use",
    "zh-CN": "新的库 ID 已被占用"
  },
  "userLibrary.existing": {
    "en": "Replace requires an existing matching ID",
    "zh-CN": "替换需要已有的匹配 ID"
  },
  "userLibrary.revisionOverflow": {
    "en": "Library revision overflow",
    "zh-CN": "库修订号溢出"
  },
  "userLibrary.io": {
    "en": "User library storage: {error}",
    "zh-CN": "用户库存储错误：{error}"
  },
  "userLibrary.corrupt": {
    "en": "Invalid user library; original file preserved: {error}",
    "zh-CN": "用户库无效，原文件已保留：{error}"
  },
  "userLibrary.durability": {
    "en": "User library committed but directory durability is uncertain; reload before retrying: {error}",
    "zh-CN": "用户库已提交但目录持久化状态不确定，请重新加载后再重试：{error}"
  }
};
