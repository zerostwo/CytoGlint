//! Immutable detector-space import recipe for raw spectral FCS.
//! Reference spectra and residual compensation are separate from this decoder.
use crate::{
    fcs_basis::{native_detector, native_range},
    model::Dataset,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FcsSpectralBasis {
    pub version: u32,
    pub channel_names: Vec<String>,
    pub post_gains: Vec<f64>,
    pub scales: Vec<f64>,
    /// Decoder Time parameter and original timestep, before any reassociation.
    pub timestep: Option<(usize, f64)>,
    pub ranges: Vec<f64>,
}

fn value<'a>(data: &'a Dataset, name: &str) -> Option<&'a str> {
    ["$", "#", ""].into_iter().find_map(|prefix| {
        data.metadata
            .get(&format!("{prefix}{name}"))
            .map(String::as_str)
    })
}

fn vector(data: &Dataset, prefix: &str, suffix: &str) -> Result<Option<Vec<f64>>, String> {
    let values: Vec<_> = (1..=data.channels.len())
        .map(|i| value(data, &format!("{prefix}{i}{suffix}")))
        .collect();
    if !values.iter().any(|v| v.is_some_and(|v| !v.is_empty())) {
        return Ok(None);
    }
    values.into_iter().enumerate().map(|(i, v)| {
        v.and_then(|v| v.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.)
            .ok_or_else(|| format!("Raw spectral import requires a complete positive finite {prefix}{}{suffix} vector", i + 1))
    }).collect::<Result<Vec<_>, _>>().map(Some)
}

