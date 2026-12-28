//! NCF acquisition snapshots with exact sources retained in the same file.
//! Snapshot import is independent; explicit restore actions adopt proven saved bindings.
use crate::{workspace, Project, Result, SourceDescriptor};
use flow_core::{
    experiment_hierarchy::{ExperimentHierarchy, HierarchyKind, HierarchyNode},
    model::{Channel, Dataset},
    ncf_compensation::NcfMatrix,
    session::Session,
    typed_fcs::BatchLimits,
};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
};

pub const METADATA_KEY: &str = "$FLOWFORGE_NCF_SNAPSHOT";

#[derive(Debug, Serialize)]
pub struct NcfWorkspaceImport {
    pub recipe: String,
    pub samples: usize,
    pub source_streams: Vec<String>,
    pub applied_matrices: usize,
    pub retained_words: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ordinary_restoration: Option<crate::ncf_workspace_ordinary::OrdinaryRestoreReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spectral_restoration: Option<crate::ncf_workspace_spectral_restore::SpectralRestoreReport>,
}

/// Build a fully staged artifact. Failure never replaces the source or destination.
pub fn import_new(source: &Path, destination: &Path) -> Result<NcfWorkspaceImport> {
    import_with_policy(source, destination, false, false)
}

/// Explicitly restore supported ordinary control registries and saved links.
pub fn import_live_ordinary(source: &Path, destination: &Path) -> Result<NcfWorkspaceImport> {
    import_with_policy(source, destination, true, false)
}

/// Explicitly restore supported native spectral control owners and local models.
pub fn import_live_spectral(source: &Path, destination: &Path) -> Result<NcfWorkspaceImport> {
    import_with_policy(source, destination, false, true)
}

