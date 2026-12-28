import {spectralLibraryDiagnosticMessages} from '../src/locales/spectral-library-diagnostics.ts';
import {selectionKey,parseSelection,ownerKey,parseOwner} from '../src/spectral-library-types.ts';
import {spectralSpecimenDiagnosticMessages} from '../src/locales/spectral-specimen-diagnostics.ts';
import {autofluorescenceMessages} from '../src/locales/autofluorescence.ts';
import {backgroundDiagnosticMessages} from '../src/locales/background-diagnostics.ts';
import {referenceDiagnosticMessages} from '../src/locales/reference-diagnostics.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {eventWlsDiagnosticMessages} from '../src/locales/event-wls-diagnostics.ts';
import {controlGateDiagnosticMessages} from '../src/locales/control-gate-diagnostics.ts';
import {catalogs,messages,translate,translateDiagnostic,interpolate} from '../src/i18n-core.ts';
import {DEFAULT_LOCALE,LOCALE_STORAGE_KEY,readLocale,getLocale,setLocale,subscribeLocale,type PreferenceStorage} from '../src/locale-store.ts';

test('saved specimen reference identity survives locale changes without becoming a library',()=>{
  const selection={kind:'owner_baseline'} as const;
  for(const locale of ['en-US','zh-CN'] as const){
    setLocale(locale,null);
    assert.deepEqual(parseSelection(selectionKey(selection)),selection);
    assert.equal(selectionKey(selection),'owner_baseline');
  }
  assert.equal(translate('specimen.ownerBaseline',{},'en-US'),'Saved specimen reference');
  assert.equal(translate('specimen.ownerBaseline',{},'zh-CN'),'已保存的标本参考');
  setLocale('en-US',null);
});

test('NCF recipient eligibility translates status and each saved restriction',()=>{
  const message='Saved recipient eligibility is Ineligible: Saved analysis type forbids gain adjustment and compensation linking; Saved channel configuration identifies a third-party sample';
  assert.equal(translateDiagnostic(message,'en-US'),message);
  assert.equal(translateDiagnostic(message,'zh-CN'),'接收样本的链接适用性为 不适用：保存的分析类型不允许增益调整和补偿链接；保存的通道配置表明这是第三方样本');
  assert.equal(translateDiagnostic('Saved acquisition is not eligible for live ordinary compensation linking','zh-CN'),'此采集记录不符合实时普通补偿链接条件');
});

test('English is the default; saved choice and unsupported preferences are handled safely',()=>{
  assert.equal(DEFAULT_LOCALE,'en-US');
  for(const saved of [null,'','fr-FR','en','EN-US'])assert.equal(readLocale({getItem:()=>saved,setItem:()=>{}}),'en-US');
  assert.equal(readLocale({getItem:()=> 'zh-CN',setItem:()=>{}}),'zh-CN');
  assert.equal(readLocale(),'en-US');
  assert.equal(readLocale({getItem:()=>{throw Error('blocked');},setItem:()=>{}}),'en-US');
});

test('live selection persists and notifies without depending on storage availability',()=>{
  setLocale('en-US',null);
  const writes:string[][]=[];
  const storage:PreferenceStorage={getItem:()=>null,setItem:(key,value)=>{writes.push([key,value]);}};
  let notifications=0;const unsubscribe=subscribeLocale(()=>notifications++);
  setLocale('zh-CN',storage);assert.equal(getLocale(),'zh-CN');assert.deepEqual(writes,[[LOCALE_STORAGE_KEY,'zh-CN']]);
  setLocale('zh-CN',storage);assert.equal(notifications,1);
  setLocale('en-US',{getItem:()=>null,setItem:()=>{throw Error('blocked');}});
  assert.equal(getLocale(),'en-US');assert.equal(notifications,2);
  unsubscribe();setLocale('zh-CN',null);assert.equal(notifications,2);setLocale('en-US',null);
});

test('catalogs are complete, keys unique, and interpolation contracts match',()=>{
  const keys=catalogs.flatMap(catalog=>Object.keys(catalog));assert.equal(new Set(keys).size,keys.length);
  const placeholders=(value:string)=>[...new Set([...value.matchAll(/\{(\w+)\}/g)].map(m=>m[1]))].sort();
  for(const [key,message] of Object.entries(messages)){
    assert.ok(message.en.trim(),key);assert.ok(message['zh-CN'].trim(),key);
    assert.deepEqual(placeholders(message.en),placeholders(message['zh-CN']),key);
    assert.doesNotMatch(message.en,/\p{Script=Han}/u,key);
  }
  for(const file of readdirSync(new URL('../src/',import.meta.url)).filter(name=>/\.tsx$/.test(name))){
    const source=readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
    for(const match of source.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g))assert.ok(messages[match[1]],`${file}: ${match[1]}`);
  }
});

