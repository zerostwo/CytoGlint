//! Ordered, pure saved-control owner aggregation. Inputs are source-derived and
//! already selected in native document order; this module does not select donors,
//! activate models, fit events, or reinterpret ordinary linking as subscriptions.
use crate::{
    ncf_acquisition_effective::NcfEffectiveAcquisition,
    ncf_compensation::NcfMatrix,
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedBackground, SavedReferencePulse, SavedReferenceSpectra, SavedSpectrum},
    ncf_spectral_calibration::SavedSpectrumCalibration,
    ncf_spectral_transition::{self, SavedGainTarget, SavedLaserTarget},
};
use nalgebra::DMatrix;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
type Map = BTreeMap<String, f64>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnerDyeParameter {
    pub parameter: String,
    /// None means the native parameter/FL-channel join supplied no AF check.
    pub auto_fluorescence: Option<bool>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnerChannelSelection {
    /// None is the native null dyeParameters argument (library-only layout).
    pub dye_parameters: Option<Vec<OwnerDyeParameter>>,
    pub unstained_names: Option<Vec<String>>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnerChannelLayout {
    pub channels: Vec<String>,
    pub channel_parameters: Vec<String>,
    /// Missing is unknown; Null is an explicit native call without sample config.
    pub source_selection: SavedField<OwnerChannelSelection>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnerCalibrationContext {
    pub gain_target: SavedGainTarget,
    pub laser_target: SavedLaserTarget,
    pub origin_channel_gains: Option<Map>,
    pub origin_gain_custom: bool,
    pub normalization_to_peak: bool,
    pub height_layout: Option<OwnerChannelLayout>,
    pub area_layout: Option<OwnerChannelLayout>,
    /// Native first-control ValidateForDyesUnmixed result, when layout repair is needed.
    pub residual_layout: Option<NcfMatrix>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnedDye {
    pub name: String,
    pub auto_fluorescence: bool,
    pub unstained_owner: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SelectedLocalDonor {
    pub source_key: String,
    pub references: Option<SavedReferenceSpectra>,
    pub residual: Option<NcfMatrix>,
    pub owned_dyes: Vec<OwnedDye>,
    pub owned_residual_parameters: Vec<String>,
    pub unstained_sample_name: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectedLocalDonor {
    pub source_key: String,
    pub references: Option<SavedReferenceSpectra>,
    pub residual: Option<NcfMatrix>,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OwnerMergeResult {
    pub references: SavedReferenceSpectra,
    pub residual: NcfMatrix,
    pub projected_donors: Vec<ProjectedLocalDonor>,
    pub diagnostics: Vec<String>,
}
fn decoded<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn nullable<T>(value: Option<T>) -> SavedField<T> {
    value.map_or(SavedField::Null, decoded)
}
fn known<'a, T>(value: &'a SavedField<T>, name: &str) -> Result<Option<&'a T>, String> {
    match value {
        SavedField::Decoded { value } => Ok(Some(value)),
        SavedField::Null => Ok(None),
        SavedField::Missing => Err(format!("Unknown owner merge field: {name}")),
        SavedField::Invalid { error } => Err(format!("Invalid owner merge field {name}: {error}")),
    }
}
fn required<'a, T>(value: &'a SavedField<T>, name: &str) -> Result<&'a T, String> {
    known(value, name)?.ok_or_else(|| format!("Null owner merge field: {name}"))
}
fn names(values: &[String]) -> Result<(), String> {
    if values.len() > 512
        || values.iter().any(|v| v.is_empty() || v.contains('\0'))
        || values.iter().collect::<BTreeSet<_>>().len() != values.len()
    {
        return Err("Unbounded or duplicate owner merge identities".into());
    }
    Ok(())
}
/// Convenience for an acquired first control. QC selection remains the caller's
/// responsibility: replace height_qc/area_qc with the native first-QC-source result
/// when it differs. Sample dye-layout joins are not invented from detector names.
pub fn context_from_acquired(
    acq: &NcfEffectiveAcquisition,
    normalization_to_peak: bool,
) -> Result<OwnerCalibrationContext, String> {
    let gains = required(&acq.gains, "acquired gains")?;
    let mut custom = false;
    for gain in &gains.channels {
        custom |= gain
            .custom
            .ok_or("Unknown acquired default/custom gain classification")?;
    }
    let qc = required(&acq.qc, "acquired QC")?;
    let layout = |channels: &SavedField<Vec<String>>,
                  parameters: &SavedField<Vec<String>>|
     -> Result<OwnerChannelLayout, String> {
        Ok(OwnerChannelLayout {
            channels: required(channels, "acquired reference channels")?.clone(),
            channel_parameters: required(parameters, "acquired reference parameters")?.clone(),
            source_selection: SavedField::Missing,
        })
    };
    Ok(OwnerCalibrationContext {
        gain_target: SavedGainTarget {
            linear_gain: *required(&acq.linear_gain, "acquired gain mode")?,
            channel_gains: Some(gains.channel_gains.clone()),
            height_qc: qc.height.clone(),
            area_qc: qc.area.clone(),
        },
        laser_target: required(&acq.lasers, "acquired lasers")?.target.clone(),
        origin_channel_gains: Some(gains.channel_gains.clone()),
        origin_gain_custom: custom,
        normalization_to_peak,
        height_layout: Some(layout(
            &acq.selection.height_channels,
            &acq.selection.height_parameters,
        )?),
        area_layout: Some(layout(
            &acq.selection.area_channels,
            &acq.selection.area_parameters,
        )?),
        residual_layout: None,
    })
}
fn validate_pulse(p: &SavedReferencePulse) -> Result<(), String> {
    names(&p.channels)?;
    names(&p.channel_parameters)?;
    if p.channels.len() != p.channel_parameters.len()
        || p.channel_use_flags
            .as_ref()
            .is_some_and(|f| f.len() != p.channels.len())
        || p.spectra.len() > 512
        || p.backgrounds.len() > 512
    {
        return Err("Invalid owner pulse shape".into());
    }
    for v in p
        .spectra
        .iter()
        .filter_map(|s| s.values.as_ref())
        .chain(p.backgrounds.iter().filter_map(|s| s.values.as_ref()))
    {
        if !v.is_empty() && (v.len() != p.channels.len() || v.iter().any(|n| !n.is_finite())) {
            return Err("Invalid owner reference vector".into());
        }
    }
    let mut seen = BTreeSet::new();
    if p.spectra
        .iter()
        .filter_map(|s| s.parameter.as_ref())
        .any(|s| !seen.insert(s))
    {
        return Err("Duplicate owner dye parameters".into());
    }
    seen.clear();
    if p.backgrounds
        .iter()
        .filter_map(|s| s.parameter.as_ref())
        .any(|s| !seen.insert(s))
    {
        return Err("Duplicate owner background parameters".into());
    }
    Ok(())
}
fn validate_refs(r: &SavedReferenceSpectra) -> Result<(), String> {
    for p in [&r.height, &r.area].into_iter().flatten() {
        validate_pulse(p)?
    }
    if r.unstained_controls.len() > 512 {
        return Err("Too many unstained owners".into());
    }
    Ok(())
}
/// Native cross-pulse merge intentionally prefers height flags. Its area-only
/// branch returns the height dictionary (null/empty), rather than the area map.
pub fn owner_use_flags(
    r: &SavedReferenceSpectra,
) -> Result<Option<BTreeMap<String, bool>>, String> {
    validate_refs(r)?;
    let map = |p: &Option<SavedReferencePulse>| {
        p.as_ref().and_then(|p| {
            p.channel_use_flags.as_ref().map(|f| {
                p.channels
                    .iter()
                    .cloned()
                    .zip(f.iter().copied())
                    .collect::<BTreeMap<_, _>>()
            })
        })
    };
    let mut h = map(&r.height);
    let a = map(&r.area);
    if h.as_ref().is_none_or(|m| m.is_empty()) {
        return Ok(if a.as_ref().is_none_or(|m| m.is_empty()) {
            None
        } else {
            h
        });
    }
    if let (Some(h), Some(a)) = (&mut h, a) {
        for (k, v) in a {
            h.entry(k).or_insert(v);
        }
    }
    Ok(h)
}
/// Apply owner channel flags using the donor's own peak-normalization policy,
/// before either laser invalidation or gain conversion.
pub fn apply_use_flags(
    source: &SavedReferenceSpectra,
    flags: Option<&BTreeMap<String, bool>>,
) -> Result<SavedReferenceSpectra, String> {
    validate_refs(source)?;
    let mut out = source.clone();
    let Some(flags) = flags else { return Ok(out) };
    if flags.len() > 10000 {
        return Err("Too many owner use flags".into());
    }
    for p in [&mut out.height, &mut out.area].into_iter().flatten() {
        let f: Vec<_> = p
            .channels
            .iter()
            .map(|c| flags.get(c).copied().unwrap_or(true))
            .collect();
        let next = if f.iter().all(|v| *v) { None } else { Some(f) };
        if p.channel_use_flags == next {
            continue;
        }
        p.channel_use_flags = next;
        for s in &mut p.spectra {
            if s.dye.as_ref().is_none_or(|s| s.is_empty())
                || s.parameter.as_ref().is_none_or(|s| s.is_empty())
                || s.values.as_ref().is_none_or(|v| v.is_empty())
            {
                continue;
            }
            let peak = *required(
                &source.calibration.spectra_normal_to_data_peak,
                "donor normalization policy",
            )?;
            let af = if peak {
                false
            } else {
                s.auto_fluorescence
                    .ok_or("Unknown donor autofluorescence flag")?
            };
            let idx = if peak || af {
                None
            } else {
                s.normalize_channel
                    .as_ref()
                    .and_then(|n| p.channels.iter().position(|c| c == n))
            };
            let values = s.values.as_mut().unwrap();
            let divisor = if let Some(i) = idx {
                Some((i, values[i]))
            } else {
                let mut max: Option<(usize, f64)> = None;
                for (i, v) in values.iter().enumerate() {
                    if p.channel_use_flags.as_ref().is_none_or(|f| f[i])
                        && max.is_none_or(|(_, a)| a < *v)
                    {
                        max = Some((i, *v));
                    }
                }
                max.filter(|(_, v)| *v > 1e-7)
            };
            if let Some((i, d)) = divisor {
                for value in values.iter_mut() {
                    *value /= d;
                    if !value.is_finite() {
                        return Err("Nonfinite native use-flag normalization result".into());
                    }
                }
                s.normalize_channel = Some(p.channels[i].clone());
            }
        }
    }
    Ok(out)
}
fn same_content(a: &[String], b: &[String]) -> bool {
    a.iter().collect::<BTreeSet<_>>() == b.iter().collect::<BTreeSet<_>>()
}
fn subset_origin(cal: &mut SavedSpectrumCalibration, channels: &[String]) -> Result<(), String> {
    if let Some(gains) = known(&cal.origin_channel_gains, "spectrum origin gains")? {
        let gains = channels
            .iter()
            .map(|c| {
                gains
                    .get(c)
                    .copied()
                    .map(|g| (c.clone(), g))
                    .ok_or_else(|| format!("Missing spectrum origin gain {c}"))
            })
            .collect::<Result<Map, _>>()?;
        cal.origin_channel_gains = decoded(gains);
    }
    Ok(())
}
/// Channel-domain migration preserves native same-content no-op (even reordered
/// inputs); it never silently realigns donors during AddRefSpectra.
pub fn validate_owner_layout(
    p: &SavedReferencePulse,
    layout: &OwnerChannelLayout,
) -> Result<SavedReferencePulse, String> {
    validate_pulse(p)?;
    names(&layout.channels)?;
    names(&layout.channel_parameters)?;
    if layout.channels.len() != layout.channel_parameters.len() {
        return Err("Unequal owner target channel/parameter lengths".into());
    }
    if same_content(&p.channels, &layout.channels)
        && same_content(&p.channel_parameters, &layout.channel_parameters)
    {
        return Ok(p.clone());
    }
    let indexes: Option<Vec<_>> = layout
        .channels
        .iter()
        .map(|c| p.channels.iter().position(|old| old == c))
        .collect();
    let mut out = p.clone();
    out.spectra.clear();
    out.backgrounds.clear();
    out.channel_use_flags = None;
    if let Some(indexes) = indexes.filter(|i| !i.is_empty()) {
        let selection = known(&layout.source_selection, "owner channel-selection metadata")?;
        if let Some(s) = selection {
            if s.dye_parameters.as_ref().is_some_and(|d| d.len() > 512)
                || s.unstained_names.as_ref().is_some_and(|d| d.len() > 512)
            {
                return Err("Too many owner dye selection entries".into());
            }
        }
        let rules = selection.and_then(|s| s.dye_parameters.as_ref());
        let candidates: Vec<_> = if let Some(rules) = rules {
            rules
                .iter()
                .filter_map(|rule| {
                    p.spectra
                        .iter()
                        .find(|s| s.parameter.as_ref() == Some(&rule.parameter))
                        .map(|s| (s, rule.auto_fluorescence))
                })
                .collect()
        } else {
            p.spectra.iter().map(|s| (s, None)).collect()
        };
        for (s, expected_af) in candidates {
            let af = s
                .auto_fluorescence
                .ok_or("Unknown spectrum AF flag during channel migration")?;
            if expected_af.is_some_and(|v| v != af)
                || (!af && s.emission_channel.as_ref().is_none_or(|v| v.is_empty()))
                || s.emission_channel
                    .as_ref()
                    .is_some_and(|v| !v.is_empty() && !layout.channels.contains(v))
            {
                continue;
            }
            let Some(values) = s.values.as_ref().filter(|v| !v.is_empty()) else {
                continue;
            };
            let mut s = s.clone();
            let v: Vec<_> = indexes.iter().map(|i| values[*i]).collect();
            subset_origin(&mut s.calibration, &layout.channels)?;
            if v.iter().all(|v| *v < 1e-7) {
                continue;
            }
            s.values = Some(v);
            out.spectra.push(s);
        }
        for b in &p.backgrounds {
            let Some(values) = b.values.as_ref().filter(|v| !v.is_empty()) else {
                continue;
            };
            if !selection
                .and_then(|s| s.unstained_names.as_ref())
                .is_some_and(|n| b.unstained_owner.as_ref().is_some_and(|o| n.contains(o)))
            {
                continue;
            }
            let mut b = b.clone();
            let v: Vec<_> = indexes.iter().map(|i| values[*i]).collect();
            subset_origin(&mut b.calibration, &layout.channels)?;
            if v.iter().all(|v| *v < 1e-7) {
                continue;
            }
            b.values = Some(v);
            out.backgrounds.push(b);
        }
    }
    out.channel_parameter_qc_gain_coefficients =
        match known(&p.channel_parameter_qc_gain_coefficients, "owner pulse QC")? {
            Some(qc) if layout.channel_parameters.iter().all(|p| qc.contains_key(p)) => decoded(
                layout
                    .channel_parameters
                    .iter()
                    .map(|p| (p.clone(), qc[p]))
                    .collect(),
            ),
            _ => SavedField::Null,
        };
    out.channels = layout.channels.clone();
    out.channel_parameters = layout.channel_parameters.clone();
    Ok(out)
}
fn clear_cal() -> SavedSpectrumCalibration {
    SavedSpectrumCalibration {
        origin_channel_gains: SavedField::Null,
        origin_gain_custom: decoded(false),
        use_qc_gain_coefficients: decoded(false),
    }
}
fn add_dye(
    p: &mut SavedReferencePulse,
    source: Option<&SavedReferencePulse>,
    dye: &OwnedDye,
    suffix: &str,
) {
    let parameter = format!("{}{suffix}", dye.name);
    let row = source
        .filter(|s| s.channels == p.channels)
        .and_then(|s| {
            s.spectra
                .iter()
                .find(|s| s.parameter.as_ref() == Some(&parameter))
        })
        .cloned()
        .unwrap_or_else(|| SavedSpectrum {
            calibration: clear_cal(),
            dye: Some(dye.name.clone()),
            parameter: Some(parameter.clone()),
            values: None,
            normalize_channel: None,
            emission_channel: None,
            auto_fluorescence: Some(dye.auto_fluorescence),
            unstained_owner: dye.unstained_owner.clone(),
            archived_metadata_fields: vec![],
        });
    if let Some(i) = p
        .spectra
        .iter()
        .position(|s| s.parameter.as_ref() == Some(&parameter))
    {
        p.spectra[i] = row
    } else if row.auto_fluorescence == Some(true) {
        let i = p
            .spectra
            .iter()
            .position(|s| s.auto_fluorescence == Some(true))
            .map_or(0, |i| i + 1);
        p.spectra.insert(i, row)
    } else {
        p.spectra.push(row)
    }
}
fn add_background(
    p: &mut SavedReferencePulse,
    source: Option<&SavedReferencePulse>,
    name: &str,
    suffix: &str,
) {
    let bg = format!("Bg-{name}");
    let parameter = format!("{bg}{suffix}");
    let row = source
        .filter(|s| s.channels == p.channels)
        .and_then(|s| {
            s.backgrounds
                .iter()
                .find(|s| s.parameter.as_ref() == Some(&parameter))
        })
        .cloned()
        .unwrap_or_else(|| SavedBackground {
            calibration: clear_cal(),
            name: Some(bg),
            parameter: Some(parameter.clone()),
            unstained_owner: Some(name.into()),
            values: None,
            archived_metadata_fields: vec![],
        });
    if let Some(i) = p
        .backgrounds
        .iter()
        .position(|b| b.parameter.as_ref() == Some(&parameter))
    {
        p.backgrounds[i] = row
    } else {
        p.backgrounds.push(row)
    }
}
/// Exact AddRefSpectra/AddBackgroundSpectra identity and ordering. Source vectors
/// are cloned only when channel ORDER matches; otherwise native empty rows result.
pub fn merge_reference_rows(
    owner: &SavedReferenceSpectra,
    donor: &SavedReferenceSpectra,
    dyes: &[OwnedDye],
    unstained_sample_name: Option<&str>,
) -> Result<SavedReferenceSpectra, String> {
    validate_refs(owner)?;
    validate_refs(donor)?;
    if dyes.len() > 512 || dyes.iter().any(|d| d.name.is_empty()) {
        return Err("Invalid owned dye descriptors".into());
    }
    let mut out = owner.clone();
    for (p, src, suffix) in [
        (&mut out.height, &donor.height, "-H"),
        (&mut out.area, &donor.area, "-A"),
    ] {
        if dyes.is_empty() && donor.unstained_controls.is_empty() && unstained_sample_name.is_none()
        {
            continue;
        }
        let p = p
            .as_mut()
            .ok_or("Missing native owner pulse while adding references")?;
        if let Some(name) = unstained_sample_name.filter(|n| !n.is_empty()) {
            p.spectra
                .retain(|s| s.unstained_owner.as_deref() != Some(name));
            p.backgrounds
                .retain(|s| s.unstained_owner.as_deref() != Some(name));
        }
        for (name, kind) in &donor.unstained_controls {
            if !name.is_empty() && *kind != 0 {
                add_background(p, src.as_ref(), name, suffix);
            }
        }
        for dye in dyes {
            add_dye(p, src.as_ref(), dye, suffix);
        }
    }
    for (name, kind) in &donor.unstained_controls {
        if !name.is_empty() && *kind != 0 {
            out.unstained_controls.insert(name.clone(), *kind);
        }
    }
    validate_refs(&out)?;
    Ok(out)
}
fn matrix_from_spillover(template: &NcfMatrix, spill: &[Vec<f64>]) -> Result<NcfMatrix, String> {
    let n = spill.len();
    let Some(inv) = DMatrix::from_fn(n, n, |r, c| spill[r][c]).try_inverse() else {
        // CompMatrix.FromSpilloverMatrix leaves Value unchanged when inversion fails.
        return Ok(template.clone());
    };
    if inv.iter().any(|v| !v.is_finite()) {
        return Err("Nonfinite merged residual inverse".into());
    }
    let mut out = template.clone();
    out.negative_inverse = (0..n)
        .map(|r| (0..n).map(|c| -inv[(r, c)]).collect())
        .collect();
    Ok(out)
}
fn projected_matrix_empty(matrix: &NcfMatrix) -> bool {
    let n = matrix.parameters.len();
    matrix.negative_inverse.len() == n
        && !matrix
            .unsupported_fields
            .iter()
            .chain(&matrix.metadata_fields)
            .any(|f| f == "_backgrounds")
        && matrix.negative_inverse.iter().enumerate().all(|(r, row)| {
            row.len() == n
                && row.iter().enumerate().all(|(c, v)| {
                    v.is_finite() && (v - if r == c { -1. } else { 0. }).abs() <= 1e-10
                })
        })
}
/// Overlay owned SOURCE COLUMNS in spillover space, never inverse coefficients.
/// Native sparse lookup drops abs <= 1e-10, then fills omitted cells by identity.
pub fn overlay_residual(
    owner: &NcfMatrix,
    donor: &NcfMatrix,
    owned: &[String],
    repair: Option<&NcfMatrix>,
) -> Result<NcfMatrix, String> {
    names(owned)?;
    if owned.is_empty() || (projected_matrix_empty(owner) && projected_matrix_empty(donor)) {
        return Ok(owner.clone());
    }
    let base = if owner.parameters.is_empty() || !owned.iter().any(|p| owner.parameters.contains(p))
    {
        repair.ok_or("Native first-control residual layout repair is required")?
    } else {
        owner
    };
    let source = donor.spillover()?;
    let mut target = base.spillover()?;
    if !owned.iter().any(|p| base.parameters.contains(p)) {
        return Ok(base.clone());
    }
    for name in owned {
        let Some(col) = base.parameters.iter().position(|p| p == name) else {
            continue;
        };
        let source_col = donor.parameters.iter().position(|p| p == name);
        for (row, parameter) in base.parameters.iter().enumerate() {
            let value = donor
                .parameters
                .iter()
                .position(|p| p == parameter)
                .map(|r| {
                    source_col.map_or(if parameter == name { 1. } else { 0. }, |c| source[r][c])
                });
            target[row][col] =
                value
                    .filter(|v| v.abs() > 1e-10)
                    .unwrap_or(if row == col { 1. } else { 0. });
        }
    }
    matrix_from_spillover(base, &target)
}
fn nonempty(r: &SavedReferenceSpectra) -> bool {
    [&r.height, &r.area].into_iter().flatten().any(|p| {
        !p.channels.is_empty()
            && !p.channel_parameters.is_empty()
            && (p.spectra.iter().any(|s| {
                s.dye.as_ref().is_some_and(|s| !s.is_empty())
                    && s.parameter.as_ref().is_some_and(|s| !s.is_empty())
                    && s.values.as_ref().is_some_and(|v| !v.is_empty())
            }) || p.backgrounds.iter().any(|b| {
                b.name.as_ref().is_some_and(|s| !s.is_empty())
                    && b.parameter.as_ref().is_some_and(|s| !s.is_empty())
                    && b.unstained_owner.as_ref().is_some_and(|s| !s.is_empty())
                    && b.values.as_ref().is_some_and(|v| !v.is_empty())
            }))
    })
}
fn qc(p: &Option<SavedReferencePulse>) -> Result<Option<&Map>, String> {
    p.as_ref()
        .map(|p| known(&p.channel_parameter_qc_gain_coefficients, "donor pulse QC"))
        .unwrap_or(Ok(None))
}
fn donor_needs_gain(r: &SavedReferenceSpectra, target: &SavedGainTarget) -> Result<bool, String> {
    let gains = known(&r.calibration.channel_gains, "donor channel gains")?;
    if gains.is_some()
        && nonempty(r)
        && (*required(&r.calibration.linear_gain, "donor gain mode")? != target.linear_gain
            || gains != target.channel_gains.as_ref())
    {
        return Ok(true);
    }
    Ok(qc(&r.height)? != target.height_qc.as_ref() || qc(&r.area)? != target.area_qc.as_ref())
}
/// Process selected local donors in document traversal order. Source dictionaries
/// and metadata remain separate from calibrated copies returned to the registry.
pub fn merge_owner(
    owner: &SavedReferenceSpectra,
    residual: &NcfMatrix,
    context: &OwnerCalibrationContext,
    donors: &[SelectedLocalDonor],
) -> Result<OwnerMergeResult, String> {
    if donors.len() > 10000 {
        return Err("Too many selected local donors".into());
    }
    validate_refs(owner)?;
    let mut result = OwnerMergeResult {
        references: owner.clone(),
        residual: residual.clone(),
        projected_donors: vec![],
        diagnostics: vec![],
    };
    for donor in donors {
        let mut notes = vec![];
        let calibrated = if let Some(source) = &donor.references {
            let flags = owner_use_flags(&result.references)?;
            let source = apply_use_flags(source, flags.as_ref())?;
            let transition = ncf_spectral_transition::validate_lasers(
                &result.references,
                &context.laser_target,
            )?;
            result.references = transition.references;
            notes.extend(transition.diagnostics);
            let transition =
                ncf_spectral_transition::validate_lasers(&source, &context.laser_target)?;
            let mut source = transition.references;
            notes.extend(transition.diagnostics);
            for (p, layout) in [
                (&mut result.references.height, &context.height_layout),
                (&mut result.references.area, &context.area_layout),
            ] {
                if let Some(layout) = layout {
                    let old = p
                        .as_ref()
                        .ok_or("Missing owner pulse during channel-domain validation")?;
                    *p = Some(validate_owner_layout(old, layout)?);
                }
            }
            let transition =
                ncf_spectral_transition::validate_gains(&result.references, &context.gain_target)?;
            result.references = transition.references;
            notes.extend(transition.diagnostics);
            // Native owner wrapper assigns these even when the inner conversion no-ops.
            result.references.calibration.linear_gain = decoded(context.gain_target.linear_gain);
            result.references.calibration.channel_gains =
                nullable(context.gain_target.channel_gains.clone());
            result.references.calibration.origin_channel_gains =
                nullable(context.origin_channel_gains.clone());
            result.references.calibration.origin_gain_custom = decoded(context.origin_gain_custom);
            if let Some(p) = &mut result.references.height {
                p.channel_parameter_qc_gain_coefficients =
                    nullable(context.gain_target.height_qc.clone());
            }
            if let Some(p) = &mut result.references.area {
                p.channel_parameter_qc_gain_coefficients =
                    nullable(context.gain_target.area_qc.clone());
            }
            if donor_needs_gain(&source, &context.gain_target)? {
                let transition =
                    ncf_spectral_transition::validate_gains(&source, &context.gain_target)?;
                source = transition.references;
                notes.extend(transition.diagnostics);
            }
            result.references = merge_reference_rows(
                &result.references,
                &source,
                &donor.owned_dyes,
                donor.unstained_sample_name.as_deref(),
            )?;
            result.references.calibration.spectra_normal_to_data_peak =
                decoded(context.normalization_to_peak);
            Some(source)
        } else {
            None
        };
        if let Some(source) = &donor.residual {
            result.residual = overlay_residual(
                &result.residual,
                source,
                &donor.owned_residual_parameters,
                context.residual_layout.as_ref(),
            )?;
        }
        result.projected_donors.push(ProjectedLocalDonor {
            source_key: donor.source_key.clone(),
            references: calibrated,
            residual: donor.residual.clone(),
            diagnostics: notes,
        });
    }
    result.diagnostics.push("Pure ordered owner merge only: source selection, native layout-context construction, recipient self-selection, ordinary matrices and model activation remain caller responsibilities".into());
    Ok(result)
}

/// Sufficient, source-verified proof for the native ordinary/automatic early
/// return. It deliberately does not classify non-null background containers.
/// Check both owner and effective local matrix (following saved-load fallbacks).
/// The sample must separately have valid native Validate prerequisites (its dye,
/// channel, parameter and fluorochrome carriers). This is a matrix-state proof,
/// not proof that a malformed SampleConfig can complete the native load.
pub fn proves_empty_ordinary_null_lasers(
    doc: &crate::nrbf::Document,
    value: &crate::nrbf::Value,
) -> Result<bool, String> {
    use crate::nrbf::Value;
    let value = doc.resolve(value)?;
    if matches!(value, Value::Null) {
        return Ok(false);
    }
    let matrix = crate::ncf_compensation::matrix(doc, value)?;
    let raw = value.as_class().ok_or("Expected fresh CompMatrix")?;
    for field in ["_backgrounds", "_laserPowers", "_laserPowerPercentages"] {
        if let Some(value) = raw.member(field) {
            if !matches!(doc.resolve(value)?, Value::Null) {
                return Ok(false);
            }
        }
    }
    // CompMatrix has no OnDeserializing callback: omitted object fields are null.
    Ok(matrix.negative_inverse.iter().enumerate().all(|(r, row)| {
        row.iter()
            .enumerate()
            .all(|(c, v)| (v - if r == c { -1. } else { 0. }).abs() <= 1e-10)
    }))
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DyeChannelBinding {
    pub id: i32,
    pub dye: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DyeParameterBinding {
    /// Effective Parameter.Name, after its native Comp- prefix handling.
    pub name: String,
    pub fl_channel_id: i32,
}
fn area_parameter(name: &str) -> bool {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width")
        || ["Ref-L", "Weight", "Pressure"]
            .iter()
            .any(|p| name.starts_with(p))
    {
        return false;
    }
    if name.ends_with("-Area") || name.ends_with("_Area") {
        return true;
    }
    if name.ends_with("-Height") || name.ends_with("_Height") || name.contains("EventWidth") {
        return false;
    }
    name.ends_with("-A")
}
/// Specimen.GetControlDyeParameterNames: dye NAME selects DyeFLChannelConfig
/// rows, then FLChannelID joins the actual DyeParameters. Preserve parameter
/// order, all height rows before all area rows. No invented dye-name suffix,
/// visibility/skip/source-type filtering, or matching by display label.
pub fn owned_residual_parameters(
    channels: &[DyeChannelBinding],
    parameters: &[DyeParameterBinding],
    dyes: &[String],
) -> Result<Vec<String>, String> {
    if channels.len() > 512 || parameters.len() > 512 || dyes.len() > 512 {
        return Err("Too many dye ownership bindings".into());
    }
    names(
        &parameters
            .iter()
            .map(|p| p.name.clone())
            .collect::<Vec<_>>(),
    )?;
    let ids: BTreeSet<_> = channels
        .iter()
        .filter(|c| c.dye.as_ref().is_some_and(|d| dyes.contains(d)))
        .map(|c| c.id)
        .collect();
    let mut result = Vec::new();
    for area in [false, true] {
        result.extend(
            parameters
                .iter()
                .filter(|p| {
                    ids.contains(&p.fl_channel_id)
                        && if area {
                            area_parameter(&p.name)
                        } else {
                            crate::ncf_layout::is_height_name(&p.name)
                        }
                })
                .map(|p| p.name.clone()),
        );
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ncf_spectral_calibration::SavedSpectralCalibration, ncf_spectral_load::empty_saved_matrix,
    };
    fn pulse(suffix: &str) -> SavedReferencePulse {
        SavedReferencePulse {
            channel_parameter_qc_gain_coefficients: SavedField::Null,
            channels: vec!["BL1".into(), "BL2".into()],
            channel_parameters: vec![format!("BL1{suffix}"), format!("BL2{suffix}")],
            channel_use_flags: None,
            spectra: vec![SavedSpectrum {
                calibration: clear_cal(),
                dye: Some("D".into()),
                parameter: Some(format!("D{suffix}")),
                values: Some(vec![1., 0.5]),
                normalize_channel: Some("BL1".into()),
                emission_channel: Some("BL1".into()),
                auto_fluorescence: Some(false),
                unstained_owner: None,
                archived_metadata_fields: vec!["source_metadata".into()],
            }],
            backgrounds: vec![],
            archived_metadata_fields: vec![],
        }
    }
    fn refs() -> SavedReferenceSpectra {
        SavedReferenceSpectra {
            calibration: SavedSpectralCalibration {
                spectra_normal_to_data_peak: decoded(true),
                laser_powers: SavedField::Null,
                laser_power_percentages: SavedField::Null,
                linear_gain: decoded(true),
                origin_channel_gains: SavedField::Null,
                origin_gain_custom: decoded(false),
                channel_gains: decoded(Map::from([("BL1".into(), 1.), ("BL2".into(), 1.)])),
            },
            height: Some(pulse("-H")),
            area: Some(pulse("-A")),
            disabled_dyes: vec![],
            unstained_controls: BTreeMap::new(),
            active_unstained_owner: None,
            archived_metadata_fields: vec!["global_metadata".into()],
        }
    }
    fn ctx() -> OwnerCalibrationContext {
        OwnerCalibrationContext {
            gain_target: SavedGainTarget {
                linear_gain: true,
                channel_gains: Some(Map::from([("BL1".into(), 2.), ("BL2".into(), 1.)])),
                height_qc: None,
                area_qc: None,
            },
            laser_target: SavedLaserTarget {
                laser_powers: None,
                laser_power_percentages: None,
            },
            origin_channel_gains: Some(Map::from([("BL1".into(), 2.), ("BL2".into(), 1.)])),
            origin_gain_custom: true,
            normalization_to_peak: true,
            height_layout: None,
            area_layout: None,
            residual_layout: None,
        }
    }
    fn donor() -> SelectedLocalDonor {
        SelectedLocalDonor {
            source_key: "sample:1".into(),
            references: Some(refs()),
            residual: None,
            owned_dyes: vec![OwnedDye {
                name: "D".into(),
                auto_fluorescence: false,
                unstained_owner: None,
            }],
            owned_residual_parameters: vec![],
            unstained_sample_name: None,
        }
    }
    fn spectrum(r: &SavedReferenceSpectra) -> &SavedSpectrum {
        &r.height.as_ref().unwrap().spectra[0]
    }
    fn matrix(names: &[&str], spill: &[&[f64]]) -> NcfMatrix {
        let template = NcfMatrix {
            parameters: names.iter().map(|s| (*s).into()).collect(),
            ..empty_saved_matrix()
        };
        matrix_from_spillover(
            &template,
            &spill.iter().map(|r| r.to_vec()).collect::<Vec<_>>(),
        )
        .unwrap()
    }
    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-12, "{a} != {b}")
    }
    #[test]
    fn ordered_gain_merge_converts_sources_preserves_original_and_owner_metadata() {
        let owner = refs();
        let first = donor();
        let mut second = donor();
        second.source_key = "sample:2".into();
        second
            .references
            .as_mut()
            .unwrap()
            .height
            .as_mut()
            .unwrap()
            .spectra[0]
            .values = Some(vec![1., 0.8]);
        let result = merge_owner(
            &owner,
            &empty_saved_matrix(),
            &ctx(),
            &[first.clone(), second],
        )
        .unwrap();
        assert_eq!(spectrum(&result.references).values, Some(vec![1., 0.4]));
        assert_eq!(
            spectrum(result.projected_donors[0].references.as_ref().unwrap()).values,
            Some(vec![1., 0.25])
        );
        assert_eq!(
            spectrum(first.references.as_ref().unwrap()).values,
            Some(vec![1., 0.5])
        );
        assert_eq!(
            result.references.calibration.origin_channel_gains,
            nullable(ctx().origin_channel_gains)
        );
        assert_eq!(
            spectrum(&result.references).archived_metadata_fields,
            ["source_metadata"]
        );
        assert_eq!(
            owner.calibration.channel_gains,
            decoded(Map::from([("BL1".into(), 1.), ("BL2".into(), 1.)]))
        );
    }
    #[test]
    fn use_flags_renormalize_enabled_signed_peak_before_gain_conversion() {
        let original = refs();
        let flags = BTreeMap::from([("BL1".into(), false)]);
        let masked = apply_use_flags(&original, Some(&flags)).unwrap();
        assert_eq!(spectrum(&masked).values, Some(vec![2., 1.]));
        assert_eq!(spectrum(&masked).normalize_channel.as_deref(), Some("BL2"));
        let calibrated = ncf_spectral_transition::validate_gains(&masked, &ctx().gain_target)
            .unwrap()
            .references;
        assert_eq!(spectrum(&calibrated).values, Some(vec![1., 0.25]));
        assert_eq!(
            spectrum(&calibrated).normalize_channel.as_deref(),
            Some("BL1")
        );
        let mut fixed = original.clone();
        fixed.calibration.spectra_normal_to_data_peak = decoded(false);
        assert_eq!(
            spectrum(&apply_use_flags(&fixed, Some(&flags)).unwrap()).values,
            Some(vec![1., 0.5])
        );
    }
    #[test]
    fn native_area_only_use_flags_and_height_precedence_are_preserved() {
        let mut r = refs();
        r.area.as_mut().unwrap().channel_use_flags = Some(vec![false, true]);
        assert_eq!(owner_use_flags(&r).unwrap(), None);
        r.height.as_mut().unwrap().channel_use_flags = Some(vec![true, false]);
        let flags = owner_use_flags(&r).unwrap().unwrap();
        assert!(flags["BL1"]);
        assert!(!flags["BL2"]);
    }
    #[test]
    fn channel_order_mismatch_and_absent_parameter_create_empty_rows() {
        let owner = refs();
        let mut source = refs();
        source.height.as_mut().unwrap().channels.reverse();
        let r = merge_reference_rows(&owner, &source, &donor().owned_dyes, None).unwrap();
        assert_eq!(spectrum(&r).values, None);
        assert_eq!(r.area.unwrap().spectra[0].values, Some(vec![1., 0.5]));
        let mut source = refs();
        source.height.as_mut().unwrap().spectra[0].parameter = Some("renamed-H".into());
        assert_eq!(
            spectrum(&merge_reference_rows(&owner, &source, &donor().owned_dyes, None).unwrap())
                .values,
            None
        );
    }
    #[test]
    fn physical_laser_change_clears_rows_before_native_placeholders_are_added() {
        let mut d = donor();
        d.references.as_mut().unwrap().calibration.laser_powers =
            decoded(Map::from([("nm488".into(), 10.)]));
        let mut c = ctx();
        c.laser_target.laser_powers = Some(Map::from([("nm488".into(), 20.)]));
        let r = merge_owner(&refs(), &empty_saved_matrix(), &c, &[d]).unwrap();
        assert_eq!(spectrum(&r.references).values, None);
        assert!(r.projected_donors[0]
            .references
            .as_ref()
            .unwrap()
            .height
            .as_ref()
            .unwrap()
            .spectra
            .is_empty());
    }
    #[test]
    fn channel_layout_same_content_does_not_reorder_and_subset_requires_metadata() {
        let p = pulse("-H");
        let mut layout = OwnerChannelLayout {
            channels: vec!["BL2".into(), "BL1".into()],
            channel_parameters: vec!["BL2-H".into(), "BL1-H".into()],
            source_selection: SavedField::Missing,
        };
        assert_eq!(validate_owner_layout(&p, &layout).unwrap(), p);
        layout.channels = vec!["BL1".into()];
        layout.channel_parameters = vec!["BL1-H".into()];
        assert!(validate_owner_layout(&p, &layout).is_err());
        layout.source_selection = SavedField::Null;
        let result = validate_owner_layout(&p, &layout).unwrap();
        assert_eq!(result.spectra[0].values, Some(vec![1.]));
        assert_eq!(result.channel_use_flags, None);
        layout.channels = vec!["BL3".into()];
        layout.channel_parameters = vec!["BL3-H".into()];
        assert!(validate_owner_layout(&p, &layout)
            .unwrap()
            .spectra
            .is_empty());
    }
    #[test]
    fn background_replacement_removes_same_unstained_dyes_and_keeps_dictionary() {
        let mut owner = refs();
        owner.height.as_mut().unwrap().spectra[0].unstained_owner = Some("U".into());
        owner.area.as_mut().unwrap().spectra[0].unstained_owner = Some("U".into());
        owner.unstained_controls.insert("old".into(), 1);
        let mut source = refs();
        source.unstained_controls.insert("U".into(), 2);
        source
            .height
            .as_mut()
            .unwrap()
            .backgrounds
            .push(SavedBackground {
                calibration: clear_cal(),
                name: Some("Bg-U".into()),
                parameter: Some("Bg-U-H".into()),
                unstained_owner: Some("U".into()),
                values: Some(vec![4., 5.]),
                archived_metadata_fields: vec!["bgsource".into()],
            });
        let r = merge_reference_rows(&owner, &source, &[], Some("U")).unwrap();
        assert!(r.height.as_ref().unwrap().spectra.is_empty());
        assert_eq!(
            r.height.as_ref().unwrap().backgrounds[0].values,
            Some(vec![4., 5.])
        );
        assert_eq!(r.area.as_ref().unwrap().backgrounds[0].values, None);
        assert_eq!(r.unstained_controls.len(), 2);
    }
    #[test]
    fn residual_overlay_uses_owned_spillover_columns_and_preserves_unowned() {
        let owner = matrix(&["D-H", "E-H"], &[&[1., 0.2], &[0.1, 1.]]);
        let one = matrix(&["X-H"], &[&[1.]]);
        let other = matrix(&["Y-H"], &[&[1.]]);
        assert_eq!(
            overlay_residual(&one, &other, &["Y-H".into()], None).unwrap(),
            one
        );
        let source = matrix(&["E-H", "D-H"], &[&[1., 0.4], &[0.3, 1.]]);
        let result = overlay_residual(&owner, &source, &["D-H".into()], None).unwrap();
        let s = result.spillover().unwrap();
        close(s[0][0], 1.);
        close(s[1][0], 0.4);
        close(s[0][1], 0.2);
        close(s[1][1], 1.);
        let sparse = matrix(&["D-H"], &[&[1.]]);
        let reset = overlay_residual(&owner, &sparse, &["D-H".into()], None)
            .unwrap()
            .spillover()
            .unwrap();
        close(reset[1][0], 0.);
        close(reset[0][1], 0.2);
    }
    #[test]
    fn residual_sparse_threshold_identity_and_singular_native_retention() {
        let owner = matrix(&["D-H", "E-H"], &[&[1., 1.], &[0., 1.]]);
        let source = matrix(&["D-H", "E-H"], &[&[1., 0.], &[1., 1.]]);
        assert_eq!(
            overlay_residual(&owner, &source, &["D-H".into()], None).unwrap(),
            owner
        );
        let sparse = matrix(&["D-H", "E-H"], &[&[1e-11, 0.], &[5e-11, 1.]]);
        let r = overlay_residual(&owner, &sparse, &["D-H".into()], None)
            .unwrap()
            .spillover()
            .unwrap();
        close(r[0][0], 1.);
        close(r[1][0], 0.);
        // Author the saved inverse directly so the exact threshold is not nudged
        // above 1e-10 by a spillover -> inverse -> spillover fixture round trip.
        let boundary = NcfMatrix {
            parameters: vec!["D-H".into(), "E-H".into()],
            negative_inverse: vec![vec![-1., 0.], vec![1e-10, -1.]],
            ..empty_saved_matrix()
        };
        let b = overlay_residual(&owner, &boundary, &["D-H".into()], None)
            .unwrap()
            .spillover()
            .unwrap();
        close(b[1][0], 0.);
        assert!(overlay_residual(&empty_saved_matrix(), &source, &["D-H".into()], None).is_err());
    }
    #[test]
    fn ordinary_empty_proof_reads_raw_null_defaults_and_rejects_unknown_backgrounds() {
        use crate::nrbf::{
            Array, BinaryType, Class, ClassMetadata, Document, Primitive, PrimitiveType, Value,
        };
        use std::sync::Arc;
        fn obj(name: &str, fields: Vec<(&str, Value)>) -> Value {
            Value::Class(Class {
                metadata: Arc::new(ClassMetadata {
                    name: name.into(),
                    library_id: Some(1),
                    member_names: fields.iter().map(|(n, _)| (*n).into()).collect(),
                    member_types: fields.iter().map(|_| BinaryType::Object).collect(),
                }),
                values: fields.into_iter().map(|(_, v)| v).collect(),
            })
        }
        fn value(diag: f64, extra: Vec<(&str, Value)>) -> Value {
            let parameters = obj(
                "System.Collections.Generic.List`1[[System.String, mscorlib]]",
                vec![
                    ("_size", Value::Primitive(Primitive::Int32(1))),
                    (
                        "_items",
                        Value::Array(Array {
                            dimensions: vec![1],
                            lower_bounds: vec![0],
                            element_type: BinaryType::Object,
                            values: vec![Value::String("D-H".into())],
                        }),
                    ),
                ],
            );
            let mut fields = vec![
                ("_paras", parameters),
                (
                    "_value",
                    Value::Array(Array {
                        dimensions: vec![1, 1],
                        lower_bounds: vec![0, 0],
                        element_type: BinaryType::Primitive(PrimitiveType::Double),
                        values: vec![Value::Primitive(Primitive::Double(diag))],
                    }),
                ),
            ];
            fields.extend(extra);
            obj("NovoCyte.ExpClass.CompMatrix", fields)
        }
        let doc = |value| Document {
            root_id: 1,
            objects: BTreeMap::from([(1, value)]),
            libraries: BTreeMap::new(),
        };
        for fields in [
            vec![],
            vec![("_laserPowers", Value::Null), ("_backgrounds", Value::Null)],
            vec![("_isLinearGain", Value::Primitive(Primitive::Boolean(true)))],
        ] {
            let doc = doc(value(-1., fields));
            assert!(proves_empty_ordinary_null_lasers(&doc, doc.root().unwrap()).unwrap());
        }
        let nonidentity = doc(value(-0.5, vec![]));
        assert!(
            !proves_empty_ordinary_null_lasers(&nonidentity, nonidentity.root().unwrap()).unwrap()
        );
        let unknown = doc(value(
            -1.,
            vec![("_laserPowers", Value::String("unprojected".into()))],
        ));
        assert!(!proves_empty_ordinary_null_lasers(&unknown, unknown.root().unwrap()).unwrap());
        assert!(!proves_empty_ordinary_null_lasers(&unknown, &Value::Null).unwrap());
    }
    #[test]
    fn ownership_joins_ids_and_preserves_actual_parameter_names_and_height_first() {
        let channels = vec![
            DyeChannelBinding {
                id: 42,
                dye: Some("Dye-A".into()),
            },
            DyeChannelBinding {
                id: 99,
                dye: Some("Other".into()),
            },
        ];
        let parameters = vec![
            DyeParameterBinding {
                name: "Actual_Area".into(),
                fl_channel_id: 42,
            },
            DyeParameterBinding {
                name: "MFI-H".into(),
                fl_channel_id: 42,
            },
            DyeParameterBinding {
                name: "Actual-Height".into(),
                fl_channel_id: 42,
            },
            DyeParameterBinding {
                name: "Dye-A-H".into(),
                fl_channel_id: 99,
            },
            DyeParameterBinding {
                name: "Ref-L-H".into(),
                fl_channel_id: 42,
            },
        ];
        assert_eq!(
            owned_residual_parameters(&channels, &parameters, &["Dye-A".into()]).unwrap(),
            ["Actual-Height", "Actual_Area"]
        );
    }
    #[test]
    fn no_donors_no_context_mutation_and_nonfinite_normalization_fails_explicitly() {
        let r = refs();
        let result = merge_owner(&r, &empty_saved_matrix(), &ctx(), &[]).unwrap();
        assert_eq!(result.references, r);
        let mut r = refs();
        r.calibration.spectra_normal_to_data_peak = decoded(false);
        r.height.as_mut().unwrap().spectra[0].values = Some(vec![0., 1.]);
        assert!(apply_use_flags(&r, Some(&BTreeMap::from([("BL1".into(), false)]))).is_err());
    }
}