fn import_with_policy(
    source: &Path,
    destination: &Path,
    restore_ordinary: bool,
    restore_spectral: bool,
) -> Result<NcfWorkspaceImport> {
    if destination.exists() {
        return Err("NCF workspace destination already exists; choose a new file".into());
    }
    let parent = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let temporary = tempfile::tempdir_in(parent)?;
    let staged = temporary.path().join("import.flowforge");
    let mut project = Project::create_workspace(&staged)?;
    let streams = project.import_ncf_path(source, BatchLimits::default(), |_| true)?;
    let mut total = 0usize;
    for stream in &streams {
        let d = project.descriptor(stream)?;
        let words = usize::try_from(d.events())?
            .checked_mul(d.channel_count())
            .ok_or("NCF workspace size overflow")?;
        total = total
            .checked_add(words)
            .ok_or("NCF workspace size overflow")?;
        if total > workspace::MAX_WORKSPACE_WORDS {
            return Err("NCF workspace exceeds 100000000 scalar values; use the source converter for larger files".into());
        }
    }
    if streams.is_empty() {
        return Err("NCF contains no recoverable acquisition streams".into());
    }
    let names: BTreeMap<_, _> = project
        .samples()?
        .into_iter()
        .map(|s| (s.stream_id, s.name))
        .collect();
    let mut session = Session::default();
    let mut hierarchy = ExperimentHierarchy {
        name: "NCF snapshot".into(),
        nodes: vec![],
    };
    let mut assigned = vec![];
    let mut applied_matrices = 0;
    let mut control_reports = BTreeMap::<i32, serde_json::Value>::new();
    let mut stream_samples = BTreeMap::new();
    for stream in &streams {
        let SourceDescriptor::Ncf(d) = project.descriptor(stream)? else {
            return Err("Expected NCF stream".into());
        };
        let report = project.ncf_model_report(stream)?;
        if d.layout.only_unmixed_data {
            return Err("NCF workspace import requires detector data; pre-unmixed sources remain available through the source converter".into());
        }
        if report.projection_status == "invalid" {
            return Err("NCF saved applied model is invalid; no workspace was created".into());
        }
        let mut columns = Vec::with_capacity(d.layout.stored_names.len());
        for channel in 0..d.layout.stored_names.len() {
            let mut values = Vec::with_capacity(usize::try_from(d.events)?);
            for first in (0..d.events).step_by(65_536) {
                let count = (d.events - first).min(65_536) as usize;
                let (block, _) =
                    project.read_ncf_derived(stream, "decoded", channel, first, count)?;
                values.extend(
                    block
                        .bytes()
                        .chunks_exact(4)
                        .map(|w| f32::from_le_bytes(w.try_into().unwrap())),
                );
            }
            columns.push(values);
        }
        let display_labels = flow_core::ncf_layout::display_labels(&project.ncf_graph(stream, &d)?, &d.layout);
        let channels = d
            .layout
            .stored_channels
            .iter()
            .zip(&columns)
            .zip(display_labels)
            .map(|((c, values), label)| Channel {
                name: c.name.clone(),
                label: label.unwrap_or_else(|| c.name.clone()),
                range: c
                    .range
                    .filter(|r| r.is_finite() && *r > 0.)
                    .unwrap_or_else(|| {
                        values
                            .iter()
                            .filter(|v| v.is_finite())
                            .fold(1_f64, |a, v| a.max(f64::from(*v).abs()))
                    }),
            })
            .collect();
        let group = project.ncf_group_report(stream)?;
        let spectral = report.model.as_ref().is_some_and(|m| m.unmix_type != 0);
        let mut provenance = json!({"recipe":if spectral {"ncf-spectral-workspace-snapshot-v1"}else{"ncf-ordinary-workspace-snapshot-v1"},"stream_id":stream,"source_sha256":report.source_sha256,"graph_sha256":report.graph_sha256,"document_sha256":report.document_sha256,"source_table":d.source_table,"sc_id":d.sc_id,"sd_id":d.sd_id,"group_id":d.source_group_id,"input":"decoded-f32","original_source_words":"retained-in-native-container","model":"independent-saved-sample-matrix","controls_links_gates_layout":"not-adopted"});
        provenance["source_sample_name"] = serde_json::to_value(&d.source_sample_name)?;
        provenance["source_acquisition_time"] = serde_json::to_value(&d.source_acquisition_time)?;
        provenance["saved_acquisition_calibration"] =
            serde_json::to_value(project.ncf_acquisition_calibration_report(stream)?)?;
        let effective = match project.ncf_effective_acquisition_report(stream) {
            Ok(value) => flow_core::ncf_saved_state::SavedField::Decoded { value },
            Err(error) => flow_core::ncf_saved_state::SavedField::Invalid {
                error: error.to_string(),
            },
        };
        let native_acquisition = match &effective {
            flow_core::ncf_saved_state::SavedField::Decoded { value } => {
                Some(crate::ncf_acquisition::native_sample_acquisition(value))
            }
            _ => None,
        };
        provenance["saved_effective_acquisition"] = serde_json::to_value(effective)?;
        if group.groups.as_ref().is_some_and(|groups| {
            groups.nodes.iter().any(|node| {
                Some(i64::from(node.id)) == d.source_group_id
                    && node
                        .specimen
                        .as_ref()
                        .is_some_and(|s| matches!(s.effective_control_type, 3 | 4))
            })
        }) {
            let preparation = match project.ncf_control_load_report(stream) {
                Ok(value) => flow_core::ncf_saved_state::SavedField::Decoded { value },
                Err(error) => flow_core::ncf_saved_state::SavedField::Invalid {
                    error: error.to_string(),
                },
            };
            provenance["saved_control_load_preparation"] = serde_json::to_value(preparation)?;
        }
        if control_reports.is_empty() {
            if let Some(groups) = &group.groups {
                for node in groups.nodes.iter().filter(|n| n.specimen.is_some()) {
                    control_reports.insert(
                        node.id,
                        serde_json::to_value(project.ncf_control_setup_report(stream, node.id)?)?,
                    );
                }
            }
        }
        // Include both this specimen's status and every explicit reference from
        // another saved owner. A reference is provenance, not an active role.
        let owners: Vec<_> = control_reports
            .iter()
            .filter_map(|(owner, setup)| {
                let rows: Vec<_> = setup["rows"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|row| {
                        d.sc_id != 0
                            && ["sample_id", "neg_sample_id", "pos_sample_id"]
                                .iter()
                                .any(|field| row["saved"][field].as_i64() == Some(d.sc_id))
                    })
                    .collect();
                (Some(*owner) == group.specimen_group_id || !rows.is_empty()).then(|| json!({
                "owner_group_id":owner,"effective_control_type":setup["effective_control_type"],
                "status":setup["status"],"error":setup["error"],"rows":rows,
                "spectral_library_setup":setup["spectral_library_setup"]
            }))
            })
            .collect();
        provenance["saved_control_setup"] = json!({
            "recipe":"ncf-saved-control-roles-v1","active":false,
            "specimen_group_id":group.specimen_group_id,"owners":owners
        });
        let spectral_report = if spectral {
            let spectral_report = project.ncf_spectral_report(stream)?;
            provenance["saved_residual_status"] = json!(spectral_report.residual.status);
            provenance["reference_selection"] =
                json!("saved-effective-outputs; inactive alternatives remain archived");
            provenance["saved_spectral_metadata"] = json!({
                "recipe":"ncf-saved-spectral-metadata-v1",
                "calibration_applied":false,"palette_adopted":false,
                "applied_references":spectral_report.model,
                "control_references":report.model.as_ref().map(|m| &m.saved_states.control_spectral),
                "recipient_setup":spectral_report.saved_setup,
            });
            Some(spectral_report)
        } else {
            None
        };
        let mut metadata: BTreeMap<String, String> =
            [(METADATA_KEY.into(), provenance.to_string())].into();
        // Preserve this acquisition's import predicates independently of any
        // copied/fitted reference. Unsupported legacy graphs retain existing
        // snapshot import behavior and an explicit unavailable reason.
        let is_control = group
            .groups
            .as_ref()
            .and_then(|groups| {
                groups
                    .nodes
                    .iter()
                    .find(|node| Some(node.id) == group.specimen_group_id)
            })
            .and_then(|node| node.specimen.as_ref())
            .and_then(|s| match s.effective_control_type {
                0 => Some(false),
                1..=4 => Some(true),
                _ => None,
            });
        let import_authority = (|| {
            let graph = project.ncf_graph(stream, &d)?;
            let is_control = is_control.ok_or("Missing specimen role for native import target")?;
            flow_core::native_import_target::NativeImportAuthority::from_acquired_graph(
                &graph,
                report.source_sha256.clone(),
                stream.clone(),
                is_control,
            )
            .map_err(Into::into)
        })();
        match import_authority {
            Ok(authority) if native_acquisition.is_some() => {
                metadata.insert(
                    flow_core::native_import_target::METADATA_KEY.into(),
                    serde_json::to_string(&authority)?,
                );
            }
            result => {
                let reason = result.err().map_or_else(
                    || "Missing native acquisition context".into(),
                    |error: Box<dyn std::error::Error>| error.to_string(),
                );
                metadata.insert("$FLOWFORGE_NATIVE_IMPORT_UNAVAILABLE".into(), reason);
            }
        }
        if let Some(acquisition) = &native_acquisition {
            metadata.insert(
                "$FLOWFORGE_NATIVE_ACQUISITION".into(),
                serde_json::to_string(acquisition)?,
            );
        }
        let name = format!(
            "{}{}",
            names[stream],
            if d.source_table == "SampleFilteredData" {
                " (source-filtered)"
            } else {
                ""
            }
        );
        session.add_dataset(Dataset {
            name,
            channels,
            columns,
            metadata,
            unavailable_channels: Default::default(),
        })?;
        let id = session.active_id.clone().unwrap();
        session
            .samples
            .iter_mut()
            .find(|s| s.id == id)
            .unwrap()
            .native_acquisition = native_acquisition;
        stream_samples.insert(stream.clone(), id.clone());
        if let Some(spectral_report) = &spectral_report {
            let state = crate::ncf_workspace_spectral::snapshot(
                spectral_report,
                &session.active()?.original,
            )?;
            session.dispatch("compensate", serde_json::to_value(state)?)?;
            applied_matrices += 1;
        } else {
            match report.ordinary.status.as_str() {
            "ready" => {
                let operator = report
                    .ordinary
                    .operator
                    .as_ref()
                    .ok_or("Missing NCF operator")?;
                let matrix = NcfMatrix {
                    parameters: operator.parameters.clone(),
                    negative_inverse: operator
                        .coefficients
                        .iter()
                        .map(|r| r.iter().map(|x| -x).collect())
                        .collect(),
                    disabled_parameters: vec![],
                    hidden_parameters: vec![],
                    unsupported_fields: vec![],
                    metadata_fields: vec![],
                }
                .spillover()?;
                let indices: Vec<_> = report
                    .ordinary
                    .input_indices
                    .iter()
                    .copied()
                    .collect::<Option<Vec<_>>>()
                    .ok_or("NCF compensation requires missing input channels")?;
                session.dispatch(
                    "compensate",
                    json!({"channels":indices,"matrix":matrix,"method":"compensation"}),
                )?;
                applied_matrices += 1;
            }
            "absent" | "empty" => {}
            _ => return Err(
                "NCF saved applied model cannot be restored completely; no workspace was created"
                    .into(),
            ),
        }
        }
        if hierarchy.nodes.is_empty() {
            if let Some(groups) = &group.groups {
                let mut used = HashSet::new();
                for n in &groups.nodes {
                    let kind = if n.specimen.is_some() {
                        HierarchyKind::Specimen
                    } else {
                        HierarchyKind::Group
                    };
                    let base = n.name.as_deref().unwrap_or("").trim();
                    let base = if base.is_empty() {
                        format!("Group {}", n.id)
                    } else {
                        base.into()
                    };
                    let mut label = base.clone();
                    let mut suffix = 0;
                    while !used.insert((n.parent_id, n.specimen.is_some(), label.to_uppercase())) {
                        suffix += 1;
                        label = format!("{base} [{}:{suffix}]", n.id);
                    }
                    hierarchy.nodes.push(HierarchyNode {
                        id: format!("ncf-group-{}", n.id),
                        parent_id: n.parent_id.map(|i| format!("ncf-group-{i}")),
                        name: label,
                        kind,
                        sample_ids: vec![],
                        control: None,
                        scope_enabled: false,
                    });
                }
            }
        }
        let target = group.specimen_group_id.map(|i| format!("ncf-group-{i}"));
        if let Some(node) = hierarchy
            .nodes
            .iter_mut()
            .find(|n| Some(&n.id) == target.as_ref() && n.kind == HierarchyKind::Specimen)
        {
            node.sample_ids.push(id);
        } else {
            assigned.push(id);
        }
    }
    if !assigned.is_empty() {
        hierarchy.nodes.push(HierarchyNode {
            id: "ncf-unassigned".into(),
            parent_id: None,
            name: "Unassigned imported streams".into(),
            kind: HierarchyKind::Specimen,
            sample_ids: assigned,
            control: None,
            scope_enabled: false,
        });
    }
    hierarchy.validate(
        &session
            .samples
            .iter()
            .map(|s| s.id.clone())
            .collect::<Vec<_>>(),
    )?;
    for sample in &mut session.samples {
        sample.compensation_group = hierarchy.scope_key(&sample.id);
    }
    session.experiment_hierarchy = Some(hierarchy);
    let ordinary_restoration = if restore_ordinary {
        let report =
            crate::ncf_workspace_ordinary::restore(&project, &mut session, &stream_samples)?;
        for sample in &mut session.samples {
            let mut provenance: serde_json::Value =
                serde_json::from_str(&sample.original.metadata[METADATA_KEY])?;
            provenance["ordinary_restoration"] = serde_json::to_value(&report)?;
            provenance["saved_control_setup"]["active"] = json!(sample.ordinary_control.is_some());
            provenance["controls_links_gates_layout"] =
                json!("ordinary-restore-report; gates-and-layout-not-adopted");
            sample
                .original
                .metadata
                .insert(METADATA_KEY.into(), provenance.to_string());
        }
        Some(report)
    } else {
        None
    };
    let spectral_restoration = if restore_spectral {
        let report = crate::ncf_workspace_spectral_restore::restore(
            &project,
            &mut session,
            &stream_samples,
        )?;
        for sample in &mut session.samples {
            let mut provenance: serde_json::Value =
                serde_json::from_str(&sample.original.metadata[METADATA_KEY])?;
            provenance["spectral_restoration"] = serde_json::to_value(&report)?;
            provenance["saved_control_setup"]["active"] = json!(sample.spectral_control.is_some());
            provenance["controls_links_gates_layout"] =
                json!("spectral-restore-report; gates-and-layout-not-adopted");
            sample
                .original
                .metadata
                .insert(METADATA_KEY.into(), provenance.to_string());
        }
        Some(report)
    } else {
        None
    };
    // Reopen through the real scientific reader before publishing the artifact.
    let mut checked = Session::default();
    checked.import_project(&session.export_project()?)?;
    project.save_workspace(&checked, None)?;
    project.validate_full()?;
    drop(project);
    std::fs::File::open(&staged)?.sync_all()?;
    std::fs::hard_link(&staged, destination)?;
    #[cfg(unix)]
    std::fs::File::open(parent)?.sync_all()?;
    Ok(NcfWorkspaceImport {
        recipe: if restore_spectral {
            "ncf-workspace-live-spectral-v1"
        } else if restore_ordinary {
            "ncf-workspace-live-ordinary-v1"
        } else {
            "ncf-workspace-snapshot-v2"
        }
        .into(),
        samples: checked.samples.len(),
        source_streams: streams,
        applied_matrices,
        retained_words: total,
        ordinary_restoration,
        spectral_restoration,
    })
}
