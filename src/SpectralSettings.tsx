import { measurement } from "./NumericReadout";
import NumberField from "./NumberField";
import {retainedResidualState} from './residual-edit';
import {spectralOutputsInactive} from "./quick-compensation";
import {pairedBases} from './paired-spectral';
import { useI18n } from "./i18n";
import ReferenceGeneration from "./ReferenceGeneration";
import type {ReferenceActions} from "./reference-types";
import type {Workspace} from "./types";
import { useState } from "react";
import { X } from "lucide-react";
import type { CompensationInput, EventWeightModel, Sample } from "./types";

type NoiseDraft = Record<keyof EventWeightModel, string>;
const noiseDraft=(model?:EventWeightModel|null):NoiseDraft=>({mfi0:String(model?.mfi0??0),sd0:String(model?.sd0??10),cv_limit:String((model?.cv_limit??0)*100),alpha:String(model?.alpha??1),beta:String(model?.beta??.5)});
const noiseFields=['mfi0','sd0','cv_limit','alpha','beta'] as const;
const parseNoise=(draft:NoiseDraft):EventWeightModel=>{
  const model=Object.fromEntries(noiseFields.map(key=>[key,draft[key].trim()===''?NaN:Number(draft[key])])) as unknown as EventWeightModel;
  if(noiseFields.some(key=>!Number.isFinite(model[key])||model[key]<(key==='sd0'?1:0)))throw Error('signal.noiseModelError');
  model.cv_limit/=100;return model;
};

