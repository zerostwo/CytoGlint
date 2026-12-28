import {affectedAfReferences,affectedAfNegativeResets} from './reference-lifecycle';
import {useI18n} from './i18n';
import type {Sample} from './types';
export default function AfDeletionNotice({samples,sampleId,removedGateIds}:{samples:Sample[];sampleId:string;removedGateIds:string[]}){
 const {t}=useI18n();
 const removed=affectedAfReferences(samples,sampleId,removedGateIds),cleared=affectedAfNegativeResets(samples,sampleId,removedGateIds);
 return <>{removed.length>0&&<section className="alert warning" aria-label={t('af.deleteImpactTitle')}><div><strong>{t('af.deleteImpactTitle')}</strong><ul>{removed.map(item=><li key={item.sample_id}>{item.sample_name}: {item.sources.join(', ')}</li>)}</ul><p>{t('af.deleteImpactHelp')}</p><p>{t('af.deleteUndoHelp')}</p></div></section>}{cleared.length>0&&<section className="alert warning" aria-label={t('af.negativeResetTitle')}><div><strong>{t('af.negativeResetTitle')}</strong><ul>{cleared.map(item=><li key={item.sample_id}>{item.sample_name}: {item.sources.join(', ')}</li>)}</ul><p>{t('af.negativeResetHelp')}</p><p>{t('af.negativeResetUndo')}</p></div></section>}</>;
}
