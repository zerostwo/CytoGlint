//! Explicit saved ordinary-control restoration. Raw streams remain immutable.
use crate::{ncf::NcfDescriptor, Project, Result, SourceDescriptor};
use flow_core::{
    auto_compensation::CenterMethod,
    auto_compensation_session::{ControlSelection, NegativeSelection},
    experiment_hierarchy::ControlBinding,
    ncf_compensation::{NcfCompensation, NcfMatrix},
    ncf_groups::{NcfGroups, NcfSpecimen},
    ncf_saved_state::SavedField,
    ordinary_control_ownership::{
        merge_owned_many, owned_parameters, NamedOrdinaryMatrix, OwnedContribution,
    },
    ordinary_saved::{SavedOrdinaryDonor, SavedOrdinaryRecipient, SavedOrdinaryRegistry},
    ordinary_specimen::{OrdinarySavedBaseline, OrdinarySpecimen, OrdinarySpecimenConfig},
    session::Session,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Serialize)]
pub struct OrdinaryRestoreItem {
    pub owner_group_id: i32,
    pub status: String,
    pub reason: Option<String>,
    pub donors: usize,
    pub recipients: usize,
    pub recipients_updated_on_load: usize,
}

#[derive(Debug, Serialize)]
pub struct OrdinaryRestoreReport {
    pub recipe: String,
    pub owners: Vec<OrdinaryRestoreItem>,
    pub skipped_recipients: BTreeMap<String, String>,
    pub limitations: Vec<String>,
}

struct Acquisition {
    stream: String,
    sample: String,
    source_name: String,
    descriptor: NcfDescriptor,
    model: Option<NcfCompensation>,
}

fn is_area_name(name: &str) -> bool {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width")
        || name.starts_with("Ref-L")
        || name.starts_with("Weight")
        || name.starts_with("Pressure")
    {
        return false;
    }
    if name.ends_with("-Area") || name.ends_with("_Area") {
        return true;
    }
    !name.contains("EventWidth") && name.ends_with("-A")
}

fn matrix(value: &NcfMatrix) -> Result<NamedOrdinaryMatrix> {
    if !value.disabled_parameters.is_empty()
        || !value.hidden_parameters.is_empty()
        || !value.unsupported_fields.is_empty()
    {
        return Err(
            "Saved ordinary masks/backgrounds require a lossless live model adapter".into(),
        );
    }
    let result = NamedOrdinaryMatrix {
        parameters: value.parameters.clone(),
        matrix: value.spillover()?,
    };
    result.validate()?;
    Ok(result)
}

fn applied(model: &NcfCompensation) -> Result<NamedOrdinaryMatrix> {
    if model.unmix_type != 0 {
        return Err("Saved control is not ordinary compensation".into());
    }
    matrix(
        model
            .ordinary
            .as_ref()
            .ok_or("Saved ordinary matrix is absent")?,
    )
}

fn automatic(
    model: &NcfCompensation,
    applied: &NamedOrdinaryMatrix,
) -> Result<NamedOrdinaryMatrix> {
    match &model.saved_states.auto_ordinary {
        SavedField::Missing | SavedField::Null => Ok(applied.clone()),
        SavedField::Decoded { value } => matrix(value),
        SavedField::Invalid { error } => {
            Err(format!("Saved automatic matrix is invalid: {error}").into())
        }
    }
}