export default function SpectralSettings({
  sample,
  workspace,
  referenceActions,
  busy,
  error,
  onClose,
  onApply,
}: {
  sample: Sample;
  workspace: Workspace;
  referenceActions: ReferenceActions;
  busy: boolean;
  error: string;
  onClose: () => void;
  onApply: (input: CompensationInput) => Promise<void>;
}) {
  const { t, diagnostic } = useI18n();
  const [generation,setGeneration]=useState(false);
  const specimen=workspace.spectral_specimens?.find(item=>item.id===sample.spectral_control?.specimen_id);
  const member=specimen?.config.members.find(item=>item.sample_id===sample.id);
  const localOnly=!!sample.spectral_control;
  const state = localOnly?sample.spectral_control!.source_model:sample.compensation_state,
    existing = state && state.method !== "compensation" ? state : null,
    original = sample.original_channels ?? sample.channels;
  const initial =
    existing?.channels ??
    (localOnly&&specimen?specimen.config.detectors.map(name=>original.findIndex(channel=>channel.name===name)).filter(index=>index>=0):undefined) ??
    original.map((_, i) => i).slice(0, Math.min(3, original.length));
  const [channels, setChannels] = useState(initial),
    [names, setNames] = useState(
      existing?.source_channels?.map((c) => c.name).join(", ") ??
        (existing
          ? existing.channels
              .map((i) => `Unmixed ${original[i]?.name ?? i + 1}`)
              .join(", ")
          : member?.own_sources.length?member.own_sources.join(", "):"Dye 1, Dye 2"),
    );
  const [paired,setPaired]=useState(!!existing?.spectral_bases?.length||!!specimen?.config.paired);
  const [method, setMethod] = useState<"ls" | "wls" | "wls_event">(
    existing?.method === "wls" || existing?.method === "ls" ? existing.method : "wls_event",
  );
  const [csv, setCsv] = useState(
    existing?.matrix.map((r) => r.join(", ")).join("\n") ??
      initial
        .map((_, i) => Array.from({length:member?.own_sources.length||2},(_,j)=>i===j?1:0.1).join(", "))
        .join("\n"),
  );
  const [weights, setWeights] = useState(
      existing?.weights?.join(", ") ?? initial.map(() => 1).join(", "),
    ),
    [localError, setLocalError] = useState("");
  const [useBackground,setUseBackground]=useState(!!existing?.spectral_background);
  const initialModels=existing?.event_weight_models;
  const [weightMode,setWeightMode]=useState<'default'|'shared'|'detector'>(()=>!initialModels?.some(Boolean)?'default':initialModels.every(model=>model&&JSON.stringify(model)===JSON.stringify(initialModels[0]))?'shared':'detector');
  const [sharedNoise,setSharedNoise]=useState<NoiseDraft>(()=>noiseDraft(initialModels?.find(Boolean)));
  const [noiseByChannel,setNoiseByChannel]=useState<Record<number,NoiseDraft|null>>(()=>Object.fromEntries(initial.map((channel,i)=>[channel,initialModels?.[i]?noiseDraft(initialModels[i]):null])));
  const noiseEditor=(name:string,draft:NoiseDraft,change:(draft:NoiseDraft)=>void)=><tr key={name}><th scope="row">{name}</th>{noiseFields.map(key=><td key={key}><NumberField type="number" step="any" min={key==='sd0'?1:0} disabled={busy} aria-label={t('signal.noiseFieldFor',{field:t(`signal.noise.${key}`),channel:name})} value={draft[key]} onChange={e=>{setLocalError('');change({...draft,[key]:e.target.value});}}/></td>)}</tr>;
  const submit = async () => {
    try {
      const dyes = names
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean),
        matrix = csv
          .trim()
          .split(/\n+/)
          .map((r) =>
            r
              .trim()
              .split(/[,;\t ]+/)
              .map((v) => (v.trim() === "" ? NaN : Number(v))),
          ),
        w = weights.split(/[,;\s]+/).map(Number);
      if (
        !dyes.length ||
        new Set(dyes).size !== dyes.length ||
        channels.length < dyes.length
      )
        throw Error("signal.dyeNamesError");
      if (dyes.some((name) => original.some((c) => c.name === name)))
        throw Error("signal.dyeCollisionError");
      if (
        matrix.length !== channels.length ||
        matrix.some(
          (row) =>
            row.length !== dyes.length ||
            row.some((v) => !Number.isFinite(v) || (method!=="wls_event" && v < 0)),
        )
      )
        throw Error(method==='wls_event'?"signal.eventReferenceError":"signal.referenceError");
      if (
        method === "wls" &&
        (w.length !== channels.length ||
          w.some((v) => !Number.isFinite(v) || v <= 0))
      )
        throw Error("signal.weightError");
      let spectral_background=existing?.spectral_background;
      if(!useBackground)spectral_background=null;
      else if(spectral_background&&existing){
        const rows=channels.map(index=>existing.channels.indexOf(index));
        const columns=dyes.map(name=>existing.source_channels?.findIndex(source=>source.name===name)??-1);
        if(rows.some(i=>i<0)||columns.some(i=>i<0))throw Error('bg.changedIdentity');
        const stored=spectral_background;
        if(stored.addback.mode==='explicit'){
          const values=stored.addback.values;
          spectral_background={detector_values:rows.map(i=>stored.detector_values[i]),addback:{mode:'explicit',values:columns.map(i=>values[i])}};
        }else{
          const indices=stored.addback.normalization_indices;
          const remapped=columns.map(i=>indices[i]===null?null:rows.indexOf(indices[i]!));
          if(remapped.some(i=>i===-1))throw Error('bg.changedIdentity');
          spectral_background={detector_values:rows.map(i=>stored.detector_values[i]),addback:{mode:'source_workflow',normalization_indices:remapped}};
        }
      }
      const spectral_bases=paired?(existing?.spectral_bases&&JSON.stringify(existing.channels)===JSON.stringify(channels)&&JSON.stringify(existing.source_channels?.map(source=>source.name))===JSON.stringify(dyes)?existing.spectral_bases:pairedBases(channels.map(index=>original[index].name),dyes)):null;
      setLocalError("");
      await onApply({
        channels,
        matrix,
        method,
        spectral_background,
        spectral_bases,
        weights: method === "wls" ? w : undefined,
        event_weight_models: method!=='wls_event'||weightMode==='default'?undefined:channels.map(channel=>weightMode==='shared'?parseNoise(sharedNoise):noiseByChannel[channel]?parseNoise(noiseByChannel[channel]!):null),
        source_channels: dyes.map(
          (name) =>
            existing?.source_channels?.find((c) => c.name === name) ?? {
              name,
              label: name,
              range: 262144,
            },
        ),
        ...retainedResidualState(existing,dyes,!!spectral_bases?.length),
      });
    } catch (e) {
      setLocalError(String(e instanceof Error ? e.message : e));
    }
  };
  if(generation)return <ReferenceGeneration workspace={workspace} busy={busy} error={error} onClose={()=>setGeneration(false)} onApplied={onClose} {...referenceActions}/>;
  return (
    <div className="modal-backdrop">
      <section
        className="modal compensation-modal spectral-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="spectral-title"
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t("signal.referenceEyebrow")}</span>
            <h2 id="spectral-title">{t("signal.spectralTitle")}</h2>
          </div>
          <div className="modal-heading-actions">
            <button
              className="icon-button"
              aria-label={t("signal.closeSpectral")}
              disabled={busy}
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="spectral-settings-body">
        <p className="muted">{t("signal.spectralDescription")}</p>
        {localOnly&&<div className="alert warning"><strong>{t('specimen.local')}</strong><p>{t('specimen.localHelp')}</p>{!existing&&<p>{t('specimen.localEmpty')}</p>}</div>}
        <button className="button" disabled={busy||(localOnly&&!member?.own_sources.length)} onClick={()=>setGeneration(true)}>{t('ref.open')}</button>
        {sample.reference_spectra&&<p className="alert warning">{t('ref.manualWarning')}</p>}
        {sample.compensation_source_id && (
          <div className="alert warning">{t("signal.spectralUnlinks")}</div>
        )}
        {spectralOutputsInactive(existing)&&<p className="alert warning">{t("signal.inactiveSpectralSettings")}</p>}
        {existing && existing.source_channels==null && (
          <div className="alert warning">{t("signal.legacySpectral")}</div>
        )}
        <label className="form-field">
          {t("signal.method")}
          <select
            aria-label={t("signal.method")}
            value={method}
            disabled={busy}
            onChange={(e) => setMethod(e.target.value as "ls" | "wls" | "wls_event")}
          >
            <option value="wls_event">{t("signal.methodEventWls")}</option>
            <option value="ls">{t("signal.methodLs")}</option>
            <option value="wls">{t("signal.methodWls")}</option>
          </select>
        </label>
