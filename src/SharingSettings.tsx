import { askConfirmation } from "./ask-confirmation";
import TransferDialog from './TransferDialog';
import {compensationTargets,controlScope,sharingSelection,type CompensationAction} from './compensation-tree';
import {useOrdinaryGainCheck} from './OrdinaryGainCheck';
import CopyTargetCalibration from './CopyTargetCalibration';
import {copyCalibrationSupported,copyCalibrationOverrides,nativeCopySource} from './copy-calibration';
import {targetsHaveCompensationSource,hierarchyPath,specimenForSample} from './experiment-hierarchy';
import { useI18n } from "./i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import * as bridge from "./bridge";
import type { CompensationCopySource, Sample, Workspace } from "./types";

export function specimenSourceValue(source:Pick<CompensationCopySource,'kind'|'id'>,samples:Sample[]):string {
  let value=`specimen:${source.kind}:${source.id}`;
  while(samples.some(sample=>sample.id===value))value=`:${value}`;
  return value;
}

export function SharingTargetStatus({sample,workspace,selected,group}:{sample:Sample;workspace:Workspace;selected:boolean;group:string}) {
  const {t,diagnostic}=useI18n();
  const spectral=sample.spectral_control;
  const specimenId=sample.ordinary_source?.specimen_id;
  const specimenName=specimenId&&workspace.experiment_hierarchy?.nodes.find(n=>n.control?.kind==='ordinary_specimen'&&n.control.specimen_id===specimenId)?.name;
  const status=specimenId?t('signal.linkedTo',{name:specimenName||specimenId}):spectral?t('signal.spectralSharedMember',{name:workspace.spectral_specimens?.find(specimen=>specimen.id===spectral.specimen_id)?.config.name??spectral.specimen_id}):sample.compensation_source_id?t('signal.linkedTo',{name:workspace.samples.find(source=>source.id===sample.compensation_source_id)?.name??sample.compensation_source_id}):t('signal.independentMatrix');
  return <span><strong>{sample.name}</strong><small>{t('signal.sampleGroupStatus',{group,status})}</small>
    {sample.compensation_copy?.can_receive===false&&<small className="inline-warning">{t('signal.copyUnavailable')}: {diagnostic(sample.compensation_copy.receive_error??'Control samples cannot receive pasted compensation; edit their control setup instead')}</small>}
    {selected&&spectral&&sample.compensation_copy?.can_receive===true&&<small className="muted" role="status">{t('signal.copyLeavesSpectral')}</small>}
  </span>;
}

