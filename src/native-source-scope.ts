import type {CompensationState,Sample} from './types';
import type {NativeSourceDialogContext,NativeSourceRegistry,NativeSourceScope,SpectralSpecimenConfig} from './spectral-specimen-types';

function hasEffectiveBackground(model:CompensationState):boolean {
  const background=model.spectral_background;
  return !!background&&(background.detector_values.some(value=>value!==0)||background.addback.mode==='explicit'&&background.addback.values.some(value=>value!==0));
}

/** Conservative entry filter; the pure preview validates the complete scientific context. */
export function nativeControlSourceEligible(config:SpectralSpecimenConfig,sample:Sample):boolean {
  const native=config.native_projection,registry=native?.rebuild?.source_registry,profile=native?.af_profile;
  if(!registry||sample.events<=0||!sample.spectral_control||!sample.compensation_state||!['ls','wls','wls_event'].includes(sample.compensation_state.method))return false;
  const member=config.members.find(item=>item.sample_id===sample.id),controls=registry.controls.filter(item=>item.sample_id===sample.id);
  const acquired=native?.rebuild?.acquired_recipients;
  if(!member||member.assembly==='local_only'||!native?.sources[sample.id]||!acquired||typeof acquired!=='object'||!Object.prototype.hasOwnProperty.call(acquired,sample.id))return false;
  const owned=new Set(member.own_sources),unstained=profile?.unstained_controls.filter(row=>row.sample_id===sample.id)??[];
  if(unstained.length){
    if(unstained.length!==1||controls.length)return false;
    const parameters=new Set(unstained[0].af_sources),positive=new Set(profile!.bindings.filter(binding=>binding.positive_sample_id===sample.id).flatMap(binding=>binding.sources));
    return owned.size===parameters.size&&parameters.size===positive.size&&[...owned].every(name=>parameters.has(name)&&positive.has(name))&&
      (owned.size===0||!!sample.spectral_control.source_model);
  }
  if(!sample.spectral_control.source_model||controls.length!==1)return false;
  // Background/AF admission requires the explicit native profile; legacy dye-only
  // imports retain the conservative guard until their scientific mapping exists.
  if(!profile&&(config.backgrounds?.length||config.sources.some(source=>source.role!=='dye'||source.unstained_owner!=null)||config.members.some(member=>member.active_unstained_owner!=null)||hasEffectiveBackground(sample.compensation_state)||hasEffectiveBackground(sample.spectral_control.source_model)))return false;
  const parameters=new Set(controls[0].sources);
  return owned.size>0&&owned.size===parameters.size&&[...owned].every(name=>parameters.has(name));
}
/** Opening inventory is enough to hide unsupported pickers before the first
 * preview. Once returned, backend context is authoritative; it grants no cells. */
export function nativeSourceContext(config:SpectralSpecimenConfig,scope:NativeSourceScope,preview?:NativeSourceDialogContext):NativeSourceDialogContext {
  if(preview)return preview;
  const unstained_controls=config.native_projection?.af_profile?.unstained_controls??[];
  if(scope.kind==='specimen')return {kind:'specimen',source_choices_enabled:true,unstained_controls,owned_sources:config.members.flatMap(member=>member.own_sources)};
  const row=unstained_controls.find(item=>item.sample_id===scope.sample_id);
  return {kind:row?'unstained':'dye',source_choices_enabled:!row,unstained_controls,owned_sources:row?.af_sources??config.members.find(member=>member.sample_id===scope.sample_id)?.own_sources??[]};
}
export function nativeMainSourceEditable(scope:NativeSourceScope,registry:NativeSourceRegistry,dye:string):boolean {
  if(scope.kind==='specimen')return true;
  return registry.controls.some(row=>row.sample_id===scope.sample_id&&row.dye===dye)&&
    registry.controls.filter(row=>row.dye===dye).length+registry.libraries.filter(row=>row.dye===dye).length>1;
}
export function sameNativeSourceScope(left:NativeSourceScope,right:NativeSourceScope):boolean {
  return left.kind===right.kind&&(left.kind==='specimen'||right.kind==='control'&&left.sample_id===right.sample_id);
}