impl FcsSpectralBasis {
    /// Derive only detector units/identities; never apply an ordinary matrix.
    pub fn derive(data: &Dataset) -> Result<Self, String> {
        data.validate()?;
        if !data.unavailable_channels.is_empty() {
            return Err("Raw spectral source must retain every archived detector column".into());
        }
        if crate::fcs_unmixed::is_only_unmixed(data) {
            return Err("Only-unmixed dye values are not raw detector input".into());
        }
        let spectral = crate::fcs_spectral_wire::decode(&data.metadata)?
            .ok_or("Raw spectral basis requires source spectral metadata")?;
        if !matches!(
            spectral.method,
            crate::fcs_spectral_wire::SpectralMethod::Ls
                | crate::fcs_spectral_wire::SpectralMethod::EventWeightedLs
        ) {
            return Err("Raw spectral basis requires source LS or event-weighted LS method".into());
        }
        if data.metadata.keys().any(|key| {
            key.trim_start_matches(['$', '#'])
                .eq_ignore_ascii_case("FLOWFORGE_PROCESSING")
        }) {
            return Err("Raw spectral source declares prior FlowForge processing".into());
        }
        if value(data, "DATATYPE") != Some("F") {
            return Err("Unsupported raw spectral storage: F32 DATA is required to preserve decoder rounding".into());
        }
        let mut names_seen = HashSet::new();
        for channel in &data.channels {
            let name = if channel.name.eq_ignore_ascii_case("Time") {
                "Time"
            } else {
                &channel.name
            };
            if !names_seen.insert(name) {
                return Err("Ambiguous raw spectral DATA parameter identity".into());
            }
        }
        for i in 1..=data.channels.len() {
            if !data.metadata.contains_key(&format!("$P{i}R")) {
                return Err(format!(
                    "Raw spectral import requires exact source parameter range $P{i}R"
                ));
            }
            if data.metadata.get(&format!("$P{i}N")) != Some(&data.channels[i - 1].name) {
                return Err(format!(
                    "Raw spectral parameter identity differs from source $P{i}N"
                ));
            }
            if data.metadata[&format!("$P{i}R")].parse::<f64>().ok()
                != Some(data.channels[i - 1].range)
            {
                return Err(format!(
                    "Raw spectral parameter range differs from source $P{i}R"
                ));
            }
            if value(data, &format!("P{i}DATATYPE")).is_some_and(|v| !matches!(v, "F" | "")) {
                return Err("Unsupported raw spectral per-parameter storage".into());
            }
            if let Some(e) = value(data, &format!("P{i}E")).filter(|e| !e.trim().is_empty()) {
                let parts = e
                    .split(',')
                    .map(str::trim)
                    .map(str::parse::<f64>)
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|_| "Invalid raw spectral amplification metadata")?;
                if parts.len() != 2 || parts.iter().any(|v| !v.is_finite()) {
                    return Err("Invalid raw spectral amplification metadata".into());
                }
                // The parameter builder also uses exact nonzero E1 for range.
                if parts[0] != 0. || parts[1].abs() > 1e-7 {
                    return Err("Unsupported nonlinear raw spectral input".into());
                }
            }
        }
        let channels = data.channels.len();
        let gains = vector(data, "NCPostGainP", "G")?;
        let scales = vector(data, "NCP", "Scale")?;
        let scaled = scales.is_some();
        let post_gains = gains.unwrap_or_else(|| vec![1.; channels]);
        let scales = scales.unwrap_or_else(|| vec![1.; channels]);
        if post_gains
            .iter()
            .zip(&scales)
            .any(|(gain, scale)| !(gain * scale).is_finite() || gain * scale <= 0.)
        {
            return Err("Raw spectral gain/scale divisor overflows or underflows".into());
        }
        let timestep = data
            .channels
            .iter()
            .position(|c| c.name.eq_ignore_ascii_case("Time"))
            .map(|index| {
                let step = match value(data, "TIMESTEP") {
                    None | Some("") => 1.,
                    Some(raw) => match raw.trim().parse::<f64>() {
                        Ok(v) if v.is_finite() && v > 0. => v,
                        Ok(v) if !v.is_finite() => {
                            return Err("Raw spectral TIMESTEP must be finite".to_string())
                        }
                        _ => 0.005,
                    },
                };
                Ok((index, step))
            })
            .transpose()?;
        let channel_names = crate::fcs_native_identity::channel_names(data)?
            .unwrap_or_else(|| crate::fcs_native_identity::port_names(data));
        let cyt = value(data, "CYT").unwrap_or("");
        let native = cyt.contains("NovoCyte") || cyt == "Quanteon";
        let ranges = data
            .channels
            .iter()
            .enumerate()
            .map(|(i, channel)| {
                let decoded = if let Some((_, step)) = timestep.filter(|(time, _)| *time == i) {
                    (channel.range * 1000.) * step
                } else {
                    channel.range
                };
                if cyt.contains("MoFlo") && decoded > 2_147_483_647. {
                    return Err(
                        "Unsupported MoFlo large-range raw spectral decoder convention".to_string(),
                    );
                }
                let range = if native && (scaled || native_detector(&channel_names[i])) {
                    native_range(&channel_names[i])
                } else {
                    decoded / scales[i]
                };
                if !decoded.is_finite() || !range.is_finite() || range <= 0. {
                    return Err(
                        "Raw spectral parameter range conversion is not finite and positive"
                            .to_string(),
                    );
                }
                Ok(range)
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            version: 1,
            channel_names,
            post_gains,
            scales,
            timestep,
            ranges,
        })
    }

    pub fn rebuild(&self, original: &Dataset) -> Result<Dataset, String> {
        if Self::derive(original)? != *self {
            return Err("FCS spectral basis does not match its original source metadata".into());
        }
        let mut output = original.clone();
        for (i, column) in output.columns.iter_mut().enumerate() {
            let divisor = self.post_gains[i] * self.scales[i];
            for value in column {
                let decoded = if let Some((_, step)) = self.timestep.filter(|(time, _)| *time == i)
                {
                    ((*value as f64 * step) * 1000.) as f32
                } else {
                    *value
                };
                let adjusted = (decoded as f64 / divisor) as f32;
                if value.is_finite() && (!decoded.is_finite() || !adjusted.is_finite()) {
                    return Err(
                        "Raw spectral import conversion overflowed a finite event value".into(),
                    );
                }
                *value = adjusted;
            }
            output.channels[i].name = self.channel_names[i].clone();
            output.channels[i].range = self.ranges[i];
        }
        output.metadata.retain(|key, _| {
            let k = crate::fcs_compensation::normalized_key(key);
            !crate::fcs_compensation::indexed(&k, "NCPOSTGAINP", "G")
                && !crate::fcs_compensation::indexed(&k, "NCP", "SCALE")
                && !matches!(
                    k.as_str(),
                    "SPILLOVER" | "SPILL" | "NCPOSTGAINSPILLOVER" | "TIMESTEP"
                )
        });
        if self.timestep.is_some() {
            output.metadata.insert("$TIMESTEP".into(), "0.001".into());
        }
        output.metadata.insert(
            "FLOWFORGE_PROCESSING".into(),
            "FCS raw spectral detector basis v1; source values immutable".into(),
        );
        output.validate()?;
        Ok(output)
    }
}
