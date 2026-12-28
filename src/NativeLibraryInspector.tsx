import {useI18n} from './i18n';
import {nativeCopiedCurves,nativeCopiedCurveGeometry} from './NativeCopiedSourceTable';
import type {NativeLibraryRecord} from './native-library-types';
import {nativeArchiveJson,nativeArchiveNumber} from './native-archive-json';
/** Read-only signed values. Never route saved native snapshots through LibraryProfile. */
export function NativeLibraryInspector({entry}:{entry:NativeLibraryRecord}){
 const {locale}=useI18n(),l=(en:string,zh:string)=>locale==='zh-CN'?zh:en;
 const curves=nativeCopiedCurves(entry.reference);
 return <details className="native-library-inspector"><summary>{l('Inspect saved values','查看已保存数值')}</summary>
  <p>{l('Raw signed reference values; no normalization or gain adaptation. Missing and null fields retain their saved meaning.','原始有符号参考值，未归一化或适配增益。缺失和空值字段保持其保存语义。')}</p>
  {curves.map((curve,index)=>{const geometry=nativeCopiedCurveGeometry(curve.values);return <section key={index}>
   <h4>{curve.family==='height'?l('Height','高度'):l('Area','面积')} · {curve.kind==='spectrum'?l('Spectrum','光谱'):l('Background','背景')} · {curve.name??l('Unavailable','不可用')}</h4>
   <p>{l('Parameter','参数')}: {curve.parameter??l('Unavailable','不可用')} · {l('Owner','所属来源')}: {curve.owner??l('Unavailable','不可用')}</p>
   {geometry&&<svg role="img" aria-label={`${l('Saved signed values','已保存有符号数值')} ${curve.name??index}`} viewBox="0 0 200 80"><line x1="10" y1={geometry.zero} x2="190" y2={geometry.zero}/><polyline points={geometry.points}/>{curve.values?.length===1&&<circle cx="10" cy={Number(geometry.points.split(',')[1])} r="2"/>}</svg>}
   {curve.values===null?<p>{l('Saved vector is null','已保存向量为空值')}</p>:<table><thead><tr><th>{l('Channel parameter','通道参数')}</th><th>{l('Raw signed value','原始有符号值')}</th></tr></thead><tbody>{curve.values.map((value,i)=><tr key={i}><th>{curve.channels[i]??l('Unavailable','不可用')}</th><td>{nativeArchiveNumber(value)}</td></tr>)}</tbody></table>}
  </section>;})}
  {!curves.length&&<p>{l('No saved Height or Area vectors. Inspect the complete payload below.','没有已保存的高度或面积向量，请查看下方完整数据。')}</p>}
  <details><summary>{l('Complete saved payload and provenance','完整已保存数据和来源')}</summary><pre>{nativeArchiveJson(entry)}</pre></details>
 </details>;
}
