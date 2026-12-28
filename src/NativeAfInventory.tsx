import {useI18n} from './i18n';
import type {NativeAfProfile,NativeSourceDialogContext} from './spectral-specimen-types';

/** Provenance and ownership only. Residual editability comes from the preview,
 * never from a negative-population dependency or a matching display label. */
export default function NativeAfInventory({profile,context,sampleName}:{profile:NativeAfProfile;context:NativeSourceDialogContext;sampleName:(id:string)=>string}){
  const {t}=useI18n();
  return <section data-native-reference-view aria-label={t('nativeSources.afInventory')}>
    <h3>{t('nativeSources.afInventory')}</h3>
    <p className="muted small">{t('nativeSources.afInventoryHelp')}</p>
    <p>{t('nativeSources.afBackgroundSetting')}: <output>{t(profile.spectral_background_enabled?'nativeSources.afEnabled':'nativeSources.afDisabled')}</output></p>
    <p className="muted small">{t('nativeSources.afBackgroundHelp')}</p>
    <div className="matrix-table-scroll"><table className="specimen-table" aria-label={t('nativeSources.afOwners')}>
      <thead><tr><th>{t('nativeSources.afIdentity')}</th><th>{t('nativeSources.afSample')}</th><th>{t('nativeSources.afPublication')}</th><th>{t('nativeSources.afOwned')}</th></tr></thead>
      <tbody>{context.unstained_controls.map(row=><tr key={row.sample_id} data-native-unstained-sample={row.sample_id}>
        <th scope="row">{row.name}</th><td>{sampleName(row.sample_id)}</td>
        <td>{t(row.selected?'nativeSources.afSelected':'nativeSources.afUnselected')}</td>
        <td>{row.af_sources.join(', ')||t('nativeSources.afNoOwned')}</td>
      </tr>)}</tbody>
    </table></div>
    <details><summary onPointerDown={event=>event.preventDefault()}>{t('nativeSources.afBindings')}</summary>
      <div className="matrix-table-scroll"><table className="specimen-table" aria-label={t('nativeSources.afBindings')}>
        <thead><tr><th>{t('nativeSources.afTag')}</th><th>{t('nativeSources.afOwned')}</th><th>{t('nativeSources.afPositive')}</th><th>{t('nativeSources.afNegative')}</th></tr></thead>
        <tbody>{profile.bindings.map(binding=><tr key={binding.dye}>
          <th scope="row">{binding.dye}</th><td>{binding.sources.join(', ')}</td>
          <td>{sampleName(binding.positive_sample_id)} · {binding.positive_gate_name||'—'}</td>
          <td>{binding.negative_sample_id?<>{sampleName(binding.negative_sample_id)} · {binding.negative_gate_name||'—'}</>:t('nativeSources.afNoNegative')}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
  </section>;
}
