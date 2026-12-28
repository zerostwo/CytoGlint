//! Pure source-local preparation for saved spectral control samples. This is the
//! ordered default/fallback portion of ExpDoc.ReadSampleCompensation, not owner
//! aggregation, reference fitting, or an instruction to replace accepted models.
//! Callers must supply projections freshly read from the archived source.
use crate::{
    ncf_compensation::{NcfCompensation, NcfCompensationFlags, NcfMatrix},
    ncf_groups::NcfSpecimenFlags,
    ncf_saved_state::SavedField,
    ncf_spectral::NcfSpectral,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreparedSpectralControlLoad {
    pub applied_original: NcfSpectral,
    pub applied_after_defaults: NcfSpectral,
    pub effective_unmix_type: i32,
    /// Native mode migration's return flag. Legacy 1 -> WLS 3 returns false.
    pub mode_migration_trigger: bool,
    pub may_validate_saved_models: bool,
    pub automatic: SavedField<NcfMatrix>,
    pub local_ordinary: SavedField<NcfMatrix>,
    pub local_automatic: SavedField<NcfMatrix>,
    pub local_spectral: SavedField<NcfSpectral>,
    pub local_residual: SavedField<NcfMatrix>,
    pub diagnostics: Vec<String>,
    pub limitations: Vec<String>,
}

fn decoded<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn nullable<T: Clone>(value: &Option<T>) -> SavedField<T> {
    value
        .as_ref()
        .map_or(SavedField::Null, |v| decoded(v.clone()))
}
fn null_default<T: Clone>(
    field: &SavedField<T>,
    name: &str,
    notes: &mut Vec<String>,
) -> SavedField<T> {
    if matches!(field, SavedField::Missing) {
        notes.push(format!(
            "{name}: absent field restored to native null default"
        ));
        SavedField::Null
    } else {
        field.clone()
    }
}
fn fallback<T: Clone>(
    field: SavedField<T>,
    source: &SavedField<T>,
    name: &str,
    notes: &mut Vec<String>,
) -> SavedField<T> {
    if matches!(field, SavedField::Null) {
        notes.push(format!(
            "{name}: native null fallback cloned the preceding applied baseline"
        ));
        source.clone()
    } else {
        field
    }
}
/// Native callback allocates an empty CompMatrix, distinct from an identity
/// matrix over inferred channels and distinct from an explicit serialized null.
pub fn empty_saved_matrix() -> NcfMatrix {
    NcfMatrix {
        parameters: vec![],
        negative_inverse: vec![],
        disabled_parameters: vec![],
        hidden_parameters: vec![],
        unsupported_fields: vec![],
        metadata_fields: vec![],
    }
}
/// CheckToChangeCompensationUmixType: known modes unchanged; legacy mode1 becomes
/// WLS without asserting the migration trigger; unknown modes become LS with it.
pub fn migrated_unmix_type(mode: i32) -> (i32, bool) {
    match mode {
        0 | 2 | 3 => (mode, false),
        1 => (3, false),
        _ => (2, true),
    }
}

pub fn prepare_control_sample(
    comp: &NcfCompensation,
    applied: &NcfSpectral,
    owner_control_type: i32,
    owner_flags: &NcfSpecimenFlags,
) -> Result<PreparedSpectralControlLoad, String> {
    // Existing NcfCompensation intentionally collapses absent/null applied
    // residuals. Do not fabricate the information lost by that older projection.
    let applied_residual = match &comp.residual {
        Some(matrix) => decoded(matrix.clone()),
        None => SavedField::Invalid { error: "Applied residual projection does not distinguish missing callback-empty from explicit null; fresh field presence is required".into() },
    };
    prepare_control_sample_with_applied_residual(
        comp,
        applied,
        owner_control_type,
        owner_flags,
        &applied_residual,
    )
}

/// Optional exact applied-residual carrier from the fresh archived Compensation.
/// Missing becomes callback-empty; Null remains null. This avoids the historical
/// Option projection's loss of field presence when a local-null fallback needs it.
pub fn prepare_control_sample_with_applied_residual(
    comp: &NcfCompensation,
    applied: &NcfSpectral,
    owner_control_type: i32,
    owner_flags: &NcfSpecimenFlags,
    applied_residual: &SavedField<NcfMatrix>,
) -> Result<PreparedSpectralControlLoad, String> {
    if !matches!(owner_control_type, 3 | 4) {
        return Err("Saved spectral-control preparation requires owner control type 3 or 4".into());
    }
    if !comp.embedded_present {
        return Err("Saved spectral-control preparation requires an embedded Compensation".into());
    }
    if comp.unmix_type != applied.source_unmix_type {
        return Err("Applied reference mode disagrees with enclosing Compensation".into());
    }
    let (mode, mode_migration_trigger) = migrated_unmix_type(comp.unmix_type);
    let may_validate = !comp.flags.need_manual_update && !comp.flags.need_manual_validate;
    let mut notes = vec![];
    if mode != comp.unmix_type {
        notes.push(format!(
            "Saved unmix mode {} migrates to {mode}",
            comp.unmix_type
        ));
    }
    let ordinary = nullable(&comp.ordinary);
    let automatic = fallback(
        null_default(
            &comp.saved_states.auto_ordinary,
            "automatic matrix",
            &mut notes,
        ),
        &ordinary,
        "automatic matrix",
        &mut notes,
    );
    let mut local_ordinary = null_default(
        &comp.saved_states.control_ordinary,
        "local ordinary matrix",
        &mut notes,
    );
    let mut local_automatic = null_default(
        &comp.saved_states.control_auto_ordinary,
        "local automatic matrix",
        &mut notes,
    );
    let mut local_spectral = null_default(
        &comp.saved_states.control_spectral,
        "local references",
        &mut notes,
    );
    // Local fallback precedes applied normalization/origin migration. Consequently
    // local references can legitimately keep different calibration metadata.
    let mut preceding_applied = applied.clone();
    preceding_applied.source_unmix_type = mode;
    if !owner_flags.control_sample_with_all_dyes {
        local_ordinary = fallback(
            local_ordinary,
            &ordinary,
            "local ordinary matrix",
            &mut notes,
        );
        local_automatic = fallback(
            local_automatic,
            &automatic,
            "local automatic matrix",
            &mut notes,
        );
        local_spectral = fallback(
            local_spectral,
            &decoded(preceding_applied.clone()),
            "local references",
            &mut notes,
        );
    }
    if let SavedField::Decoded { value } = &mut local_spectral {
        // This value's mode/weights come from its enclosing Compensation; the
        // ControlRefSpectras payload has no independent unmix-mode field.
        value.source_unmix_type = mode;
    }
    let mut applied_after_defaults = preceding_applied;
    applied_after_defaults
        .calibration
        .spectra_normal_to_data_peak = decoded(owner_flags.spectra_normal_to_data_peak);
    match &applied_after_defaults.calibration.origin_channel_gains {
        SavedField::Missing | SavedField::Null => {
            applied_after_defaults.calibration.origin_channel_gains = match &applied_after_defaults
                .calibration
                .channel_gains
            {
                SavedField::Missing | SavedField::Null => SavedField::Null,
                SavedField::Decoded { value } => {
                    notes.push("Applied reference origin gains cloned from current gains after local-reference fallback".into());
                    decoded(value.clone())
                }
                SavedField::Invalid { error } => SavedField::Invalid {
                    error: format!(
                        "Cannot restore applied origin gains from invalid current gains: {error}"
                    ),
                },
            };
        }
        _ => {}
    }
    let local_residual = match &comp.saved_states.control_residual {
        SavedField::Missing => {
            notes.push("Absent local residual restores the callback-created empty matrix; it does not clone the applied residual".into());
            decoded(empty_saved_matrix())
        }
        SavedField::Null => {
            notes.push("Explicit null local residual clones the applied residual".into());
            match applied_residual {
                SavedField::Missing => decoded(empty_saved_matrix()),
                other => other.clone(),
            }
        }
        other => other.clone(),
    };
    Ok(PreparedSpectralControlLoad {
        applied_original: applied.clone(), applied_after_defaults, effective_unmix_type: mode,
        mode_migration_trigger, may_validate_saved_models: may_validate, automatic,
        local_ordinary, local_automatic, local_spectral, local_residual, diagnostics: notes,
        limitations: vec![
            "This is source-local default/fallback preparation, not a completed vendor load or live registry activation".into(),
            "Channel-matrix validation, old-file peak-channel repair and acquisition laser validation are separate ordered dependencies; no missing peak mapping is guessed".into(),
            "Owner aggregation, self-source override, recipient synchronization and gate/statistic refresh have not run".into(),
        ],
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectralLoadChild {
    pub unmix_type: i32,
    pub has_data: bool,
    pub flags: NcfCompensationFlags,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnerLoadDecision {
    pub effective_owner_mode: i32,
    pub mode_migration_trigger: bool,
    pub should_sync: bool,
    /// Indices refer to the caller's exact saved direct-child sequence.
    pub mismatched_acquired_children: Vec<usize>,
    pub children_after_mode_check: Vec<SpectralLoadChild>,
}
/// The caller supplies direct owner children after source-local preparation;
/// this helper performs mode migration and the exact ExpDoc owner guard only.
pub fn owner_load_trigger(
    owner_mode: i32,
    children: &[SpectralLoadChild],
) -> Result<OwnerLoadDecision, String> {
    if children.len() > 10_000 {
        return Err("Too many saved control children".into());
    }
    let (mode, mut changed) = migrated_unmix_type(owner_mode);
    let mut result = children.to_vec();
    let mut mismatched = vec![];
    for (index, child) in result.iter_mut().enumerate() {
        child.unmix_type = migrated_unmix_type(child.unmix_type).0;
        if child.has_data && child.unmix_type != mode {
            child.flags.need_manual_update = true;
            changed = true;
            mismatched.push(index);
        }
    }
    let should_sync = changed
        || !result
            .iter()
            .any(|c| c.flags.need_manual_update || c.flags.need_manual_validate);
    Ok(OwnerLoadDecision {
        effective_owner_mode: mode,
        mode_migration_trigger: changed,
        should_sync,
        mismatched_acquired_children: mismatched,
        children_after_mode_check: result,
    })
}
/// Exact Specimen target guard. Manual-unmix and ordinary EnableLink flags are
/// intentionally not among these triggers. Short-circuit guards do not require
/// decoding a validation-parameter list that they never inspect.
pub fn control_sync_trigger(
    all_dyes: bool,
    force: bool,
    owner: &NcfCompensationFlags,
    sample: &NcfCompensationFlags,
    manual_validate_parameters: &SavedField<Vec<String>>,
) -> Result<bool, String> {
    if !all_dyes {
        return Ok(false);
    }
    if force
        || owner.sync_expired_from_specimen_to_control_sample
        || owner.need_manual_sync_from_specimen_to_control_sample
        || sample.sync_expired_from_specimen_to_control_sample
        || sample.need_manual_sync_from_specimen_to_control_sample
    {
        return Ok(true);
    }
    if sample.need_manual_validate {
        return Ok(false);
    }
    match manual_validate_parameters {
        SavedField::Missing | SavedField::Null => Ok(false),
        SavedField::Decoded { value } if value.len() <= 10_000 => Ok(!value.is_empty()),
        SavedField::Decoded { .. } => Err("Too many manual validation parameters".into()),
        SavedField::Invalid { error } => {
            Err(format!("Invalid manual validation parameters: {error}"))
        }
    }
}

/// Fresh archived graph entry point. Legacy ordinary overrides need the document
/// table; use `prepare_control_graph_with_legacy` when that table is available.
pub fn prepare_control_graph(
    bytes: &[u8],
    owner_control_type: i32,
    owner_flags: &NcfSpecimenFlags,
) -> Result<PreparedSpectralControlLoad, String> {
    prepare_graph(bytes, owner_control_type, owner_flags, None)
}
pub fn prepare_control_graph_with_legacy(
    bytes: &[u8],
    owner_control_type: i32,
    owner_flags: &NcfSpecimenFlags,
    legacy: &[NcfCompensation],
) -> Result<PreparedSpectralControlLoad, String> {
    prepare_graph(bytes, owner_control_type, owner_flags, Some(legacy))
}
fn prepare_graph(
    bytes: &[u8],
    owner_control_type: i32,
    owner_flags: &NcfSpecimenFlags,
    legacy: Option<&[NcfCompensation]>,
) -> Result<PreparedSpectralControlLoad, String> {
    use crate::{
        ncf_compensation, ncf_spectral,
        nrbf::{self, Value},
    };
    let doc = nrbf::parse(bytes)?;
    let mut comp = ncf_compensation::inspect_graph(bytes)?;
    if let Some(legacy) = legacy {
        ncf_compensation::resolve_legacy(&mut comp, legacy)?;
    }
    let graph = doc.root()?.as_class().ok_or("Expected SampleGraph")?;
    let raw = doc.resolve(
        graph
            .member("_compensation")
            .ok_or("Missing embedded Compensation")?,
    )?;
    let applied =
        ncf_spectral::inspect_value(&doc, raw)?.ok_or("Missing applied reference payload")?;
    let raw = raw.as_class().ok_or("Expected embedded Compensation")?;
    let residual = match raw.member("_compMatrixForUnmixed") {
        None => SavedField::Missing,
        Some(value) => match doc.resolve(value)? {
            Value::Null => SavedField::Null,
            value => decoded(ncf_compensation::matrix(&doc, value)?),
        },
    };
    let mut result = prepare_control_sample_with_applied_residual(
        &comp,
        &applied,
        owner_control_type,
        owner_flags,
        &residual,
    )?;
    if legacy.is_none() && comp.legacy_compensation_id != 0 {
        result.limitations.push(format!("Legacy ordinary compensation ID {} has not been resolved from the document table; ordinary fallbacks reflect the embedded matrix only", comp.legacy_compensation_id));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ncf_saved_state::NcfSavedStates, ncf_spectral_calibration::SavedSpectralCalibration,
    };
    use std::collections::BTreeMap;
    fn matrix(value: f64) -> NcfMatrix {
        NcfMatrix {
            parameters: vec!["X-H".into()],
            negative_inverse: vec![vec![value]],
            ..empty_saved_matrix()
        }
    }
    fn comp() -> NcfCompensation {
        NcfCompensation {
            embedded_present: true,
            legacy_compensation_id: 0,
            resolved_legacy_id: None,
            id: 1,
            unmix_type: 2,
            ordinary: Some(matrix(-2.)),
            residual: Some(matrix(-3.)),
            flags: Default::default(),
            saved_states: NcfSavedStates::default(),
            diagnostics: vec![],
        }
    }
    fn references() -> NcfSpectral {
        NcfSpectral {
            source_unmix_type: 2,
            calibration: SavedSpectralCalibration {
                spectra_normal_to_data_peak: decoded(false),
                channel_gains: decoded(BTreeMap::from([("BL1".into(), 200.)])),
                origin_channel_gains: SavedField::Null,
                ..Default::default()
            },
            height: None,
            area: None,
            disabled_dyes: vec![],
            unstained_controls: BTreeMap::new(),
            active_unstained_owner: None,
            weights: None,
            archived_metadata_fields: vec![],
        }
    }
    fn flags(all: bool) -> NcfSpecimenFlags {
        NcfSpecimenFlags {
            control_sample_with_all_dyes: all,
            spectra_normal_to_data_peak: true,
            ..Default::default()
        }
    }
    fn value<T>(s: &SavedField<T>) -> &T {
        match s {
            SavedField::Decoded { value } => value,
            _ => panic!("expected decoded"),
        }
    }
    #[test]
    fn local_reference_fallback_precedes_owner_normalization_and_origin_fill() {
        let c = comp();
        let original = references();
        let r = prepare_control_sample(&c, &original, 3, &flags(false)).unwrap();
        assert_eq!(r.applied_original, original);
        assert_eq!(value(&r.local_spectral).calibration, original.calibration);
        assert_eq!(
            r.applied_after_defaults
                .calibration
                .spectra_normal_to_data_peak,
            decoded(true)
        );
        assert_eq!(
            r.applied_after_defaults.calibration.origin_channel_gains,
            original.calibration.channel_gains
        );
        assert_eq!(original.calibration.origin_channel_gains, SavedField::Null);
        assert_eq!(value(&r.automatic), c.ordinary.as_ref().unwrap());
        assert_eq!(r.local_automatic, r.automatic);
    }
    #[test]
    fn all_dyes_suppresses_only_three_local_fallbacks() {
        let mut c = comp();
        c.saved_states.control_residual = SavedField::Null;
        let r = prepare_control_sample(&c, &references(), 4, &flags(true)).unwrap();
        assert!(matches!(r.local_ordinary, SavedField::Null));
        assert!(matches!(r.local_automatic, SavedField::Null));
        assert!(matches!(r.local_spectral, SavedField::Null));
        assert_eq!(value(&r.automatic), c.ordinary.as_ref().unwrap());
        assert_eq!(value(&r.local_residual), c.residual.as_ref().unwrap());
    }
    #[test]
    fn missing_local_residual_is_empty_but_null_clones_applied() {
        let mut c = comp();
        let refs = references();
        assert_eq!(
            value(
                &prepare_control_sample(&c, &refs, 3, &flags(false))
                    .unwrap()
                    .local_residual
            ),
            &empty_saved_matrix()
        );
        c.saved_states.control_residual = SavedField::Null;
        assert_eq!(
            value(
                &prepare_control_sample(&c, &refs, 3, &flags(false))
                    .unwrap()
                    .local_residual
            ),
            c.residual.as_ref().unwrap()
        );
        c.residual = None;
        assert!(matches!(
            prepare_control_sample(&c, &refs, 3, &flags(false))
                .unwrap()
                .local_residual,
            SavedField::Invalid { .. }
        ));
        let missing = prepare_control_sample_with_applied_residual(
            &c,
            &refs,
            3,
            &flags(false),
            &SavedField::Missing,
        )
        .unwrap();
        assert_eq!(value(&missing.local_residual), &empty_saved_matrix());
        let null = prepare_control_sample_with_applied_residual(
            &c,
            &refs,
            3,
            &flags(false),
            &SavedField::Null,
        )
        .unwrap();
        assert!(matches!(null.local_residual, SavedField::Null));
    }
    #[test]
    fn saved_local_values_and_invalid_auxiliary_are_not_replaced() {
        let mut c = comp();
        let mut local = references();
        local.calibration.channel_gains = decoded(BTreeMap::from([("BL1".into(), 99.)]));
        c.saved_states.control_spectral = decoded(local.clone());
        c.saved_states.control_auto_ordinary = SavedField::Invalid {
            error: "saved corruption".into(),
        };
        c.saved_states.auto_ordinary = decoded(matrix(-7.));
        c.flags.need_manual_update = true;
        let r = prepare_control_sample(&c, &references(), 3, &flags(false)).unwrap();
        assert_eq!(value(&r.local_spectral), &local);
        assert!(matches!(r.local_automatic, SavedField::Invalid { .. }));
        assert_eq!(value(&r.automatic), &matrix(-7.));
        assert!(!r.may_validate_saved_models);
        assert_eq!(c.saved_states.control_spectral, decoded(local));
    }
    #[test]
    fn legacy_mode_conversion_is_not_the_owner_migration_trigger() {
        assert_eq!(migrated_unmix_type(1), (3, false));
        assert_eq!(migrated_unmix_type(99), (2, true));
        let child = SpectralLoadChild {
            unmix_type: 1,
            has_data: true,
            flags: NcfCompensationFlags {
                need_manual_validate: true,
                ..Default::default()
            },
        };
        let d = owner_load_trigger(3, &[child]).unwrap();
        assert!(!d.should_sync);
        assert!(!d.mode_migration_trigger);
        let d = owner_load_trigger(99, &[]).unwrap();
        assert!(d.should_sync && d.mode_migration_trigger);
        let mut c = comp();
        c.unmix_type = 1;
        let mut refs = references();
        refs.source_unmix_type = 1;
        let r = prepare_control_sample(&c, &refs, 3, &flags(false)).unwrap();
        assert_eq!(r.effective_unmix_type, 3);
        assert_eq!(value(&r.local_spectral).source_unmix_type, 3);
        assert_eq!(r.applied_original.source_unmix_type, 1);
    }
    #[test]
    fn acquired_child_mode_mismatch_overrides_pending_validation_guard() {
        let child = SpectralLoadChild {
            unmix_type: 2,
            has_data: true,
            flags: NcfCompensationFlags {
                need_manual_validate: true,
                ..Default::default()
            },
        };
        let r = owner_load_trigger(3, std::slice::from_ref(&child)).unwrap();
        assert!(r.should_sync);
        assert_eq!(r.mismatched_acquired_children, [0]);
        assert!(r.children_after_mode_check[0].flags.need_manual_update);
        let mut no_data = child;
        no_data.has_data = false;
        assert!(!owner_load_trigger(3, &[no_data]).unwrap().should_sync);
        let unmix_only = SpectralLoadChild {
            unmix_type: 3,
            has_data: true,
            flags: NcfCompensationFlags {
                need_manual_unmix: true,
                ..Default::default()
            },
        };
        assert!(owner_load_trigger(3, &[unmix_only]).unwrap().should_sync);
    }
    #[test]
    fn target_sync_predicate_preserves_native_short_circuit_and_diff_parameters() {
        let owner = NcfCompensationFlags::default();
        let mut sample = NcfCompensationFlags::default();
        let bad: SavedField<Vec<String>> = SavedField::Invalid {
            error: "unknown".into(),
        };
        assert!(!control_sync_trigger(false, true, &owner, &sample, &bad).unwrap());
        assert!(control_sync_trigger(true, true, &owner, &sample, &bad).unwrap());
        sample.need_manual_validate = true;
        assert!(!control_sync_trigger(true, false, &owner, &sample, &bad).unwrap());
        sample.need_manual_validate = false;
        assert!(control_sync_trigger(true, false, &owner, &sample, &bad).is_err());
        assert!(
            control_sync_trigger(true, false, &owner, &sample, &decoded(vec!["X-H".into()]))
                .unwrap()
        );
        sample.need_manual_unmix = true;
        sample.enable_link = true;
        assert!(!control_sync_trigger(true, false, &owner, &sample, &SavedField::Missing).unwrap());
        sample.need_manual_sync_from_specimen_to_control_sample = true;
        assert!(control_sync_trigger(true, false, &owner, &sample, &bad).unwrap());
    }
    #[test]
    fn scope_and_collection_guards_are_explicit() {
        assert!(prepare_control_sample(&comp(), &references(), 1, &flags(false)).is_err());
        let mut c = comp();
        c.embedded_present = false;
        assert!(prepare_control_sample(&c, &references(), 3, &flags(false)).is_err());
        let c = SpectralLoadChild {
            unmix_type: 2,
            has_data: false,
            flags: Default::default(),
        };
        assert!(owner_load_trigger(2, &vec![c; 10001]).is_err());
    }
}