<label className="reference-auto-toggle"><input type="checkbox" disabled={busy||!!existing?.residual_full_matrix} checked={paired} onChange={event=>{setPaired(event.target.checked);setLocalError("");}}/>{t("paired.enabled")}</label>{paired&&<p className="muted small">{t("paired.manualHelp")}</p>}{existing?.residual_full_matrix&&<p className="alert warning">{t("paired.fullResidualReferenceHelp")}</p>}
        <div className="channel-checks">
          {original.map((c, i) => (
            <label key={i}>
              <input
                type="checkbox"
                checked={channels.includes(i)}
                disabled={busy}
                onChange={() =>
                  setChannels((a) =>
                    a.includes(i)
                      ? a.filter((v) => v !== i)
                      : [...a, i].sort((a, b) => a - b),
                  )
                }
              />
              {c.name}
            </label>
          ))}
        </div>
        <label className="form-field">
          {t("signal.dyeNames")}
          <input
            aria-label={t("signal.dyeNamesAria")}
            value={names}
            disabled={busy}
            onChange={(e) => setNames(e.target.value)}
          />
        </label>
        <label className="form-field">
          {t("signal.referenceMatrixLabel", {
            channels: channels.map((i) => original[i].name).join(", "),
          })}
          <textarea
            aria-label={t("signal.referenceMatrixAria")}
            rows={6}
            disabled={busy}
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            spellCheck={false}
          />
        </label>
        {method === "wls" && (
          <label className="form-field">
            {t("signal.weightLabel")}
            <input
              aria-label={t("signal.weightAria")}
              value={weights}
              disabled={busy}
              onChange={(e) => setWeights(e.target.value)}
            />
          </label>
        )}
        {method==='wls_event'&&<section className="event-weight-settings" aria-label={t('signal.eventWeights')}>
          <p className="muted small">{t('signal.eventWeightHelp')}</p>
          <label className="form-field">{t('signal.noiseMode')}<select aria-label={t("signal.noiseMode")} disabled={busy} value={weightMode} onChange={e=>setWeightMode(e.target.value as typeof weightMode)}><option value="default">{t('signal.noiseDefault')}</option><option value="shared">{t('signal.noiseShared')}</option><option value="detector">{t('signal.noiseDetector')}</option></select></label>
          {weightMode==='detector'&&<div className="channel-checks">{channels.map(channel=><label key={channel}><input type="checkbox" disabled={busy} checked={!!noiseByChannel[channel]} onChange={e=>setNoiseByChannel(old=>({...old,[channel]:e.target.checked?{...sharedNoise}:null}))}/>{t('signal.customNoiseFor',{channel:original[channel].name})}</label>)}</div>}
          {weightMode!=='default'&&<div className="matrix-table-scroll"><table className="noise-model-table"><thead><tr><th>{t('signal.noiseChannel')}</th>{noiseFields.map(key=><th key={key}>{t(`signal.noise.${key}`)}</th>)}</tr></thead><tbody>{weightMode==='shared'?noiseEditor(t('signal.allDetectors'),sharedNoise,setSharedNoise):channels.filter(channel=>noiseByChannel[channel]).map(channel=>noiseEditor(original[channel].name,noiseByChannel[channel]!,draft=>setNoiseByChannel(old=>({...old,[channel]:draft}))))}</tbody></table></div>}
          <p className="muted small">{t('signal.eventReferenceHelp')}</p>
        </section>}
        {existing?.spectral_background&&<section className="spectral-background-summary" aria-label={t('bg.saved')}><h3>{t('bg.saved')}</h3><label className="reference-auto-toggle"><input type="checkbox" disabled={busy} checked={useBackground} onChange={e=>setUseBackground(e.target.checked)}/>{t('bg.useSaved')}</label><div className="matrix-table-scroll"><table><thead><tr><th>{t('ref.detector')}</th><th>{t('bg.subtract')}</th></tr></thead><tbody>{existing.channels.map((channel,i)=><tr key={channel}><th scope="row">{original[channel].name}</th><td>{measurement(existing.spectral_background!.detector_values[i])}</td></tr>)}</tbody></table></div><p className="muted small">{t(existing.spectral_background.addback.mode==='explicit'?'bg.explicitHelp':method==='wls_event'&&channels.length>names.split(',').filter(n=>n.trim()).length?'bg.eventPolicy':'bg.lsPolicy')}</p><p className="muted small">{t('bg.order')}</p></section>}
        <p className="muted small">{t("signal.spectralLimit")}</p>
        {(localError || error) && (
          <div role="alert" className="inline-error">
            {(localError.startsWith("signal.")||localError.startsWith("paired."))
              ? t(localError)
              : diagnostic(localError || error)}
          </div>
        )}
        </div>
        <div className="modal-footer">
          <button className="button" disabled={busy} onClick={onClose}>
            {t("signal.cancel")}
          </button>
          <button
            className="button primary"
            disabled={busy||(localOnly&&!member?.own_sources.length)}
            onClick={() => void submit()}
          >
            {t("signal.applyReference")}
          </button>
        </div>
      </section>
    </div>
  );
}