fn build_owner(
    owner: i32,
    specimen: &NcfSpecimen,
    acquisitions: &[Acquisition],
    session: &Session,
) -> Result<(
    OrdinarySpecimen,
    Vec<SavedOrdinaryDonor>,
    NamedOrdinaryMatrix,
    bool,
)> {
    let SavedField::Decoded { value: rows } = &specimen.control_setup else {
        return Err("Saved ordinary control setup is unavailable".into());
    };
    let members: Vec<_> = acquisitions
        .iter()
        .filter(|a| a.descriptor.source_group_id == Some(i64::from(owner)))
        .collect();
    if members.is_empty() {
        return Err("Control specimen has no archived acquisitions".into());
    }
    let mut ids = BTreeSet::new();
    for member in &members {
        if member.descriptor.source_table != "SampleDataData"
            || !ids.insert(member.descriptor.sc_id)
        {
            return Err("Control sample has multiple acquisitions or filtered streams; explicit acquisition selection is required".into());
        }
        let model = member
            .model
            .as_ref()
            .ok_or("Control sample model is unavailable")?;
        if model.flags.need_manual_update || model.flags.need_manual_validate {
            return Err(
                "Saved control requires manual update or validation before live restoration".into(),
            );
        }
    }
    if rows
        .iter()
        .filter_map(|r| r.sample_id)
        .filter(|id| *id != 0)
        .any(|id| !ids.contains(&i64::from(id)))
    {
        return Err("Saved control setup references a sample without an unambiguous acquisition in this specimen".into());
    }
    let mut controls = vec![];
    let mut donors = vec![];
    let mut universal_negative = None;
    for member in members {
        if specimen.effective_control_type == 1 && member.source_name == "Unstained" {
            if universal_negative.is_some() {
                return Err("Multiple saved universal negative samples".into());
            }
            universal_negative = Some(NegativeSelection {
                sample_id: member.sample.clone(),
                gate_id: String::new(),
            });
            continue;
        }
        let row = rows
            .iter()
            .find(|r| {
                r.sample_id.map(i64::from) == Some(member.descriptor.sc_id)
                    && member.descriptor.sc_id != 0
            })
            .ok_or("Control specimen acquisition has no matching saved setup row")?;
        let parameter = if specimen.effective_control_type == 1 {
            let channel = row
                .fl_channel_id
                .ok_or("Instrument control row has no detector identity")?;
            // The actual stored parameter, not the row's optional display string.
            let names: Vec<_> = member
                .descriptor
                .layout
                .parameters
                .iter()
                .filter(|p| {
                    p.fl_channel_id == Some(channel)
                        && p.uncomp_type == Some(0)
                        && if specimen.flags.area_control {
                            is_area_name(&p.name)
                        } else {
                            flow_core::ncf_layout::is_height_name(&p.name)
                        }
                })
                .collect();
            if names.len() != 1 {
                return Err("Instrument control parameter is missing or ambiguous".into());
            }
            names[0].name.clone()
        } else {
            row.parameter
                .clone()
                .ok_or("General control row has no saved parameter")?
        };
        if specimen.effective_control_type == 2 && parameter == "Universal Negative" {
            if universal_negative.is_some() {
                return Err("Multiple saved universal negative samples".into());
            }
            universal_negative = Some(NegativeSelection {
                sample_id: member.sample.clone(),
                gate_id: String::new(),
            });
            continue;
        }
        let model = member.model.as_ref().unwrap();
        let current = applied(model)?;
        let auto = automatic(model, &current)?;
        let data = &session
            .samples
            .iter()
            .find(|s| s.id == member.sample)
            .ok_or("Missing imported control sample")?
            .original;
        current.to_sample_model(data)?;
        auto.to_sample_model(data)?;
        controls.push(ControlSelection {
            parameter,
            sample_id: member.sample.clone(),
            positive_gate_id: String::new(),
            negative_gate_id: None,
            statistic: if specimen.flags.median_control {
                CenterMethod::Median
            } else {
                CenterMethod::Mean
            },
        });
        donors.push(SavedOrdinaryDonor {
            sample_id: member.sample.clone(),
            applied: current,
            automatic: Some(auto),
            manual: row.flag_manual_cal.unwrap_or(false),
        });
    }
    if donors.is_empty() {
        return Err("No stained ordinary controls can be restored".into());
    }
    let owner_model = specimen
        .compensation
        .as_ref()
        .ok_or("Saved owner model is unavailable")?;
    // Empty owner domains require source sample ordering which is not projected yet.
    let seed = applied(owner_model)?;
    let auto_seed = automatic(owner_model, &seed)?;
    if seed.parameters != auto_seed.parameters {
        return Err("Saved owner applied and automatic domains differ".into());
    }
    let contributions = controls
        .iter()
        .zip(&donors)
        .map(|(c, d)| {
            Ok(OwnedContribution {
                owned_parameters: owned_parameters(
                    &c.parameter,
                    &d.applied.parameters,
                    &seed.parameters,
                )?,
                model: d.applied.clone(),
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let mut owned = BTreeSet::new();
    if contributions
        .iter()
        .flat_map(|c| &c.owned_parameters)
        .any(|p| !owned.insert(p))
    {
        return Err(
            "Overlapping saved control columns require native sample-order recovery".into(),
        );
    }
    let aggregate = merge_owned_many(&seed, &contributions)?;
    let changed = aggregate.parameters != seed.parameters || !aggregate.operator_equal(&seed)?;
    let group = OrdinarySpecimen {
        id: format!("ncf-ordinary-{owner}"),
        parameters: seed.parameters.clone(),
        config: OrdinarySpecimenConfig {
            node_id: format!("ncf-group-{owner}"),
            controls,
            universal_negative,
            empty_population_policy: Default::default(),
            reset_missing_negative: false,
        },
        saved_baseline: Some(OrdinarySavedBaseline {
            applied_seed: seed,
            automatic_seed: auto_seed,
            populations_configured: false,
        }),
    };
    Ok((
        group,
        donors,
        aggregate,
        owner_model.flags.link_expired || (changed && owner_model.flags.enable_link),
    ))
}

/// Adopt only source-resolved groups. Unresolved groups retain their independent
/// applied snapshots and an explicit diagnostic; never bind a guessed donor.
pub(crate) fn restore(
    project: &Project,
    session: &mut Session,
    stream_samples: &BTreeMap<String, String>,
) -> Result<OrdinaryRestoreReport> {
    let mut report = OrdinaryRestoreReport { recipe: "ncf-live-ordinary-v1".into(), owners: vec![], skipped_recipients: BTreeMap::new(), limitations: vec![
        "Saved ordinary models and supported links restored without fitting populations; configure actual control gates before recalculation".into(),
        "Spectral control registries, calibration/postgain synchronization and original gates/layouts are not restored by this adapter".into(),
        "Ambiguous acquisitions, masked models, empty owner domains and unresolved control rosters remain independent snapshots with diagnostics".into(),
    ] };
    let Some(first) = stream_samples.keys().next() else {
        return Err("Missing imported streams".into());
    };
    let groups = project
        .ncf_group_report(first)?
        .groups
        .ok_or("Saved NCF hierarchy is unavailable for live restoration")?;
    let mut acquisitions = vec![];
    // This helper only runs during fresh import, before source names are editable.
    let source_names: BTreeMap<_, _> = project
        .samples()?
        .into_iter()
        .map(|s| (s.stream_id, s.name))
        .collect();
    for (stream, sample) in stream_samples {
        let SourceDescriptor::Ncf(descriptor) = project.descriptor(stream)? else {
            return Err("Expected NCF stream".into());
        };
        acquisitions.push(Acquisition {
            stream: stream.clone(),
            sample: sample.clone(),
            source_name: source_names[stream].clone(),
            descriptor: *descriptor,
            model: project.ncf_model_report(stream)?.model,
        });
    }
    // Persist acquisition constraints before installing links so later scope
    // publication cannot silently link a recipient rejected during import.
    // Control membership remains a dynamic hierarchy property, not this policy.
    for acquisition in &acquisitions {
        let graph = project.ncf_graph(&acquisition.stream, &acquisition.descriptor)?;
        let mut eligibility = match flow_core::ncf_link_eligibility::inspect_graph(&graph) {
            Ok(value) => serde_json::to_value(value)?,
            Err(error) => serde_json::json!({"status":"unknown","reasons":[error]}),
        };
        if acquisitions
            .iter()
            .filter(|a| a.descriptor.sc_id == acquisition.descriptor.sc_id)
            .count()
            != 1
        {
            eligibility["status"] = serde_json::json!("unknown");
            eligibility["reasons"]
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!(
                    "Explicit acquisition selection is required"
                ));
        }
        let sample = session
            .samples
            .iter_mut()
            .find(|s| s.id == acquisition.sample)
            .ok_or("Missing imported sample")?;
        let mut provenance: serde_json::Value =
            serde_json::from_str(&sample.original.metadata[super::ncf_workspace::METADATA_KEY])?;
        provenance["ordinary_link_eligibility"] = eligibility;
        sample.original.metadata.insert(
            super::ncf_workspace::METADATA_KEY.into(),
            provenance.to_string(),
        );
    }
    let mut registry = SavedOrdinaryRegistry {
        hierarchy: session
            .experiment_hierarchy
            .clone()
            .ok_or("Missing imported hierarchy")?,
        specimens: vec![],
        donors: vec![],
        recipients: vec![],
    };
    let mut aggregates = BTreeMap::new();
    // Preserve the first enabled native child even when it cannot be restored.
    // Never let a later supported owner silently replace that authority.
    let mut first_enabled = BTreeMap::new();
    for node in &groups.nodes {
        if node.specimen.as_ref().is_some_and(|s| {
            (1..=4).contains(&s.effective_control_type) && s.saved_enable_link == Some(true)
        }) {
            first_enabled.entry(node.parent_id).or_insert(node.id);
        }
    }
    for node in &groups.nodes {
        let Some(specimen) = node
            .specimen
            .as_ref()
            .filter(|s| matches!(s.effective_control_type, 1 | 2))
        else {
            continue;
        };
        let built = build_owner(node.id, specimen, &acquisitions, session).and_then(
            |(group, donors, aggregate, expired)| {
                let mut candidate = registry.clone();
                let h = candidate
                    .hierarchy
                    .nodes
                    .iter_mut()
                    .find(|h| h.id == group.config.node_id)
                    .ok_or("Missing imported owner node")?;
                h.control = Some(ControlBinding::OrdinarySpecimen {
                    specimen_id: group.id.clone(),
                });
                h.scope_enabled = first_enabled.get(&node.parent_id) == Some(&node.id);
                candidate.specimens.push(group);
                let count = donors.len();
                candidate.donors.extend(donors);
                session
                    .clone()
                    .install_saved_ordinary_registry(candidate.clone())?;
                registry = candidate;
                Ok((aggregate, expired, count))
            },
        );
        match built {
            Ok((aggregate, expired, donors)) => {
                aggregates.insert(node.id, (aggregate, expired));
                report.owners.push(OrdinaryRestoreItem {
                    owner_group_id: node.id,
                    status: "restored".into(),
                    reason: None,
                    donors,
                    recipients: 0,
                    recipients_updated_on_load: 0,
                });
            }
            Err(e) => report.owners.push(OrdinaryRestoreItem {
                owner_group_id: node.id,
                status: "snapshot_only".into(),
                reason: Some(e.to_string()),
                donors: 0,
                recipients: 0,
                recipients_updated_on_load: 0,
            }),
        }
    }
    for acquisition in &acquisitions {
        if !acquisition
            .model
            .as_ref()
            .is_some_and(|m| m.flags.enable_link)
        {
            continue;
        }
        let member = acquisition
            .descriptor
            .source_group_id
            .and_then(|id| groups.nodes.iter().find(|g| i64::from(g.id) == id));
        if member
            .and_then(|g| g.specimen.as_ref())
            .is_some_and(|s| s.flags.control || s.effective_control_type != 0)
        {
            continue;
        }
        let result = if acquisitions.iter().filter(|a| a.descriptor.sc_id == acquisition.descriptor.sc_id).count() != 1 {
            Err("Recipient has multiple acquisitions or filtered streams; explicit acquisition selection is required".into())
        } else { recipient(project, session, &groups, acquisition, &aggregates) }.and_then(|(owner, current, updated)| {
            let candidate = SavedOrdinaryRecipient { sample_id: acquisition.sample.clone(), specimen_id: format!("ncf-ordinary-{owner}"), applied: current };
            let mut trial = registry.clone();
            trial.recipients.push(candidate.clone());
            session.clone().install_saved_ordinary_registry(trial)?;
            registry.recipients.push(candidate);
            Ok((owner, updated))
        });
        match result {
            Ok((owner, updated)) => {
                let item = report
                    .owners
                    .iter_mut()
                    .find(|r| r.owner_group_id == owner)
                    .unwrap();
                item.recipients += 1;
                item.recipients_updated_on_load += usize::from(updated);
            }
            Err(e) => {
                report
                    .skipped_recipients
                    .insert(acquisition.sample.clone(), e.to_string());
            }
        }
    }
    if !registry.specimens.is_empty() {
        session.install_saved_ordinary_registry(registry)?;
    }
    Ok(report)
}

fn recipient(
    project: &Project,
    session: &Session,
    groups: &NcfGroups,
    a: &Acquisition,
    aggregates: &BTreeMap<i32, (NamedOrdinaryMatrix, bool)>,
) -> Result<(i32, NamedOrdinaryMatrix, bool)> {
    let model = a
        .model
        .as_ref()
        .ok_or("Saved recipient model is unavailable")?;
    if model.unmix_type != 0 {
        return Err("Saved spectral recipient requires spectral control restoration".into());
    }
    let eligibility = flow_core::ncf_link_eligibility::inspect_graph(
        &project.ncf_graph(&a.stream, &a.descriptor)?,
    )?;
    if eligibility.status != flow_core::ncf_link_eligibility::NcfLinkEligibilityStatus::Eligible {
        return Err(format!(
            "Saved recipient eligibility is {:?}: {}",
            eligibility.status,
            eligibility.reasons.join("; ")
        )
        .into());
    }
    let group = i32::try_from(
        a.descriptor
            .source_group_id
            .ok_or("Recipient has no saved specimen")?,
    )?;
    let owner = groups
        .linked_control_for(group)?
        .ok_or("Recipient has no saved enabled owner")?;
    let (aggregate, owner_expired) = aggregates
        .get(&owner)
        .ok_or("Saved recipient owner was not restored")?;
    let updated = *owner_expired || model.flags.link_expired;
    let current = if updated {
        aggregate.clone()
    } else {
        applied(model)?
    };
    let data = &session
        .samples
        .iter()
        .find(|s| s.id == a.sample)
        .ok_or("Missing imported recipient")?
        .original;
    current.to_sample_model(data)?;
    aggregate.to_sample_model(data)?;
    Ok((owner, current, updated))
}