test('diagnostics translate in both directions and preserve interpolated sample names and numeric details',()=>{
  const zh='样本 病人甲/PD-1 的原始通道名 FITC-A 重复，无法可靠映射补偿';
  const en='Sample 病人甲/PD-1 has duplicate original channel name FITC-A; compensation cannot be mapped reliably.';
  assert.equal(translateDiagnostic(zh,'en-US'),en);assert.equal(translateDiagnostic(en,'zh-CN'),zh);
  for(const [key,message] of Object.entries(messages)){
    // Every runtime diagnostic template must be recognized in each language. Application
    // labels are separately checked via their keys; they can legitimately share short text.
    if(!key.startsWith('diagnostic.')&&!key.startsWith('native.')&&!key.startsWith('plotDiagnostic.'))continue;
    const params=Object.fromEntries([...message.en.matchAll(/\{(\w+)\}/g)].map(m=>[m[1],`VALUE_${m[1]}`]));
    const english=interpolate(message.en,params),chinese=interpolate(message['zh-CN'],params);
    // New Rust diagnostics can be aliases of legacy messages (e.g. "Gate does
    // not exist" / "Gate not found.") with the same Chinese translation.
    const backToEnglish=translateDiagnostic(chinese,'en-US');
    if(key.startsWith('plotDiagnostic.')){
      assert.doesNotMatch(backToEnglish,/\p{Script=Han}/u,`${key}: English fallback`);
      assert.equal(translateDiagnostic(backToEnglish,'zh-CN'),chinese,`${key}: canonical alias`);
    }else assert.equal(backToEnglish,english,`${key}: Chinese to English`);
    assert.equal(translateDiagnostic(english,'zh-CN'),chinese,`${key}: English to Chinese`);
  }
});

test('unknown diagnostics fall back verbatim; scientific identifiers and nested solver errors survive',()=>{
  const unknown='External parser 0xC0000005: user-file/病人甲.fcs';
  assert.equal(translateDiagnostic(unknown,'zh-CN'),unknown);
  for(const key of ['constructor','toString','__proto__']){assert.equal(translateDiagnostic(key,'zh-CN'),key);assert.equal(translate(key,{},'en-US'),key);}
  assert.equal(translate('unknown.key',{},'en-US'),'unknown.key');
  assert.equal(interpolate('Sample {sample}: {number}',{sample:'{not-a-token} $PnE',number:1.5}),'Sample {not-a-token} $PnE: 1.5');
  const sample=Object.values(messages).find(m=>m.en.includes('matrix')&&!m.en.includes('{')&&m.en!==m['zh-CN'])!;
  assert.equal(translateDiagnostic(`residual: ${sample.en}`,'zh-CN'),`残余补偿: ${sample['zh-CN']}`);
});

// These messages are rendered from backend results, not only through UI translation keys.
test('automatic gate diagnostics and reason codes localize without changing event counts',()=>{
  for(const [key,message] of Object.entries(controlGateDiagnosticMessages)){
    const params={count:12345,pass:2};
    const en=interpolate(message.en,params),zh=interpolate(message['zh-CN'],params);
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
    if(!key.startsWith('controlGateDiagnostic.')){
      assert.equal(translateDiagnostic(key,'en-US'),en,key);
      assert.equal(translateDiagnostic(key,'zh-CN'),zh,key);
    }
  }
});

test('event WLS diagnostics preserve event indices and translate nested detector failures',()=>{
  for(const [key,message] of Object.entries(eventWlsDiagnosticMessages)){
    const params={event:123,rank:1,sources:2};
    const en=interpolate(message.en,params),zh=interpolate(message['zh-CN'],params);
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
  }
  const en='Event 41, detector 2: Event weight denominator overflowed or produced a nonpositive multiplier';
  const zh='事件 41，检测器 2：事件权重分母溢出或产生了非正乘数';
  assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);
});

