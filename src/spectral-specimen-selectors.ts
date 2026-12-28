import type {Sample} from './types';
import type {SpectralSpecimenConfig,SpectralSpecimenSource,SpectralSpecimenMember} from './spectral-specimen-types';
import type {LibrarySnapshot,SpectralSelection} from './spectral-library-types';

/** A matching height/area pair represents one physical single-stain control. */
export function allowsAutomaticBackground(config:SpectralSpecimenConfig,member:SpectralSpecimenMember):boolean {
  const names=member.own_sources;
  if(!names.every(name=>config.sources.some(source=>source.source_name===name&&source.role==='dye')))return false;
  if(names.length===1)return true;
  if(!config.paired||names.length!==2)return false;
  const h=names.find(name=>name.endsWith('-H')),a=names.find(name=>name.endsWith('-A'));
  return !!h&&!!a&&h.length>2&&h.slice(0,-2)===a.slice(0,-2);
}

export function matchingLibrarySources(config:SpectralSpecimenConfig,name:string,ownOverride=false):LibrarySnapshot[] {
  const source=config.sources.find(item=>item.source_name===name);
  if(!source||(ownOverride&&source.role==='af'))return [];
  const role=source.role==='af'?'unstained':'dye';
  return (config.local_library??[]).filter(item=>item.entry.role===role&&item.entry.spectra.some(spectrum=>spectrum.source.name===name));
}

/** A chosen library AF profile always carries its own unstained identity. */
export function selectSpecimenSource(source:SpectralSpecimenSource,selection:SpectralSelection):SpectralSpecimenSource {
  return {...source,selection,...(source.role==='af'&&selection.kind==='library'?{unstained_owner:{kind:'library' as const,setup_id:selection.setup_id}}:{})};
}

export function validLibraryAfOwner(source:SpectralSpecimenSource):boolean {
  return source.role!=='af'||source.selection.kind!=='library'||(source.unstained_owner?.kind==='library'&&source.unstained_owner.setup_id===source.selection.setup_id);
}

/** Numerical fit exclusions are explicit evidence; absent manual columns are not. */
export function isKnownExcludedControlSource(sample:Sample,name:string):boolean {
  const model=sample.spectral_control?sample.spectral_control.source_model:sample.compensation_state;
  return !!model&&!model.source_channels?.some(channel=>channel.name===name)
    && sample.reference_spectra?.status==='valid'
    && sample.reference_spectra.report?.valid===true
    && !!sample.reference_spectra.report.excluded_sources?.some(channel=>channel.name===name);
}

export function isSpecimenDonor(config:SpectralSpecimenConfig,sample:Sample,name:string):boolean {
  if(!config.members.some(member=>member.sample_id===sample.id&&member.own_sources.includes(name)))return false;
  const model=sample.spectral_control?sample.spectral_control.source_model:sample.compensation_state;
  return !!model?.source_channels?.some(channel=>channel.name===name)||isKnownExcludedControlSource(sample,name);
}