export default function SharingSettings({
  workspace,
  busy,
  error,
  run,
  onClose,
  initialSource,
  reviewTransfers,
}: {
  workspace: Workspace;
  busy: boolean;
  error: string;
  run: (action: () => Promise<Workspace>, message?: string) => Promise<boolean>;
  onClose: () => void;
  reviewTransfers?:boolean;
  initialSource?: Pick<CompensationCopySource,'kind'|'id'>;
}) {
  const { t, diagnostic,locale } = useI18n();
  const [sourceId, setSource] = useState(()=>initialSource&&workspace.compensation_copy_sources?.some(source=>source.kind===initialSource.kind&&source.id===initialSource.id)?specimenSourceValue(initialSource,workspace.samples):workspace.active_id ?? ""),
    [targets, setTargets] = useState<string[]>([]),
    [requestedScope, setScope] = useState<"all" | "reference" | "residual">("all"),
    [group, setGroup] = useState(
      workspace.samples.find((s) => s.id === workspace.active_id)
        ?.compensation_group ?? "",
    );
  const [calibrationDrafts,setCalibrationDrafts]=useState<Record<string,string>>({});
  const specimenSource=workspace.compensation_copy_sources?.find(source=>specimenSourceValue(source,workspace.samples)===sourceId);
  const controlRevision = useRef(0);
  useLayoutEffect(() => {
    controlRevision.current++;
  }, [workspace, sourceId, busy]);
  const source = specimenSource?undefined:workspace.samples.find((s) => s.id === sourceId),
    ordinary = specimenSource?specimenSource.kind==='ordinary_specimen':source?.compensation_state?.method === "compensation";
  const [review,reviewSelection]=useState<CompensationAction>();
  const eligible=reviewTransfers&&ordinary&&source?compensationTargets(workspace,workspace.samples.map(s=>s.id),source.id):[];
  const selection=sharingSelection(workspace,targets);
  const mixed=!!reviewTransfers&&selection.mixed;
  const reviewOrdinary=reviewTransfers&&ordinary&&source&&selection.allOrdinary;
  const blockOrdinary=!!reviewTransfers&&ordinary&&!!source&&mixed;
  const gainCheck=useOrdinaryGainCheck(workspace,ordinary,source,specimenSource?.id,targets);
  const residualOnly=source?.fcs_only_unmixed===true||workspace.samples.some(sample=>targets.includes(sample.id)&&sample.fcs_only_unmixed===true);
  const scope=residualOnly?'residual':reviewTransfers&&ordinary?'all':requestedScope;
  const nativeCopy=scope!=='residual'&&nativeCopySource(source,workspace,specimenSource?.kind==='spectral_specimen'?specimenSource.id:undefined);
  const canSetCalibration=!nativeCopy&&copyCalibrationSupported(source,!!specimenSource,scope);
  const copyDetectors=(source?.compensation_state?.channels??[]).map(index=>source?.original_channels[index]?.name).filter((name):name is string=>!!name);
  const sourceCanCopy=specimenSource?specimenSource.can_copy:!!source?.compensation_state&&source.compensation_copy?.can_copy!==false;
  const sourceCopyError=!sourceCanCopy?(specimenSource?(specimenSource.copy_error??t('signal.copySourceUnavailable')):source?.compensation_copy?.copy_error??'Source sample has no compensation model to copy'):null;
  const blockedCopyTargets=workspace.samples.filter(sample=>targets.includes(sample.id)&&(scope==='residual'?sample.compensation_copy?.can_receive_residual===false:sample.compensation_copy?.can_receive===false));
  const controlNode=workspace.experiment_hierarchy?.nodes.find(node=>node.control?.kind==='ordinary'&&node.control.source_id===sourceId);
  const scopeEnabled=controlNode?.scope_enabled===true;
  const targetsInScope=targetsHaveCompensationSource(workspace,sourceId,targets);
  const groupLabel=(id:string)=>{
    const sample=workspace.samples.find(s=>s.id===id);
    if(workspace.explicit_experiment_hierarchy){const hierarchy=workspace.experiment_hierarchy;const specimen=hierarchy&&specimenForSample(hierarchy,id);return hierarchy&&specimen?hierarchyPath(hierarchy,specimen):t('tree.specimen');}
    return sample?.compensation_group||t('signal.defaultGroup');
  };
  return (
    <div className="modal-backdrop">
      <section
        className="modal compensation-modal sharing-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sharing-title"
      >
        <div className="modal-heading">
          <div>
            <span className="eyebrow">{t("signal.authority")}</span>
            <h2 id="sharing-title">{t("signal.sharingTitle")}</h2>
          </div>
          <div className="modal-heading-actions">
            <button
              className="icon-button"
              aria-label={t("signal.closeSharing")}
              disabled={busy}
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <details className="mt-help">
          <summary>{locale==="zh-CN"?"复制与链接说明":"How copying and linking work"}</summary>
          <p className="muted">{t(specimenSource?(ordinary?'signal.ordinarySpecimenCopyHint':'signal.spectralSpecimenCopyHint'):"signal.sharingDescription")}</p>
          {!specimenSource&&workspace.explicit_experiment_hierarchy&&<>
            <p className="muted">{t("tree.sharingHelp")}</p>
            <p className="muted">{t("tree.scopeHelp")}</p>
          </>}
        </details>
        <label className="form-field">
          {t("signal.sourceSample")}
          <select
            aria-label={t("signal.sourceSampleAria")}
            value={sourceId}
            disabled={busy}
            onChange={(e) => {
              setSource(e.target.value);
              if(workspace.compensation_copy_sources?.some(source=>source.kind==='ordinary_specimen'&&specimenSourceValue(source,workspace.samples)===e.target.value))setScope('all');
              setTargets((t) => t.filter((id) => id !== e.target.value));
              setGroup(
                workspace.samples.find((s) => s.id === e.target.value)
                  ?.compensation_group ?? "",
              );
            }}
          >
            <optgroup label={t('signal.sampleSources')}>{workspace.samples.map((s) => (
              <option key={s.id} value={s.id}>
                {s.compensation_control
                  ? t("signal.controlSample", { name: s.name })
                  : s.name}
              </option>
            ))}</optgroup>
            {(['ordinary_specimen','spectral_specimen'] as const).map(kind=>{const sources=workspace.compensation_copy_sources?.filter(source=>source.kind===kind)??[];return sources.length>0&&<optgroup key={kind} label={t(kind==='ordinary_specimen'?'signal.ordinarySpecimenSources':'signal.spectralSpecimenSources')}>{sources.map(source=><option key={source.id} value={specimenSourceValue(source,workspace.samples)}>{source.name}</option>)}</optgroup>;})}
          </select>
        </label>
        {sourceCopyError&&<p className="inline-warning" role="status">{specimenSource?.name??source?.name}: {diagnostic(sourceCopyError)}</p>}
        {reviewTransfers&&ordinary&&source&&<div className="mt-selection">
          <button type="button" className="button compact" disabled={busy||!eligible.length} onClick={()=>setTargets(eligible)}>{locale==="zh-CN"?"全选普通样本":"All ordinary samples"}</button>
          {controlNode&&<button type="button" className="button compact" disabled={busy} onClick={()=>setTargets(controlScope(workspace,sourceId))}>{locale==="zh-CN"?"同组样本":"Control group"}</button>}
          <button type="button" className="button compact" disabled={busy||!targets.length} onClick={()=>setTargets([])}>{locale==="zh-CN"?"清空选择":"Clear selection"}</button>
          <span>{targets.length} / {workspace.samples.length-1}</span>
        </div>}
        <div className="sharing-list">
          {workspace.samples
            .filter((s) => !!specimenSource||s.id !== sourceId)
            .map((s) => (
              <label key={s.id}>
                <input
                  type="checkbox"
                  checked={targets.includes(s.id)}
                  disabled={busy}
                  onChange={() =>
                    setTargets((t) =>
                      t.includes(s.id)
                        ? t.filter((id) => id !== s.id)
                        : [...t, s.id],
                    )
                  }
                />
                <SharingTargetStatus sample={s} workspace={workspace} selected={targets.includes(s.id)} group={groupLabel(s.id)}/>
              </label>
            ))}
        </div>
        {mixed&&<div className="mt-mixed" role="alert">
          {locale==="zh-CN"?"普通样本请与对照或光谱样本分开选择。":"Select ordinary samples separately from controls or spectral samples."}
        </div>}
        {!review&&gainCheck.panel}
        {review&&<TransferDialog workspace={workspace} action={review} run={run} busy={busy}
          reviewedGains={review.kind==="paste"||review.kind==="link"?gainCheck:undefined}
          close={()=>reviewSelection(undefined)}/>}
        {!specimenSource&&<>{!workspace.explicit_experiment_hierarchy&&<div className="sharing-group">
          <label className="form-field">
            {t("signal.groupName")}
            <input
              aria-label={t("signal.groupNameAria")}
              value={group}
              disabled={busy}
              onChange={(e) => setGroup(e.target.value)}
            />
          </label>
          <button
            className="button"
            disabled={busy || !group.trim()}
            onClick={() =>
              void run(
                () =>
                  bridge.setCompensationGroup(
                    [sourceId, ...targets],
                    group.trim(),
                  ),
                t("signal.groupUpdated"),
              )
            }
          >
            {t("signal.setGroup")}
          </button>
        </div>
        }
        {workspace.explicit_experiment_hierarchy&&<div className="sharing-scope">
          {controlNode&&<p>{t(scopeEnabled?'tree.scopeOn':'tree.scopeOff')}</p>}
          <button className="button" disabled={busy||!ordinary||!controlNode} onClick={()=>reviewTransfers&&source
            ?reviewSelection({kind:scopeEnabled?"unpublish":"publish",source:sourceId,ids:controlScope(workspace,sourceId)})
            :void run(()=>bridge.setCompensationScope(sourceId,!scopeEnabled))}>{t(scopeEnabled?'tree.disableScope':'tree.enableScope')}</button>
          {!targetsInScope&&<p className="inline-warning">{t('tree.scopeTargetHelp')}</p>}
        </div>}
        <div className="sharing-actions">
          <button
            className="button"
            disabled={busy || !ordinary}
            onClick={async (event) => {
              if (source && !source.compensation_control && !workspace.explicit_experiment_hierarchy) {
                const previous = workspace.samples.filter(s => s.compensation_control && s.compensation_group === source.compensation_group);
                const ids = new Set(previous.map(s => s.id));
                const count = workspace.samples.filter(s => s.compensation_source_id && ids.has(s.compensation_source_id)).length;
                const names = previous.map(s => s.display_name || s.name).join(", ");
                const zh = locale === "zh-CN";
                const revision = controlRevision.current;
                if (previous.length && !(await askConfirmation(zh
                  ? "替换对照 " + names + "？将解除 " + count + " 个链接，保留现有矩阵。"
                  : "Replace " + names + " as control? " + count + " links will be removed. Current matrices will be kept.",
                  { title: zh ? "替换补偿对照" : "Replace compensation control",
                    action: zh ? "替换" : "Replace", zh, danger: true, owner: event.currentTarget },
                ))) return;
                if (revision !== controlRevision.current) return;
              }
              void run(() => bridge.setCompensationControl(sourceId), t("signal.controlUpdated"));
            }}
          >
            {t("signal.setControl")}
          </button>
          <button
            className="button"
            disabled={
              busy ||
              !source?.compensation_control ||
              (!!reviewTransfers&&!selection.allOrdinary) ||
              !ordinary ||
              !targets.length ||
              !targetsInScope ||
              gainCheck.blocked
            }
            onClick={() => reviewOrdinary ? reviewSelection({kind:"link",source:sourceId,ids:targets}) :
              void run(
                () => bridge.shareCompensation(sourceId, targets, "link"),
                t("signal.linksCreated"),
              )
            }
          >
            {t("signal.linkSelected")}
          </button>
          <button
            className="button"
            disabled={busy || !targets.length || (!!reviewTransfers && (mixed || !selection.linked.length))}
            onClick={() => reviewTransfers&&selection.allOrdinary
              ? reviewSelection({kind:"unlink",ids:selection.linked}) :
              void run(
                () => bridge.unlinkCompensation(targets),
                t("signal.linksRemoved"),
              )
            }
          >
            {t("signal.unlinkSelected")}
          </button>
        </div>
        </>}
        {!(reviewTransfers&&ordinary&&!residualOnly)&&<label className="form-field">
          {t("signal.copyScope")}
          <select
            aria-label={t("signal.copyScopeAria")}
            value={scope}
            disabled={busy||residualOnly||!!specimenSource&&ordinary}
            onChange={(e) => setScope(e.target.value as typeof scope)}
          >
            <option value="all">{t("signal.entireModel")}</option>
            <option value="reference">{t("signal.referenceOnly")}</option>
            <option value="residual">{t("signal.residualScope")}</option>
          </select>
        </label>}
        {residualOnly&&<p className="muted small" role="status">{t("fcsImport.residualCopyOnly")}</p>}
        {!ordinary && !residualOnly && (
          <p className="muted small">{t("signal.spectralCopyHint")}</p>
        )}
        {nativeCopy&&<section aria-label={t('signal.copyAcquisitionTitle')}>
          <h3>{t('signal.copyAcquisitionTitle')}</h3>
          <p className="muted small">{t('signal.nativeCopyHelp')}</p>
          {workspace.samples.filter(sample=>targets.includes(sample.id)).map(sample=><p key={sample.id} className={sample.native_acquisition?'muted small':'alert warning'} role="status">{sample.name}: {t(sample.native_acquisition?'signal.nativeAcquisitionRetained':'signal.nativeAcquisitionMissing')}</p>)}
        </section>}
        {canSetCalibration&&<section aria-label={t('signal.copyAcquisitionTitle')}>
          <h3>{t('signal.copyAcquisitionTitle')}</h3>
          <p className="muted small">{t('signal.copyAcquisitionHelp')}</p>
          {!source?.compensation_palette?.frozen?.calibration_context&&<p className="alert warning" role="status">{t('signal.copiedCalibrationUnknown')}</p>}
          {!targets.length&&<p className="muted small">{t('signal.copyAcquisitionSelectTargets')}</p>}
          {workspace.samples.filter(sample=>targets.includes(sample.id)).map(sample=><CopyTargetCalibration key={`${sourceId}:${sample.id}`} sample={sample} workspace={workspace} detectors={copyDetectors} draft={calibrationDrafts[sample.id]} disabled={busy} onChange={value=>setCalibrationDrafts(previous=>({...previous,[sample.id]:value}))} onDiscard={()=>setCalibrationDrafts(previous=>{const next={...previous};delete next[sample.id];return next;})}/>)}
        </section>}
        {error && (
          <div role="alert" className="inline-error">
            {diagnostic(error)}
          </div>
        )}
        <div className="modal-footer">
          <button className="button" disabled={busy} onClick={onClose}>
            {t("signal.close")}
          </button>
          <button
            className="button primary"
            disabled={
              busy ||
              !sourceCanCopy ||
              blockOrdinary ||
              gainCheck.blocked ||
              blockedCopyTargets.length>0 ||
              !targets.length ||
              (ordinary && scope !== "all")
            }
            onClick={() => void(async()=>{
              if(reviewOrdinary&&scope==="all"){reviewSelection({kind:"paste",source:sourceId,ids:targets});return;}
              if(await run(
                () => specimenSource?bridge.copySpecimenCompensation(specimenSource.kind,specimenSource.id,targets,scope):bridge.shareCompensation(sourceId, targets, "copy", scope,copyCalibrationOverrides(targets,calibrationDrafts,canSetCalibration)),
                t("signal.modelCopied"),
              ))setCalibrationDrafts(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>!targets.includes(id))));
            })()}
          >
            {t("signal.copySelected")}
          </button>
        </div>
      </section>
    </div>
  );
}