test('reference diagnostics and quality reason codes translate without changing detector identities',()=>{
  for(const [key,message] of Object.entries(referenceDiagnosticMessages)){
    const params={detector:'V1-A'};
    const en=interpolate(message.en,params),zh=interpolate(message['zh-CN'],params);
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
    if(!key.startsWith('referenceDiagnostic.'))assert.equal(translateDiagnostic(key,'zh-CN'),zh,key);
  }
});

test('background diagnostics localize source counts and late event failures',()=>{
  for(const [key,message] of Object.entries(backgroundDiagnosticMessages)){
    const params={rank:1,sources:2,event:47};
    const en=interpolate(message.en,params),zh=interpolate(message['zh-CN'],params);
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
  }
});


test('AF diagnostics and inactive states translate without changing population identities',()=>{
  for(const [key,message] of Object.entries(autofluorescenceMessages)){
    const params={number:3};
    const en=interpolate(message.en,params),zh=interpolate(message['zh-CN'],params);
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
  }
});

test('spectral specimen ownership and pending-state diagnostics preserve source identities across languages',()=>{
  for(const [key,message] of Object.entries(spectralSpecimenDiagnosticMessages)){
    const params={name:'AF 患者甲 / B-710'};
    const en=interpolate(message.en,params),zh=interpolate(message['zh-CN'],params);
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
  }
  assert.equal(translate('specimen.memberBadge',{name:'Control 患者甲'},'en-US'),'Spectral member: Control 患者甲');
  assert.equal(translate('specimen.overrideFor',{source:'PE-Cy7',sample:'Donor 甲'},'zh-CN'),'Donor 甲 的 PE-Cy7 替代供体');
  assert.notEqual(translate('specimen.local',{},'en-US'),translate('specimen.applied',{},'en-US'));
  assert.notEqual(translate('specimen.pending',{},'en-US'),translate('specimen.current',{},'en-US'));
});


test('library diagnostics and tagged identities survive locale changes without losing numeric provenance',()=>{
  const source='PE-Cy7 患者甲 / V1-A';
  for(const [key,message] of Object.entries(spectralLibraryDiagnosticMessages)){
    const en=interpolate(message.en,{name:source}),zh=interpolate(message['zh-CN'],{name:source});
    assert.equal(translateDiagnostic(en,'zh-CN'),zh,key);
    assert.equal(translateDiagnostic(zh,'en-US'),en,key);
  }
  const draft={title:'患者甲 reference',source:parseSelection('library:setup-甲'),owner:parseOwner('library:unstained-甲'),gain:250.125};
  const original=JSON.stringify(draft);
  setLocale('zh-CN',null);
  assert.equal(translate('library.open'),'参考光谱库');
  assert.equal(selectionKey(draft.source),'library:setup-甲');
  assert.equal(ownerKey(draft.owner),'library:unstained-甲');
  setLocale('en-US',null);
  assert.equal(translate('library.open'),'Reference library');
  assert.equal(JSON.stringify(draft),original);
  assert.deepEqual(parseSelection('control:sample-甲'),{kind:'control',sample_id:'sample-甲'});
  assert.deepEqual(parseOwner('sample:sample-甲'),{kind:'sample',sample_id:'sample-甲'});
  assert.match(translate('library.calibrationUnknown'),/unknown/);
  assert.doesNotMatch(translate('library.invalid'),/JSON/);
});

test('linked-pulse diagnostics preserve native detector IDs and ambiguous parameter names',()=>{
 const pairs=[
  ['Quick pulse finalization requires a valid accepted coefficient','脉冲补偿联动需要有效的已接受系数'],
  ['Quick pulse source is absent from the accepted model','已接受模型中缺少脉冲补偿来源通道'],
  ['Quick pulse target is absent from the accepted model','已接受模型中缺少脉冲补偿目标通道'],
  ['Unsupported native detector ID 17 for channel 3','通道 3 的原生检测器 ID 17 不受支持'],
  ['Ambiguous effective parameter name "FL1-H" at channels 0 and 4','通道 0 与 4 的有效参数名 "FL1-H" 存在歧义'],
  ['Linked-pulse compensation requires matching non-utility parameter types','脉冲补偿联动需要匹配的非辅助参数类型'],
  ['Quick pulse finalization must use the current accepted draft coefficient','脉冲补偿联动必须使用当前已接受的草稿系数'],
 ];
 for(const [en,zh]of pairs){assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);}
});
