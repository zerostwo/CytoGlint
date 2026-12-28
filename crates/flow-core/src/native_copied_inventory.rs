//! Complete native setup rows. Output options are a projection, never the QC
//! supplier order or a substitute for a background-only/empty setup row.
use super::{
    adapt, qc, refresh_raw_options, validate_signed_layout, NativeFrozenCalibration,
    NativeFrozenSource,
};
use crate::{
    frozen_references::FrozenReferenceSetup,
    ncf_saved_state::SavedField,
    ncf_spectral::SavedReferenceSpectra,
    spectral_native_projection::NativeSpectralContext,
    spectral_specimen::{SourceRole, SourceSelection, SpecimenConfig},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum NativeSetupIdentity {
    Control { sample_id: String },
    Library { group_id: String },
    ImportedLibrary { instance_id: String },
}
impl NativeSetupIdentity {
    pub fn key(&self) -> String {
        match self {
            Self::Control { sample_id } => format!("control:{sample_id}"),
            Self::Library { group_id } => format!("library:{group_id}"),
            Self::ImportedLibrary { instance_id } => format!("imported_library:{instance_id}"),
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSetupBinding {
    pub source_name: String,
    pub option_id: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSetupRow {
    pub identity: NativeSetupIdentity,
    pub dye: String,
    pub source_name: String,
    pub is_unstained: bool,
    pub selected: bool,
    /// Native control or pulse-library identities represented by this row.
    pub origins: Vec<SourceSelection>,
    pub emission: SavedField<crate::ncf_setup_emission::SavedSetupEmission>,
    /// Source-owned raw instrument; None means a historical uncaptured projection.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::ncf_import_instrument::deserialize_optional_archive"
    )]
    pub import_instrument:
        Option<SavedField<crate::ncf_import_instrument::SavedImportInstrumentContext>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "crate::ncf_library_metadata::deserialize_optional_archive")]
    pub library_metadata:
        Option<SavedField<crate::ncf_library_metadata::NativeLibrarySourceMetadata>>,
    /// Immutable catalog snapshot, separate from the prepared editor reference.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::native_library::deserialize_imported_record"
    )]
    pub imported_from: Option<Box<crate::native_library::NativeLibraryRecord>>,
    pub reference: SavedReferenceSpectra,
    pub bindings: Vec<NativeSetupBinding>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeSourceTableOrder {
    NativeEditor,
    StoredInventory,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NativeSourceTable {
    pub rows: Vec<NativeSourceTableRow>,
    pub order: NativeSourceTableOrder,
    pub unavailable_reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NativeSourceTableRow {
    pub identity: NativeSetupIdentity,
    pub dye: String,
    pub source_name: String,
    pub selected: bool,
    pub is_unstained: bool,
    pub emission_display: Option<String>,
    pub emission_unavailable_reason: Option<String>,
    /// Disposable editor-frame signed spectra, never accepted coefficients.
    pub reference: Option<SavedReferenceSpectra>,
    pub reference_unavailable_reason: Option<String>,
    pub selection: NativeSourceTableSelection,
    pub similarity: Option<f64>,
    pub similarity_status: NativeSourceSimilarityStatus,
    pub similarity_unavailable_reason: Option<String>,
    pub remove: NativeSourceTableRemoval,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeSourceTableRemoval {
    pub available: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeSourceSimilarityStatus {
    Available,
    Selected,
    NotApplicable,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeSourceTableSelection {
    /// A deduplicated, same-origin References payload; empty when read-only.
    pub bindings: Vec<NativeSetupBinding>,
    pub available: bool,
    pub reason: Option<String>,
}

/// Read-only projection of the complete source editor. Unknown sort metadata
/// must not fail a draft preview or make Outputs depend on source Apply.
pub fn source_table(setup: &FrozenReferenceSetup) -> NativeSourceTable {
    let unavailable = |reason: String| NativeSourceTable {
        rows: vec![],
        order: NativeSourceTableOrder::Unavailable,
        unavailable_reason: Some(reason),
    };
    let Some(context) = &setup.native_calibration else {
        return unavailable("Native complete source table is unavailable for this setup".into());
    };
    let Some(inventory) = &context.setup_inventory else {
        return unavailable(
            "Native complete source table requires recorded setup inventory".into(),
        );
    };
    if let Err(reason) = validate_cache(setup) {
        return unavailable(reason);
    }
    let prepared_rows = if context.editor_prepared {
        Ok(inventory.clone())
    } else {
        prepared(inventory, context.recipient.as_ref())
    };
    let (mut rows, reference_error) = match prepared_rows {
        Ok(rows) => (rows, None),
        Err(reason) => (inventory.clone(), Some(reason)),
    };
    let order_error = reference_error
        .clone()
        .or_else(|| sort_editor(&mut rows).err());
    let order = if order_error.is_none() {
        NativeSourceTableOrder::NativeEditor
    } else {
        NativeSourceTableOrder::StoredInventory
    };
    // Reuse the actual source-Apply preflight on an isolated clone. It checks
    // raw acquisition QC and reverse emission mapping as well as ordering.
    let mut committed = setup.clone();
    let apply_error = order_error
        .clone()
        .or_else(|| super::commit_editor_setup(&mut committed).err());
    let projected = rows
        .iter()
        .map(|row| {
            let emission = if let Some(reason) = &reference_error {
                Err(reason.clone())
            } else {
                resolved_editor_emission(row)
            };
            let (similarity, similarity_status, similarity_unavailable_reason) =
                source_table_similarity(row, &rows, reference_error.as_deref());
            NativeSourceTableRow {
                identity: row.identity.clone(),
                dye: row.dye.clone(),
                source_name: row.source_name.clone(),
                selected: row.selected,
                is_unstained: row.is_unstained,
                emission_display: emission.as_ref().ok().cloned(),
                emission_unavailable_reason: emission.err(),
                reference: reference_error.is_none().then(|| row.reference.clone()),
                reference_unavailable_reason: reference_error.clone(),
                selection: source_table_selection(row, &rows, &committed, apply_error.as_deref()),
                similarity,
                similarity_status,
                similarity_unavailable_reason,
                remove: NativeSourceTableRemoval {
                    available: apply_error.is_none(),
                    reason: apply_error.clone(),
                },
            }
        })
        .collect();
    NativeSourceTable {
        rows: projected,
        order,
        unavailable_reason: order_error,
    }
}

fn source_table_similarity(
    row: &NativeSetupRow,
    rows: &[NativeSetupRow],
    reference_error: Option<&str>,
) -> (Option<f64>, NativeSourceSimilarityStatus, Option<String>) {
    use NativeSourceSimilarityStatus as Status;
    let unavailable = |reason: &str| (None, Status::Unavailable, Some(reason.into()));
    if row.is_unstained {
        return (None, Status::NotApplicable, None);
    }
    if row.selected {
        return (None, Status::Selected, None);
    }
    if let Some(reason) = reference_error {
        return unavailable(reason);
    }
    let mut selected = rows
        .iter()
        .filter(|r| !r.is_unstained && r.dye == row.dye && r.selected);
    let Some(baseline) = selected.next() else {
        return unavailable("Native source similarity requires a selected row with the same dye");
    };
    if selected.next().is_some() {
        // Native calculates before sorting and picks the first selected row.
        // Multiple selections are abnormal; do not guess which UI order wins.
        return unavailable(
            "Native source similarity has multiple selected rows with the same dye",
        );
    }
    fn height(r: &NativeSetupRow) -> Option<&[f64]> {
        r.reference
            .height
            .as_ref()
            .and_then(|p| p.spectra.iter().find(|s| s.dye.as_ref() == Some(&r.dye)))
            .and_then(|s| s.values.as_deref())
    }
    let (Some(values), Some(baseline_values)) = (height(row), height(baseline)) else {
        return unavailable("Native source similarity requires both Height spectra");
    };
    // ReferenceSpectralSourceCtrl uses signed Height spectra in recorded order,
    // without clipping, channel filtering, or an Area fallback. Reuse our
    // scaled-norm cosine; native floating-point overflow is not reproduced.
    match crate::spectral_choices::cosine(values, baseline_values) {
        Some(value) => (Some(value), Status::Available, None),
        None => unavailable(
            "Native source similarity requires compatible finite nonzero Height spectra",
        ),
    }
}

fn source_table_selection(
    row: &NativeSetupRow,
    rows: &[NativeSetupRow],
    setup: &FrozenReferenceSetup,
    apply_error: Option<&str>,
) -> NativeSourceTableSelection {
    let denied = |reason: &str| NativeSourceTableSelection {
        bindings: vec![],
        available: false,
        reason: Some(reason.into()),
    };
    if row.is_unstained {
        return denied("Native unstained source rows are read-only");
    }
    if row.selected {
        return denied("Native selected source rows cannot be deselected");
    }
    if rows
        .iter()
        .filter(|r| !r.is_unstained && r.dye == row.dye)
        .count()
        < 2
    {
        return denied("Native source selection requires another row with the same dye");
    }
    if let Some(reason) = apply_error {
        return denied(reason);
    }
    let base = |name: &str| -> String {
        if setup.paired {
            name.strip_suffix("-H")
                .or_else(|| name.strip_suffix("-A"))
                .unwrap_or(name)
                .into()
        } else {
            name.into()
        }
    };
    // References propagates the logical source across H/A. Native pulse IDs
    // are paired only by this complete inventory, never by their names.
    for binding in &row.bindings {
        let sources: Vec<_> = setup
            .sources
            .iter()
            .filter(|s| s.role == SourceRole::Dye && base(&s.name) == base(&binding.source_name))
            .collect();
        let Some(candidate) = sources
            .iter()
            .find(|s| s.name == binding.source_name)
            .and_then(|s| s.options.iter().find(|o| o.id == binding.option_id))
        else {
            continue;
        };
        let bindings: Option<Vec<_>> = sources
            .iter()
            .map(|source| {
                setup
                    .paired_origin_option(source, &candidate.origin)
                    .ok()
                    .filter(|o| {
                        row.bindings
                            .iter()
                            .any(|b| b.source_name == source.name && b.option_id == o.id)
                    })
                    .filter(|o| o.unavailable_reason.is_none())
                    .map(|o| NativeSetupBinding {
                        source_name: source.name.clone(),
                        option_id: o.id.clone(),
                    })
            })
            .collect();
        if let Some(bindings) = bindings.filter(|b| !b.is_empty()) {
            return NativeSourceTableSelection {
                bindings,
                available: true,
                reason: None,
            };
        }
    }
    denied("Native source row has no compatible References selection")
}

/// No new authority is inferred for historical imports which lack exact setup
/// interleaving. Their v1/v2 copied interpretation remains unchanged.
pub(super) fn capture(
    cfg: &SpecimenConfig,
    setup: &FrozenReferenceSetup,
    edited: &[NativeFrozenSource],
    source_context: &NativeSpectralContext,
    source_sample_id: &str,
) -> Result<Option<Vec<NativeSetupRow>>, String> {
    let native = cfg.native_projection.as_ref().unwrap();
    let Some(rebuild) = native.rebuild.as_ref() else {
        return Ok(None);
    };
    if let Some(reason) = &rebuild.setup_inventory_unavailable {
        return Err(format!(
            "Native complete setup inventory is unavailable: {reason}"
        ));
    }
    let Some(order) = rebuild.setup_control_order.as_ref() else {
        return Ok(None);
    };
    let registry = rebuild
        .source_registry
        .as_ref()
        .ok_or("Native complete setup registry is missing")?;
    let mut rows = Vec::new();
    for id in order {
        let control = registry.controls.iter().find(|r| &r.sample_id == id);
        let unstained = native.af_profile.as_ref().and_then(|p| p.control(id));
        let (dye, source_name, is_unstained, selected) = match (control, unstained) {
            (Some(r), None) => (r.dye.clone(), r.source_name.clone(), false, r.selected),
            (None, Some(r)) => (r.name.clone(), r.name.clone(), true, r.selected),
            _ => return Err("Native complete setup control identity is ambiguous".into()),
        };
        rows.push(NativeSetupRow {
            imported_from: None,
            identity: NativeSetupIdentity::Control {
                sample_id: id.clone(),
            },
            dye,
            source_name: rebuild
                .setup_source_names
                .as_ref()
                .and_then(|m| m.get(&format!("control:{id}")))
                .cloned()
                .unwrap_or(source_name),
            is_unstained,
            selected,
            origins: vec![SourceSelection::Control {
                sample_id: id.clone(),
            }],
            emission: rebuild
                .setup_emissions
                .as_ref()
                .and_then(|m| m.get(&format!("control:{id}")))
                .cloned()
                .unwrap_or(SavedField::Missing),
            library_metadata: rebuild
                .setup_library_metadata
                .as_ref()
                .and_then(|m| m.get(&format!("control:{id}")))
                .cloned(),
            import_instrument: rebuild
                .setup_import_instruments
                .as_ref()
                .and_then(|m| m.get(&format!("control:{id}")))
                .cloned(),
            reference: native
                .sources
                .get(id)
                .ok_or("Native complete setup control payload is missing")?
                .clone(),
            bindings: vec![],
        });
    }
    for group in &rebuild.library_order {
        let row = registry
            .libraries
            .iter()
            .find(|r| &r.group_id == group)
            .ok_or("Native complete setup library identity is missing")?;
        let refs = row
            .sources
            .values()
            .map(|id| {
                native
                    .libraries
                    .get(id)
                    .ok_or("Native complete setup library payload is missing")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let first = refs
            .first()
            .ok_or("Native complete setup library payload is empty")?;
        if refs.iter().any(|r| *r != *first) {
            return Err("Native complete setup library pulse payloads disagree".into());
        }
        rows.push(NativeSetupRow {
            imported_from: None,
            identity: NativeSetupIdentity::Library {
                group_id: group.clone(),
            },
            dye: row.dye.clone(),
            source_name: rebuild
                .setup_source_names
                .as_ref()
                .and_then(|m| m.get(&format!("library:{group}")))
                .cloned()
                .unwrap_or_else(|| row.source_name.clone()),
            is_unstained: false,
            selected: row.selected,
            origins: row
                .sources
                .values()
                .cloned()
                .collect::<BTreeSet<_>>()
                .into_iter()
                .map(|setup_id| SourceSelection::Library { setup_id })
                .collect(),
            emission: rebuild
                .setup_emissions
                .as_ref()
                .and_then(|m| m.get(&format!("library:{group}")))
                .cloned()
                .unwrap_or(SavedField::Missing),
            library_metadata: rebuild
                .setup_library_metadata
                .as_ref()
                .and_then(|m| m.get(&format!("library:{group}")))
                .cloned(),
            import_instrument: rebuild
                .setup_import_instruments
                .as_ref()
                .and_then(|m| m.get(&format!("library:{group}")))
                .cloned(),
            reference: (*first).clone(),
            bindings: vec![],
        });
    }
    // Bind every exposed option, including empty references. A synthetic owner
    // baseline binds only when the saved selected row is unambiguous.
    for source in &setup.sources {
        for option in &source.options {
            let candidate: Vec<_>=rows.iter().enumerate().filter_map(|(i,row)| {
                let matches=match &option.origin {
                    SourceSelection::Control{sample_id}=>matches!(&row.identity,NativeSetupIdentity::Control{sample_id:id} if id==sample_id),
                    SourceSelection::Library{setup_id}=>match &row.identity {
                        NativeSetupIdentity::Library{group_id}=>native.library_groups.get(setup_id)==Some(group_id) || setup_id==group_id,
                        _=>false,
                    },
                    SourceSelection::OwnerBaseline=>if source.role==SourceRole::Af {
                        row.is_unstained && source.owner.as_ref()==Some(&row.dye)
                    } else {
                        !row.is_unstained && row.selected && row.reference.height.iter().chain(&row.reference.area)
                            .flat_map(|p| &p.spectra).any(|r| r.parameter.as_ref()==Some(&source.name))
                    },
                };
                matches.then_some(i)
            }).collect();
            if candidate.len() != 1 {
                return Err("Native complete setup option has no unique source row".into());
            }
            let row = &mut rows[candidate[0]];
            row.bindings.push(NativeSetupBinding {
                source_name: source.name.clone(),
                option_id: option.id.clone(),
            });
            if !matches!(option.origin, SourceSelection::OwnerBaseline) {
                if let Some(edited) = edited
                    .iter()
                    .find(|r| r.source_name == source.name && r.option_id == option.id)
                {
                    for (target, from) in [
                        (&mut row.reference.height, &edited.reference.height),
                        (&mut row.reference.area, &edited.reference.area),
                    ] {
                        if let (Some(target), Some(from)) = (target, from) {
                            if let Some(value) = from
                                .spectra
                                .iter()
                                .find(|r| r.parameter.as_ref() == Some(&source.name))
                            {
                                if let Some(old) = target
                                    .spectra
                                    .iter_mut()
                                    .find(|r| r.parameter.as_ref() == Some(&source.name))
                                {
                                    *old = value.clone();
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(own) = registry
        .controls
        .iter()
        .find(|r| r.sample_id == source_sample_id)
    {
        for row in rows
            .iter_mut()
            .filter(|r| !r.is_unstained && r.dye == own.dye)
        {
            row.selected = row
                .bindings
                .iter()
                .any(|b| setup.selected.get(&b.source_name) == Some(&b.option_id));
        }
    }
    for row in &mut rows {
        let mut gain = source_context.clone();
        gain.lasers = crate::ncf_spectral_transition::SavedLaserTarget {
            laser_powers: qc(&row.reference.calibration.laser_powers)?,
            laser_power_percentages: qc(&row.reference.calibration.laser_power_percentages)?,
        };
        row.reference = adapt(&row.reference, Some(&gain))?;
    }
    validate_rows(&rows, setup)?;
    Ok(Some(rows))
}

pub(super) fn validate_rows(
    rows: &[NativeSetupRow],
    setup: &FrozenReferenceSetup,
) -> Result<(), String> {
    validate_rows_inner(rows, setup, None)
}

fn validate_rows_inner(
    rows: &[NativeSetupRow],
    setup: &FrozenReferenceSetup,
    vacant: Option<&[String]>,
) -> Result<(), String> {
    if (rows.is_empty() && vacant.is_none()) || rows.len() > 10000 {
        return Err("Native complete setup inventory size is invalid".into());
    }
    if let Some(vacant) = vacant {
        super::remove::validate_vacant(setup, rows, vacant)?;
    }
    let mut ids = BTreeSet::new();
    let mut bindings = BTreeSet::new();
    let mut owners = BTreeSet::new();
    let mut origin_owners = BTreeSet::new();
    for row in rows {
        let id = match &row.identity {
            NativeSetupIdentity::Control { sample_id } => sample_id,
            NativeSetupIdentity::Library { group_id } => group_id,
            NativeSetupIdentity::ImportedLibrary { instance_id } => instance_id,
        };
        if row.dye.is_empty()
            || row.source_name.is_empty()
            || id.is_empty()
            || [id, &row.dye, &row.source_name]
                .iter()
                .any(|s| s.len() > 4096)
            || !ids.insert(row.identity.key())
            || row.bindings.len() > 10000
        {
            return Err("Native complete setup row identity is invalid".into());
        }
        match (&row.identity, &row.imported_from) {
            (NativeSetupIdentity::ImportedLibrary { .. }, Some(record)) => {
                record.validate()?;
                if record.is_unstained != row.is_unstained
                    || record.import_instrument != row.import_instrument
                    || record.catalog.as_ref().map(|c| c.source.clone()) != row.library_metadata
                    || (!row.is_unstained && record.dye != row.dye)
                {
                    return Err("Native imported source disagrees with its catalog snapshot".into());
                }
            }
            (NativeSetupIdentity::ImportedLibrary { .. }, None) | (_, Some(_)) => {
                return Err("Native imported source requires an exact catalog snapshot".into())
            }
            _ => {}
        }
        validate_signed_layout(&row.reference)?;
        if let Some(metadata) = &row.library_metadata {
            crate::ncf_library_metadata::validate_archive(metadata)?;
        }
        if let Some(instrument) = &row.import_instrument {
            crate::ncf_import_instrument::validate_archive(instrument)?;
        }
        let origin_ids: BTreeSet<_> = row
            .origins
            .iter()
            .map(|o| serde_json::to_string(o).unwrap())
            .collect();
        if row.origins.is_empty()
            || origin_ids.len() != row.origins.len()
            || origin_ids
                .iter()
                .any(|id| !origin_owners.insert(id.clone()))
            || row
                .origins
                .iter()
                .any(|origin| match (&row.identity, origin) {
                    (
                        NativeSetupIdentity::Control { sample_id },
                        SourceSelection::Control { sample_id: id },
                    ) => sample_id != id,
                    (
                        NativeSetupIdentity::Library { .. },
                        SourceSelection::Library { setup_id },
                    ) => setup_id.is_empty(),
                    (
                        NativeSetupIdentity::ImportedLibrary { .. },
                        SourceSelection::Library { setup_id },
                    ) => setup_id != &row.identity.key(),
                    _ => true,
                })
        {
            return Err("Native complete setup row origins disagree with its identity".into());
        }
        if row.is_unstained && !owners.insert(&row.dye) {
            return Err("Native complete setup background identity is duplicated".into());
        }
        for binding in &row.bindings {
            if !bindings.insert((&binding.source_name, &binding.option_id)) {
                return Err("Native complete setup option binding is duplicated".into());
            }
            let source = setup
                .sources
                .iter()
                .find(|s| s.name == binding.source_name)
                .ok_or("Native complete setup output binding is unknown")?;
            let option = source
                .options
                .iter()
                .find(|o| o.id == binding.option_id)
                .ok_or("Native complete setup option binding is unknown")?;
            let has_foreign_dye = !row.is_unstained
                && [&row.reference.height, &row.reference.area]
                    .into_iter()
                    .flatten()
                    .flat_map(|p| &p.spectra)
                    .any(|s| {
                        s.parameter.as_ref() == Some(&binding.source_name)
                            && s.dye.as_ref().is_some_and(|d| d != &row.dye)
                    });
            if (!matches!(option.origin, SourceSelection::OwnerBaseline)
                && !row.origins.contains(&option.origin))
                || has_foreign_dye
                || row.is_unstained != (source.role == SourceRole::Af)
                || (row.is_unstained && source.owner.as_ref() != Some(&row.dye))
            {
                return Err("Native complete setup option binding is invalid".into());
            }
        }
    }
    if setup.sources.iter().any(|s| {
        s.options.iter().any(|o| {
            !bindings.contains(&(&s.name, &o.id)) && !vacant.is_some_and(|v| v.contains(&s.name))
        })
    }) {
        return Err("Native complete setup output inventory is incomplete".into());
    }
    if setup.backgrounds.iter().any(|b| !owners.contains(&b.owner)) {
        return Err("Native complete setup background inventory is incomplete".into());
    }
    Ok(())
}

/// Produce the legacy-shaped UI cache exclusively from complete row payloads.
/// It is checked on load; it cannot supply independent QC ordering evidence.
pub(crate) fn cache(
    rows: &[NativeSetupRow],
    template: &FrozenReferenceSetup,
) -> Result<FrozenReferenceSetup, String> {
    cache_inner(rows, template, None)
}

pub(crate) fn cache_v4(
    rows: &[NativeSetupRow],
    template: &FrozenReferenceSetup,
    vacant: &[String],
) -> Result<FrozenReferenceSetup, String> {
    cache_inner(rows, template, Some(vacant))
}

fn cache_inner(
    rows: &[NativeSetupRow],
    template: &FrozenReferenceSetup,
    vacant: Option<&[String]>,
) -> Result<FrozenReferenceSetup, String> {
    validate_rows_inner(rows, template, vacant)?;
    let mut out = template.clone();
    let mut sources = Vec::new();
    let mut backgrounds = BTreeMap::new();
    for row in rows {
        for binding in &row.bindings {
            sources.push(NativeFrozenSource {
                source_name: binding.source_name.clone(),
                option_id: binding.option_id.clone(),
                reference: row.reference.clone(),
            });
        }
        if row.is_unstained && out.backgrounds.iter().any(|b| b.owner == row.dye) {
            backgrounds.insert(row.dye.clone(), row.reference.clone());
        }
    }
    // Cache order follows exposed outputs/options, not supplier order.
    sources.sort_by_key(|r| {
        out.sources
            .iter()
            .enumerate()
            .find_map(|(i, s)| {
                s.options
                    .iter()
                    .position(|o| s.name == r.source_name && o.id == r.option_id)
                    .map(|j| (i, j))
            })
            .unwrap()
    });
    out.native_calibration = Some(NativeFrozenCalibration {
        version: 1,
        sources,
        backgrounds,
        recipient: None,
        recipient_provenance: None,
        alternative_setup: None,
        assembly_qc: None,
        setup_inventory: None,
        accepted_template: None,
        vacant_sources: vec![],
        editor_prepared: false,
        editor_template: None,
    });
    refresh_raw_options(&mut out)?;
    Ok(out)
}

pub(super) fn validate_cache(setup: &FrozenReferenceSetup) -> Result<(), String> {
    let context = setup.native_calibration.as_ref().unwrap();
    let rows = context
        .setup_inventory
        .as_ref()
        .ok_or("Native complete setup inventory is missing")?;
    let alternative = context
        .alternative_setup
        .as_ref()
        .ok_or("Native alternative setup cache is missing")?;
    let expected = if context.version == 4 {
        cache_v4(rows, alternative, &context.vacant_sources)?
    } else {
        cache(rows, alternative)?
    };
    if **alternative != expected {
        return Err("Native alternative setup cache disagrees with complete inventory".into());
    }
    Ok(())
}

pub(super) fn prepared(
    rows: &[NativeSetupRow],
    recipient: Option<&NativeSpectralContext>,
) -> Result<Vec<NativeSetupRow>, String> {
    let prepared = rows
        .iter()
        .map(|r| {
            let mut row = r.clone();
            row.reference = adapt(&row.reference, recipient)?;
            Ok(row)
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(prepared)
}

pub(crate) fn prepared_for_apply(
    rows: &[NativeSetupRow],
    recipient: Option<&NativeSpectralContext>,
) -> Result<Vec<NativeSetupRow>, String> {
    let mut result = prepared(rows, recipient)?;
    sort_editor(&mut result)?;
    save_emissions(&mut result)?;
    Ok(result)
}

pub(super) fn save_emissions(result: &mut [NativeSetupRow]) -> Result<(), String> {
    for row in result {
        // UiStructure2SpectralSetupItems resolves the displayed channel through
        // the source Lite map when it saves the editor's complete inventory.
        let display = editor_emission(row)?;
        if let SavedField::Decoded { value } = &mut row.emission {
            value.channel_id = saved_emission_id(&display, &value.channels)?;
        }
    }
    Ok(())
}

fn saved_emission_id(
    display: &str,
    channels: &crate::ncf_setup_emission::SavedEmissionMap,
) -> Result<i32, String> {
    if display.is_empty() {
        Ok(0)
    } else if let Some(channel) = channels
        .rows
        .iter()
        .find(|r| r.display_name.as_deref() == Some(display.trim()))
    {
        Ok(channel.id)
    } else if channels.missing_is_null {
        Ok(0)
    } else {
        Err("Native copied setup emission reverse mapping is unavailable".into())
    }
}

pub(super) fn first_qc(
    rows: &[NativeSetupRow],
    height: bool,
) -> Result<Option<BTreeMap<String, f64>>, String> {
    for row in rows {
        let pulse = if height {
            &row.reference.height
        } else {
            &row.reference.area
        };
        if let Some(pulse) = pulse {
            if let Some(map) = qc(&pulse.channel_parameter_qc_gain_coefficients)? {
                if !map.is_empty() {
                    return Ok(Some(map));
                }
            }
        }
    }
    Ok(None)
}

pub(super) fn select(
    rows: &mut [NativeSetupRow],
    changed: &BTreeMap<String, SourceSelection>,
    setup: &FrozenReferenceSetup,
) -> Result<(), String> {
    for (dye, origin) in changed {
        for row in rows.iter_mut().filter(|r| {
            !r.is_unstained
                && r.bindings.iter().any(|b| {
                    let name = if setup.paired {
                        b.source_name
                            .strip_suffix("-H")
                            .or_else(|| b.source_name.strip_suffix("-A"))
                            .unwrap_or(&b.source_name)
                    } else {
                        &b.source_name
                    };
                    name == dye
                })
        }) {
            row.selected = row.bindings.iter().any(|binding| {
                setup
                    .sources
                    .iter()
                    .find(|s| s.name == binding.source_name)
                    .and_then(|s| s.options.iter().find(|o| o.id == binding.option_id))
                    .is_some_and(|o| &o.origin == origin)
            });
        }
    }
    Ok(())
}

/// Selected unstained rows alone contribute AF and backgrounds to the accepted
/// assembly. Their unselected payload remains available in the editor cache.
pub(super) fn omit_unselected_unstained(
    rows: &[NativeSetupRow],
    accepted: &mut NativeFrozenCalibration,
) {
    for row in rows.iter().filter(|r| r.is_unstained && !r.selected) {
        if let Some(reference) = accepted.backgrounds.get_mut(&row.dye) {
            reference.unstained_controls.remove(&row.dye);
            for pulse in [&mut reference.height, &mut reference.area]
                .into_iter()
                .flatten()
            {
                pulse
                    .backgrounds
                    .retain(|r| r.unstained_owner.as_ref() != Some(&row.dye));
            }
        }
        for binding in &row.bindings {
            if let Some(source) = accepted
                .sources
                .iter_mut()
                .find(|r| r.source_name == binding.source_name && r.option_id == binding.option_id)
            {
                for pulse in [&mut source.reference.height, &mut source.reference.area]
                    .into_iter()
                    .flatten()
                {
                    pulse
                        .spectra
                        .retain(|r| r.parameter.as_ref() != Some(&binding.source_name));
                }
            }
        }
    }
}

fn split_channel(name: &str) -> (&str, &str) {
    let end = name.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    (&name[..end], &name[end..])
}
fn channel_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (ap, an) = split_channel(a);
    let (bp, bn) = split_channel(b);
    let lasers = ["UV", "U", "V", "B", "YG", "Y", "R"];
    let rank = |p: &str| lasers.iter().position(|x| *x == p).map_or(-1, |i| i as i32);
    rank(ap)
        .cmp(&rank(bp))
        .then_with(|| ap.to_ascii_lowercase().cmp(&bp.to_ascii_lowercase()))
        .then_with(|| match (an.parse::<i32>(), bn.parse::<i32>()) {
            (Ok(a), Ok(b)) => a.cmp(&b),
            _ => a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()),
        })
}
fn resolved_editor_emission(row: &NativeSetupRow) -> Result<String, String> {
    if row.is_unstained {
        return Ok(String::new());
    }
    let SavedField::Decoded { value } = &row.emission else {
        return Err(
            "Native copied editor requires recorded setup emission display metadata".into(),
        );
    };
    // VM getter resolves this row's Dye in Height first, then Area only if no
    // Height spectrum exists. Helper's earlier first-Dye value was overwritten.
    let spectrum = row
        .reference
        .height
        .iter()
        .chain(&row.reference.area)
        .find_map(|p| p.spectra.iter().find(|s| s.dye.as_ref() == Some(&row.dye)));
    value.effective_display(false, spectrum.and_then(|s| s.emission_channel.as_deref()))
}

fn editor_emission(row: &NativeSetupRow) -> Result<String, String> {
    let display = resolved_editor_emission(row)?;
    let (prefix, number) = split_channel(&display);
    // The recovered comparator uses .NET current-culture string comparison.
    // Only the conventional uppercase-prefix/decimal-suffix channel grammar
    // has a verified equivalent here; arbitrary ASCII is not sufficient.
    if !display.is_empty()
        && (prefix.is_empty()
            || number.is_empty()
            || !prefix.bytes().all(|c| c.is_ascii_uppercase()))
    {
        return Err(
            "Native copied editor channel sorting requires uppercase letter prefixes and decimal channel numbers".into(),
        );
    }
    Ok(display)
}
pub(crate) fn sort_editor(rows: &mut [NativeSetupRow]) -> Result<(), String> {
    let mut first = BTreeMap::new();
    let mut source_order = BTreeMap::new();
    for (i, row) in rows.iter().enumerate() {
        first.entry(row.dye.clone()).or_insert(i);
        source_order.entry(row.source_name.clone()).or_insert(i);
    }
    let mut keys = BTreeMap::new();
    if first.len() > 1 {
        for (dye, i) in &first {
            keys.insert(dye.clone(), editor_emission(&rows[*i])?);
        }
    }
    let cmp = |a: &NativeSetupRow, b: &NativeSetupRow| {
        if a.dye == b.dye {
            return source_order[&a.source_name].cmp(&source_order[&b.source_name]);
        }
        channel_cmp(&keys[&a.dye], &keys[&b.dye]).then_with(|| {
            source_order[&rows[first[&a.dye]].source_name]
                .cmp(&source_order[&rows[first[&b.dye]].source_name])
        })
    };
    // Native List.Sort does not define a stable order for equal keys. Refuse
    // an ambiguous observable inventory rather than fabricate QC precedence.
    for (i, a) in rows.iter().enumerate() {
        for b in &rows[i + 1..] {
            if cmp(a, b).is_eq() {
                return Err(
                    "Native copied editor setup ordering is ambiguous for equal source keys".into(),
                );
            }
        }
    }
    let mut order: Vec<_> = (0..rows.len()).collect();
    order.sort_by(|a, b| cmp(&rows[*a], &rows[*b]));
    let sorted: Vec<_> = order.into_iter().map(|i| rows[i].clone()).collect();
    rows.clone_from_slice(&sorted);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{
        lifecycle_tests,
        tests::{d, numbers, refs},
    };
    use super::*;
    use crate::ncf_setup_emission::{SavedEmissionChannel, SavedEmissionMap, SavedSetupEmission};
    fn emission(name: &str) -> SavedField<SavedSetupEmission> {
        d(SavedSetupEmission {
            channel_id: 1,
            channels: SavedEmissionMap {
                missing_is_null: true,
                rows: vec![SavedEmissionChannel {
                    id: 1,
                    display_name: Some(name.into()),
                }],
            },
        })
    }
    fn fixture() -> FrozenReferenceSetup {
        let (mut setup, _, _) = lifecycle_tests::fixture();
        let alternative = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .alternative_setup
            .as_ref()
            .unwrap();
        let rows = alternative
            .native_calibration
            .as_ref()
            .unwrap()
            .sources
            .iter()
            .map(|r| NativeSetupRow {
                imported_from: None,
                identity: NativeSetupIdentity::Control {
                    sample_id: r.option_id.clone(),
                },
                dye: "X".into(),
                source_name: r.option_id.clone(),
                is_unstained: false,
                selected: r.option_id == "first",
                origins: vec![SourceSelection::Control {
                    sample_id: r.option_id.clone(),
                }],
                emission: emission("B1"),
                import_instrument: None,
                library_metadata: None,
                reference: r.reference.clone(),
                bindings: vec![NativeSetupBinding {
                    source_name: r.source_name.clone(),
                    option_id: r.option_id.clone(),
                }],
            })
            .collect::<Vec<_>>();
        let alt = cache(&rows, alternative).unwrap();
        let context = setup.native_calibration.as_mut().unwrap();
        context.version = 3;
        context.setup_inventory = Some(rows);
        context.alternative_setup = Some(Box::new(alt));
        setup
    }

    fn refresh_table_fixture(setup: &mut FrozenReferenceSetup) {
        let context = setup.native_calibration.as_mut().unwrap();
        context.alternative_setup = Some(Box::new(
            cache(
                context.setup_inventory.as_ref().unwrap(),
                context.alternative_setup.as_ref().unwrap(),
            )
            .unwrap(),
        ));
    }

    fn source_table_fixture() -> FrozenReferenceSetup {
        let mut setup = fixture();
        let rows = setup
            .native_calibration
            .as_mut()
            .unwrap()
            .setup_inventory
            .as_mut()
            .unwrap();
        rows[1].reference.height.as_mut().unwrap().spectra[0].values = Some(vec![1., -0.8]);
        let mut background = rows[0].clone();
        background.identity = NativeSetupIdentity::Control {
            sample_id: "unstained".into(),
        };
        background.origins = vec![SourceSelection::Control {
            sample_id: "unstained".into(),
        }];
        background.dye = "cells".into();
        background.source_name = "Actual unstained sample name".into();
        background.is_unstained = true;
        background.selected = false;
        background.bindings.clear();
        background.emission = SavedField::Missing;
        background.reference = refs();
        background
            .reference
            .height
            .as_mut()
            .unwrap()
            .spectra
            .clear();
        background.reference.height.as_mut().unwrap().backgrounds[0].values = Some(vec![31., 37.]);
        rows.push(background);
        refresh_table_fixture(&mut setup);
        setup
    }

    #[test]
    fn source_table_is_complete_sorted_signed_and_read_only() {
        let setup = source_table_fixture();
        let before = serde_json::to_vec(&setup).unwrap();
        let table = source_table(&setup);
        assert_eq!(table.order, NativeSourceTableOrder::NativeEditor);
        assert_eq!(table.unavailable_reason, None);
        assert_eq!(
            table
                .rows
                .iter()
                .map(|r| r.source_name.as_str())
                .collect::<Vec<_>>(),
            vec!["Actual unstained sample name", "first", "second"]
        );
        let background = &table.rows[0];
        assert!(!background.selected);
        assert!(background.is_unstained);
        assert_eq!(
            background.similarity_status,
            NativeSourceSimilarityStatus::NotApplicable
        );
        assert_eq!(background.similarity, None);
        assert_eq!(background.emission_display.as_deref(), Some(""));
        assert!(!background.selection.available);
        assert!(background.selection.bindings.is_empty());
        assert!(background
            .selection
            .reason
            .as_ref()
            .unwrap()
            .contains("unstained"));
        assert!(!background
            .reference
            .as_ref()
            .unwrap()
            .height
            .as_ref()
            .unwrap()
            .backgrounds
            .is_empty());
        assert!(!table.rows[1].selection.available);
        assert_eq!(
            table.rows[1].similarity_status,
            NativeSourceSimilarityStatus::Selected
        );
        assert_eq!(table.rows[1].similarity, None);
        assert!(table.rows[1]
            .selection
            .reason
            .as_ref()
            .unwrap()
            .contains("cannot be deselected"));
        let alternative = &table.rows[2];
        assert!(
            alternative.selection.available,
            "{:?}",
            alternative.selection.reason
        );
        assert_eq!(
            alternative.selection.bindings,
            vec![NativeSetupBinding {
                source_name: "X-H".into(),
                option_id: "second".into()
            }]
        );
        let reference = alternative.reference.as_ref().unwrap();
        assert_eq!(
            alternative.similarity_status,
            NativeSourceSimilarityStatus::Available
        );
        // Signed editor values are [2,-0.8] versus selected [2,0.5].
        let expected = (4.0 - 0.4) / (4.64_f64.sqrt() * 4.25_f64.sqrt());
        assert!((alternative.similarity.unwrap() - expected).abs() < 1e-12);
        assert!(
            reference.height.as_ref().unwrap().spectra[0]
                .values
                .as_ref()
                .unwrap()[1]
                < 0.
        );
        assert_eq!(
            reference.calibration.channel_gains,
            d(numbers(&[("C1", 200.), ("C2", 100.)]))
        );
        assert_eq!(before, serde_json::to_vec(&setup).unwrap());
        assert_eq!(source_table(&setup), table);
    }

    #[test]
    fn source_table_preserves_custom_display_and_reports_unknown_sort_without_blocking_outputs() {
        let mut setup = source_table_fixture();
        setup
            .native_calibration
            .as_mut()
            .unwrap()
            .setup_inventory
            .as_mut()
            .unwrap()[0]
            .emission = emission("b-2");
        let before = setup.clone();
        let table = source_table(&setup);
        assert_eq!(table.order, NativeSourceTableOrder::StoredInventory);
        assert!(table
            .unavailable_reason
            .as_ref()
            .unwrap()
            .contains("uppercase letter prefixes"));
        assert_eq!(table.rows[0].source_name, "first");
        assert_eq!(table.rows[0].emission_display.as_deref(), Some("b-2"));
        assert_eq!(table.rows[0].emission_unavailable_reason, None);
        assert!(table
            .rows
            .iter()
            .all(|r| r.reference.is_some() && !r.selection.available));
        assert!(super::super::editor_snapshot(&setup).is_ok());
        assert_eq!(setup, before);
        setup
            .native_calibration
            .as_mut()
            .unwrap()
            .setup_inventory
            .as_mut()
            .unwrap()[0]
            .emission = SavedField::Missing;
        let table = source_table(&setup);
        assert_eq!(table.rows[0].emission_display, None);
        assert!(table.rows[0]
            .emission_unavailable_reason
            .as_ref()
            .unwrap()
            .contains("emission display metadata"));
        assert!(super::super::editor_snapshot(&setup).is_ok());
    }

    #[test]
    fn source_table_selection_uses_actual_source_apply_preflight() {
        let mut setup = source_table_fixture();
        setup.native_calibration.as_mut().unwrap().assembly_qc = None;
        let before = setup.clone();
        let table = source_table(&setup);
        assert_eq!(table.order, NativeSourceTableOrder::NativeEditor);
        assert!(!table.rows[2].selection.available);
        assert!(table.rows[2]
            .selection
            .reason
            .as_ref()
            .unwrap()
            .contains("raw acquisition QC"));
        assert!(super::super::editor_snapshot(&setup).is_ok());
        assert_eq!(setup, before);
    }

    #[test]
    fn source_table_does_not_invent_historical_inventory_or_reference_selection() {
        let (legacy, _, _) = lifecycle_tests::fixture();
        let table = source_table(&legacy);
        assert_eq!(table.order, NativeSourceTableOrder::Unavailable);
        assert!(table.rows.is_empty());
        assert!(table
            .unavailable_reason
            .unwrap()
            .contains("recorded setup inventory"));
        let setup = fixture();
        let rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .as_ref()
            .unwrap();
        let mut row = rows[1].clone();
        assert!(source_table_selection(&row, &[row.clone()], &setup, None)
            .reason
            .unwrap()
            .contains("another row"));
        row.bindings.clear();
        assert!(source_table_selection(&row, rows, &setup, None)
            .reason
            .unwrap()
            .contains("no compatible References"));
    }

    #[test]
    fn source_table_selection_requires_one_compatible_origin_across_paired_outputs() {
        let mut setup = fixture();
        setup.paired = true;
        let mut area = setup.sources[0].clone();
        area.name = "X-A".into();
        setup.sources.push(area);
        let mut rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .clone()
            .unwrap();
        rows[1].bindings.push(NativeSetupBinding {
            source_name: "X-A".into(),
            option_id: "second".into(),
        });
        let selection = source_table_selection(&rows[1], &rows, &setup, None);
        assert!(selection.available);
        assert_eq!(selection.bindings.len(), 2);
        assert_eq!(selection.bindings[0].source_name, "X-H");
        assert_eq!(selection.bindings[1].source_name, "X-A");
        setup.sources[1].options[1].origin = SourceSelection::Library {
            setup_id: "different-area-origin".into(),
        };
        let selection = source_table_selection(&rows[1], &rows, &setup, None);
        assert!(!selection.available);
        assert!(selection.bindings.is_empty());
        assert!(selection
            .reason
            .unwrap()
            .contains("no compatible References"));
    }

    #[test]
    fn source_table_similarity_keeps_negative_values_and_uses_stable_norms() {
        let setup = fixture();
        let mut rows = setup.native_calibration.unwrap().setup_inventory.unwrap();
        for magnitude in [1.0, 1e300, 1e-300] {
            rows[0].reference.height.as_mut().unwrap().spectra[0].values =
                Some(vec![magnitude, -2.0 * magnitude]);
            rows[1].reference.height.as_mut().unwrap().spectra[0].values =
                Some(vec![-magnitude, 2.0 * magnitude]);
            let (value, status, reason) = source_table_similarity(&rows[1], &rows, None);
            assert_eq!(status, NativeSourceSimilarityStatus::Available);
            assert!((value.unwrap() + 1.0).abs() < 1e-12);
            assert_eq!(reason, None);
        }
        rows[1].reference.height.as_mut().unwrap().spectra[0].values = Some(vec![0.0, 0.0]);
        assert_eq!(
            source_table_similarity(&rows[1], &rows, None).1,
            NativeSourceSimilarityStatus::Unavailable
        );
        rows[1].reference.height.as_mut().unwrap().spectra[0].values = Some(vec![1.0]);
        assert_eq!(
            source_table_similarity(&rows[1], &rows, None).1,
            NativeSourceSimilarityStatus::Unavailable
        );
    }

    #[test]
    fn source_table_similarity_rejects_missing_height_and_ambiguous_selected_baseline() {
        let setup = fixture();
        let mut rows = setup.native_calibration.unwrap().setup_inventory.unwrap();
        rows[1].reference.area = rows[1].reference.height.take();
        let missing_height = source_table_similarity(&rows[1], &rows, None);
        assert_eq!(missing_height.0, None);
        assert!(
            missing_height.2.unwrap().contains("both Height spectra"),
            "must not fall back to Area"
        );
        rows[1].reference.height = rows[1].reference.area.take();
        rows[0].selected = false;
        assert!(source_table_similarity(&rows[1], &rows, None)
            .2
            .unwrap()
            .contains("requires a selected row"));
        rows[0].selected = true;
        let mut second_selected = rows[0].clone();
        second_selected.source_name = "Another selected source".into();
        rows.push(second_selected);
        assert!(source_table_similarity(&rows[1], &rows, None)
            .2
            .unwrap()
            .contains("multiple selected rows"));
        let selected = source_table_similarity(&rows[0], &rows, None);
        assert_eq!(
            selected,
            (None, NativeSourceSimilarityStatus::Selected, None)
        );
    }
    #[test]
    fn canonical_cache_rejects_same_dye_binding_swap_even_with_reprojected_numbers() {
        let mut setup = fixture();
        validate_cache(&setup).unwrap();
        let context = setup.native_calibration.as_mut().unwrap();
        let rows = context.setup_inventory.as_mut().unwrap();
        let a = rows[0].bindings.clone();
        rows[0].bindings = rows[1].bindings.clone();
        rows[1].bindings = a;
        assert!(cache(rows, context.alternative_setup.as_ref().unwrap())
            .unwrap_err()
            .contains("option binding is invalid"));
        let mut setup = fixture();
        setup
            .native_calibration
            .as_mut()
            .unwrap()
            .alternative_setup
            .as_mut()
            .unwrap()
            .sources[0]
            .options[0]
            .values
            .as_mut()
            .unwrap()[1] += 0.01;
        assert!(validate_cache(&setup)
            .unwrap_err()
            .contains("cache disagrees"));
    }
    #[test]
    fn full_inventory_qc_scan_keeps_unselected_empty_rows_and_pulse_order() {
        let setup = fixture();
        let context = setup.native_calibration.as_ref().unwrap();
        let mut rows = context.setup_inventory.clone().unwrap();
        rows[0]
            .reference
            .height
            .as_mut()
            .unwrap()
            .channel_parameter_qc_gain_coefficients = SavedField::Null;
        let mut first = rows[0].clone();
        first.identity = NativeSetupIdentity::Control {
            sample_id: "empty".into(),
        };
        first.origins = vec![SourceSelection::Control {
            sample_id: "empty".into(),
        }];
        first.source_name = "empty".into();
        first.dye = "Unstained".into();
        first.is_unstained = true;
        first.selected = false;
        first.bindings.clear();
        first.reference.height.as_mut().unwrap().spectra.clear();
        first
            .reference
            .height
            .as_mut()
            .unwrap()
            .channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-H", 5.), ("C2-H", 7.)]));
        let mut area = first.reference.height.as_ref().unwrap().clone();
        area.channels = vec!["C1".into(), "C2".into()];
        area.channel_parameters = vec!["C1-A".into(), "C2-A".into()];
        area.channel_parameter_qc_gain_coefficients = SavedField::Null;
        first.reference.area = Some(area.clone());
        area.channel_parameter_qc_gain_coefficients = d(numbers(&[("C1-A", 13.), ("C2-A", 17.)]));
        rows[1].reference.area = Some(area);
        rows[1].selected = false;
        rows.push(first);
        let prepared = prepared_for_apply(&rows, None).unwrap();
        assert_eq!(prepared[0].source_name, "empty");
        assert!(prepared[0].bindings.is_empty());
        assert!(!prepared[0].selected);
        assert_eq!(
            first_qc(&prepared, true).unwrap(),
            Some(numbers(&[("C1-H", 5.), ("C2-H", 7.)]))
        );
        assert_eq!(
            first_qc(&prepared, false).unwrap(),
            Some(numbers(&[("C1-A", 13.), ("C2-A", 17.)]))
        );
    }
    #[test]
    fn selected_unstained_background_is_independent_of_zero_af_output_inventory() {
        let mut setup = fixture();
        setup.backgrounds=serde_json::from_value(serde_json::json!([{"owner":"cells","families":[{"detector_indices":[0,1],"values":[2.,3.],"unavailable_reason":null}]}])).unwrap();
        let mut rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .clone()
            .unwrap();
        let mut reference = refs();
        reference.height.as_mut().unwrap().spectra.clear();
        reference.height.as_mut().unwrap().backgrounds[0].values = Some(vec![31., 37.]);
        rows.push(NativeSetupRow {
            imported_from: None,
            identity: NativeSetupIdentity::Control {
                sample_id: "background".into(),
            },
            dye: "cells".into(),
            source_name: "background sample".into(),
            is_unstained: true,
            selected: false,
            origins: vec![SourceSelection::Control {
                sample_id: "background".into(),
            }],
            emission: SavedField::Missing,
            import_instrument: None,
            library_metadata: None,
            reference,
            bindings: vec![],
        });
        let mut projected = cache(&rows, &setup).unwrap();
        assert_eq!(
            projected.backgrounds[0].families[0].values,
            Some(vec![31., 37.])
        );
        omit_unselected_unstained(&rows, projected.native_calibration.as_mut().unwrap());
        refresh_raw_options(&mut projected).unwrap();
        assert_eq!(projected.backgrounds[0].families[0].values, None);
        rows.last_mut().unwrap().selected = true;
        let mut projected = cache(&rows, &setup).unwrap();
        omit_unselected_unstained(&rows, projected.native_calibration.as_mut().unwrap());
        refresh_raw_options(&mut projected).unwrap();
        assert_eq!(
            projected.backgrounds[0].families[0].values,
            Some(vec![31., 37.])
        );
    }
    #[test]
    fn missing_emission_blocks_source_commit_but_not_private_output_preparation() {
        let setup = fixture();
        let mut rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .clone()
            .unwrap();
        rows[1].dye = "Y".into();
        rows[1].emission = SavedField::Missing;
        assert!(prepared(&rows, None).is_ok());
        assert!(prepared_for_apply(&rows, None)
            .unwrap_err()
            .contains("emission display metadata"));
    }
    #[test]
    fn sorting_uses_final_setup_display_before_row_reference_and_never_first_dye() {
        let setup = fixture();
        let mut rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .clone()
            .unwrap();
        rows[0].dye = "X".into();
        rows[1].dye = "Y".into();
        rows[0].emission = emission("R2");
        rows[1].emission = emission("B10");
        rows[0].reference.height.as_mut().unwrap().spectra[0].emission_channel = Some("BL1".into());
        let sorted = prepared_for_apply(&rows, None).unwrap();
        assert_eq!(sorted[0].source_name, "second");
        assert_eq!(channel_cmp("B2", "B10"), std::cmp::Ordering::Less);
        assert_eq!(channel_cmp("YG2", "Y1"), std::cmp::Ordering::Less);
    }

    #[test]
    fn source_apply_persists_reverse_mapped_emission_including_reference_fallback() {
        let setup = fixture();
        let mut rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .clone()
            .unwrap();
        rows[0].reference.height.as_mut().unwrap().spectra[0].emission_channel = Some("BL2".into());
        rows[0].emission = d(SavedSetupEmission {
            channel_id: 0,
            channels: SavedEmissionMap {
                missing_is_null: true,
                rows: vec![SavedEmissionChannel {
                    id: 2,
                    display_name: Some("B2".into()),
                }],
            },
        });
        let untouched = rows.clone();
        let opened = prepared(&rows, None).unwrap();
        assert_eq!(opened[0].emission, rows[0].emission);
        let saved = prepared_for_apply(&rows, None).unwrap();
        let SavedField::Decoded { value } = &saved[0].emission else {
            panic!()
        };
        assert_eq!(value.channel_id, 2);
        assert_eq!(prepared_for_apply(&saved, None).unwrap(), saved);
        assert_eq!(rows, untouched);

        rows[0].emission = d(SavedSetupEmission {
            channel_id: 2,
            channels: SavedEmissionMap {
                missing_is_null: true,
                rows: vec![
                    SavedEmissionChannel {
                        id: 1,
                        display_name: Some("B1".into()),
                    },
                    SavedEmissionChannel {
                        id: 2,
                        display_name: Some("B1".into()),
                    },
                ],
            },
        });
        let saved = prepared_for_apply(&rows, None).unwrap();
        let SavedField::Decoded { value } = &saved[0].emission else {
            panic!()
        };
        assert_eq!(
            value.channel_id, 1,
            "native reverse lookup chooses first exact display match"
        );
    }

    #[test]
    fn incomplete_reverse_display_mapping_is_not_invented_as_nonfl() {
        let mut channels = SavedEmissionMap {
            missing_is_null: false,
            rows: vec![SavedEmissionChannel {
                id: 1,
                display_name: Some("B1".into()),
            }],
        };
        assert!(saved_emission_id("B2", &channels)
            .unwrap_err()
            .contains("reverse mapping is unavailable"));
        channels.missing_is_null = true;
        assert_eq!(saved_emission_id("B2", &channels).unwrap(), 0);
    }

    #[test]
    fn source_apply_rejects_unverified_channel_names_without_blocking_outputs() {
        let setup = fixture();
        let mut rows = setup
            .native_calibration
            .as_ref()
            .unwrap()
            .setup_inventory
            .clone()
            .unwrap();
        for name in ["B-2", "b2", " B2 ", "B2!", "FSC", "2", "Β2"] {
            rows[0].emission = emission(name);
            let before = rows.clone();
            assert_eq!(prepared(&rows, None).unwrap(), before, "{name}");
            assert!(
                prepared_for_apply(&rows, None)
                    .unwrap_err()
                    .contains("uppercase letter prefixes and decimal channel numbers"),
                "{name}"
            );
            assert_eq!(rows, before, "rejected Apply must not mutate input: {name}");
        }
        for name in ["B2", "B10", "CUSTOM2"] {
            rows[0].emission = emission(name);
            assert!(prepared_for_apply(&rows, None).is_ok(), "{name}");
        }
        assert_eq!(channel_cmp("CUSTOM2", "B2"), std::cmp::Ordering::Less);
        rows[0].emission = emission("");
        let reference = &mut rows[0].reference;
        for pulse in reference.height.iter_mut().chain(&mut reference.area) {
            for spectrum in &mut pulse.spectra {
                spectrum.emission_channel = None;
            }
        }
        assert!(prepared_for_apply(&rows, None).is_ok());
    }
}
