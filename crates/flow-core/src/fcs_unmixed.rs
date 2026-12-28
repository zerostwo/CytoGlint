//! Source-bound interpretation of fresh, pre-residual dye FCS input.
use crate::{
    compensation::CompensationState,
    fcs_spectral_wire::{self, SpectralMethod},
    model::Dataset,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FcsUnmixedBasis {
    pub version: u32,
    pub channels: Vec<usize>,
    pub channel_names: Vec<String>,
    pub time_multipliers: Vec<f64>,
    pub unavailable_channels: BTreeMap<usize, String>,
}
fn value<'a>(data: &'a Dataset, name: &str) -> Option<&'a str> {
    ["$", "#", ""].iter().find_map(|prefix| {
        data.metadata
            .get(&format!("{prefix}{name}"))
            .map(String::as_str)
    })
}
/// Stage evidence survives rejected execution metadata and residual resets.
pub fn is_only_unmixed(data: &Dataset) -> bool {
    value(data, "NCUnmixed").is_some_and(|v| v.trim().eq_ignore_ascii_case("true"))
}
fn non_fluorescence(name: &str) -> bool {
    name.eq_ignore_ascii_case("Time")
        || matches!(name, "Width" | "Count" | "Channels")
        || ["FSC-", "SSC-", "VSSC-", "Ref-L", "Weight", "Pressure"]
            .iter()
            .any(|p| name.starts_with(p))
}
/// Interpretation is deliberately separate from ordinary detector gain restoration.
/// Errors leave source events intact. Reference spectra are provenance only.
pub fn inspect(data: &Dataset) -> Result<Option<(FcsUnmixedBasis, CompensationState)>, String> {
    if !is_only_unmixed(data) {
        return Ok(None);
    }
    data.validate()?;
    let mut parameter_names = HashSet::new();
    let mut time_seen = false;
    for channel in &data.channels {
        if !parameter_names.insert(channel.name.as_str()) {
            return Err(format!(
                "Duplicate only-unmixed DATA parameter identity: {}",
                channel.name
            ));
        }
        if channel.name.eq_ignore_ascii_case("Time") {
            if time_seen {
                return Err("Ambiguous only-unmixed Time parameter identity".into());
            }
            time_seen = true;
        }
    }
    if !data.unavailable_channels.is_empty() {
        return Err("Only-unmixed source events must retain every archived input column".into());
    }
    if data.metadata.keys().any(|k| {
        k.trim_start_matches(['$', '#'])
            .eq_ignore_ascii_case("FLOWFORGE_PROCESSING")
    }) {
        return Err("Unsupported only-unmixed source declares prior FlowForge processing".into());
    }
    let metadata =
        fcs_spectral_wire::decode(&data.metadata)?.ok_or("Missing only-unmixed metadata")?;
    if !matches!(
        metadata.method,
        SpectralMethod::Ls | SpectralMethod::EventWeightedLs
    ) {
        return Err(
            "Unsupported only-unmixed method; LS or event-weighted LS provenance is required"
                .into(),
        );
    }
    if value(data, "DATATYPE") != Some("F") {
        return Err("Unsupported only-unmixed storage: this import requires F32 DATA to preserve decoder rounding".into());
    }
    for (i, channel) in data.channels.iter().enumerate() {
        if channel.range > 2_147_483_647. {
            return Err("Unsupported only-unmixed large-range decoder convention".into());
        }
        if let Some(e) = value(data, &format!("P{}E", i + 1)) {
            let parts = e
                .split(',')
                .map(str::trim)
                .map(str::parse::<f64>)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "Invalid only-unmixed amplification metadata")?;
            if parts.len() != 2 || parts.iter().any(|v| !v.is_finite()) {
                return Err("Invalid only-unmixed amplification metadata".into());
            }
            if parts.iter().any(|v| v.abs() > 1e-7) {
                return Err("Unsupported nonlinear only-unmixed input".into());
            }
        }
        if value(data, &format!("P{}DATATYPE", i + 1)).is_some_and(|v| !matches!(v, "F" | "")) {
            return Err("Unsupported only-unmixed per-parameter storage".into());
        }
    }
    let spectra = metadata
        .spectra
        .as_ref()
        .ok_or("Only-unmixed input requires exact source spectra parameter identities")?;
    let disabled: HashSet<_> = metadata
        .spectra_info
        .as_ref()
        .map(|s| s.disabled_dyes.iter().map(String::as_str).collect())
        .unwrap_or_default();
    for (rows, suffix) in [
        (&spectra.height.spectra.rows, "-H"),
        (&spectra.area.spectra.rows, "-A"),
    ] {
        if rows.iter().any(|row| !row.parameter.ends_with(suffix)) {
            return Err("Unsupported only-unmixed pulse parameter identity; H/A suffix must match its source spectra section".into());
        }
    }
    let mut identities = BTreeMap::new();
    for row in spectra
        .height
        .spectra
        .rows
        .iter()
        .chain(&spectra.area.spectra.rows)
    {
        if identities.insert(row.parameter.as_str(), row).is_some() {
            return Err("Duplicate only-unmixed parameter identity across pulse families".into());
        }
    }
    let mut channels = vec![];
    let mut unavailable_channels = BTreeMap::new();
    for (i, channel) in data.channels.iter().enumerate() {
        if let Some(row) = identities.get(channel.name.as_str()) {
            let disabled = disabled.contains(row.name.as_str())
                || metadata.fluorochromes.as_ref().is_some_and(|f| {
                    f.rows
                        .iter()
                        .any(|d| d.name == row.name && d.is_disabled == Some(true))
                });
            let declared = metadata
                .fluorochromes
                .as_ref()
                .and_then(|f| f.rows.iter().find(|d| d.name == row.name));
            if let Some(dye) = declared {
                if dye
                    .is_auto_fluor
                    .zip(row.is_auto_fluor)
                    .is_some_and(|(a, b)| a != b)
                    || dye
                        .unstain_name
                        .as_ref()
                        .zip(row.unstain_name.as_ref())
                        .is_some_and(|(a, b)| a != b)
                {
                    return Err("Conflicting only-unmixed AF identity metadata".into());
                }
            }
            let is_af = declared
                .and_then(|d| d.is_auto_fluor)
                .or(row.is_auto_fluor)
                .unwrap_or(false);
            let owner = declared
                .and_then(|d| d.unstain_name.as_deref())
                .or(row.unstain_name.as_deref());
            let active_owner = metadata
                .fluorochromes_info
                .as_ref()
                .and_then(|f| f.active_unstain_name.as_deref())
                .or_else(|| {
                    metadata
                        .spectra_info
                        .as_ref()
                        .map(|f| f.active_unstain_name.as_str())
                });
            let has_owners = metadata
                .fluorochromes_info
                .as_ref()
                .map(|f| !f.unstain_names.is_empty())
                .unwrap_or_else(|| {
                    metadata
                        .spectra_info
                        .as_ref()
                        .is_some_and(|f| !f.unstain_control_types.is_empty())
                });
            let available = !is_af || !has_owners || owner.is_none() || owner == active_owner;
            if row.spectrum.is_some() && !disabled && available {
                channels.push(i);
            } else {
                let reason = if disabled {
                    "Dye disabled by imported spectral setup"
                } else if !available {
                    "Autofluorescence source does not belong to the active unstained owner"
                } else {
                    "Dye has no available imported reference spectrum"
                };
                unavailable_channels.insert(i, reason.into());
            }
        } else if !non_fluorescence(&channel.name) {
            return Err(format!(
                "Only-unmixed column {} has no exact dye or nonfluorescence identity",
                channel.name
            ));
        }
    }
    if channels.is_empty() {
        return Err("Only-unmixed input contains no enabled available dye columns".into());
    }
    let residual_matrix = if let Some(residual) = &metadata.residual {
        if residual.parameters.is_empty() {
            None
        } else {
            let n = channels.len();
            let mut matrix = vec![vec![0.; n]; n];
            for (i, row) in matrix.iter_mut().enumerate() {
                row[i] = 1.;
            }
            let domain = residual
                .parameters
                .iter()
                .map(|name| {
                    if let Some(position) = channels
                        .iter()
                        .position(|&i| data.channels[i].name == *name)
                    {
                        Ok(Some(position))
                    } else if data
                        .channels
                        .iter()
                        .position(|c| c.name == *name)
                        .is_some_and(|i| unavailable_channels.contains_key(&i))
                    {
                        // Vendor GetEnableParasCompMatrix selects the enabled S submatrix
                        // then inverts it; it does not retain a submatrix of C=-inv(S).
                        Ok(None)
                    } else {
                        Err(format!(
                            "Residual parameter {name} is absent from the imported dye domain"
                        ))
                    }
                })
                .collect::<Result<Vec<_>, _>>()?;
            for (r, ri) in domain.iter().enumerate() {
                let Some(ri) = *ri else {
                    continue;
                };
                for (c, ci) in domain.iter().enumerate() {
                    let Some(ci) = *ci else {
                        continue;
                    };
                    let height_r = spectra
                        .height
                        .spectra
                        .rows
                        .iter()
                        .any(|row| row.parameter == data.channels[channels[ri]].name);
                    let height_c = spectra
                        .height
                        .spectra
                        .rows
                        .iter()
                        .any(|row| row.parameter == data.channels[channels[ci]].name);
                    if height_r != height_c && residual.spillover[r][c].abs() > 1e-10 {
                        return Err(
                            "Unsupported cross-pulse only-unmixed residual coefficient".into()
                        );
                    }
                    matrix[ri][ci] = residual.spillover[r][c];
                }
            }
            Some(matrix)
        }
    } else {
        None
    };
    let mut time_multipliers = vec![1.; data.channels.len()];
    if let Some(i) = data
        .channels
        .iter()
        .rposition(|c| c.name.eq_ignore_ascii_case("Time"))
    {
        let timestep = match value(data, "TIMESTEP") {
            None | Some("") => 1.,
            Some(v) => v
                .parse::<f64>()
                .map_err(|_| "Invalid only-unmixed TIMESTEP")?,
        };
        let factor = timestep * 1000.;
        if !factor.is_finite() || factor <= 0. || !(data.channels[i].range * factor).is_finite() {
            return Err("Invalid only-unmixed Time conversion".into());
        }
        time_multipliers[i] = factor;
    }
    let basis = FcsUnmixedBasis {
        version: 1,
        channels: channels.clone(),
        channel_names: data.channels.iter().map(|c| c.name.clone()).collect(),
        time_multipliers,
        unavailable_channels,
    };
    let model = CompensationState {
        channels,
        matrix: vec![],
        method: "unmixed".into(),
        weights: None,
        event_weight_models: None,
        source_channels: None,
        residual_matrix,
        spectral_background: None,
        residual_full_matrix: false,
        spectral_bases: None,
    };
    model.validate(data.channels.len())?;
    Ok(Some((basis, model)))
}
impl FcsUnmixedBasis {
    pub fn rebuild(&self, original: &Dataset) -> Result<Dataset, String> {
        let (expected, _) =
            inspect(original)?.ok_or("Only-unmixed recipe has no source stage evidence")?;
        if *self != expected {
            return Err("Only-unmixed recipe does not match original metadata".into());
        }
        let mut data = original.clone();
        let timestep = match value(original, "TIMESTEP") {
            None | Some("") => 1.,
            Some(text) => text
                .parse::<f64>()
                .map_err(|_| "Invalid only-unmixed TIMESTEP")?,
        };
        for (i, &factor) in self.time_multipliers.iter().enumerate() {
            if factor == 1. {
                continue;
            }
            for value in &mut data.columns[i] {
                // Preserve decoder operation order before the sole f32 rounding.
                let converted = ((*value as f64 * timestep) * 1000.) as f32;
                if value.is_finite() && !converted.is_finite() {
                    return Err("Only-unmixed Time conversion overflowed".into());
                }
                *value = converted;
            }
            data.channels[i].range *= factor;
        }
        // Postgain and scale records belong to archived source setup; fresh dye
        // import ignores those vectors. Never inverse-remix the residual here.
        data.metadata.retain(|key, _| {
            let k = key.trim_start_matches(['$', '#']).to_ascii_uppercase();
            !k.starts_with("NCPOSTGAIN")
                && !(k.starts_with("NCP") && k.ends_with("SCALE"))
                && !matches!(k.as_str(), "SPILLOVER" | "SPILL" | "TIMESTEP")
        });
        if original
            .channels
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case("Time"))
        {
            data.metadata.insert("$TIMESTEP".into(), "0.001".into());
        }
        data.metadata.insert(
            "FLOWFORGE_PROCESSING".into(),
            "Only-unmixed pre-residual input basis v1; source values immutable".into(),
        );
        for (&index, reason) in &self.unavailable_channels {
            data.columns[index].clear();
            data.unavailable_channels.insert(index, reason.clone());
        }
        data.validate()?;
        Ok(data)
    }
}
