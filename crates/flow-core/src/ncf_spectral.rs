//! Inert projection and explicit execution of saved detector spectral models.
//!
//! This is an archived-reference calculation, not the application's specimen,
//! gain, laser, or control synchronization lifecycle. Original NRBF bytes remain
//! the provenance source; no serializer callbacks or executable code are run.

use crate::{
    event_unmix::{self, EventWeightModel},
    ncf_saved_state::SavedField,
    ncf_spectral_calibration::{self, SavedSpectralCalibration, SavedSpectrumCalibration},
    nrbf::{self, Class, Document, Primitive, Value},
    numerics::UnmixResult,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpectralPulse {
    Height,
    Area,
}

impl SpectralPulse {
    fn matches(self, name: &str) -> bool {
        if matches!(name, "MFI-H" | "MFI-A")
            || name.starts_with("Ref-L")
            || name.starts_with("Weight")
            || name.starts_with("Pressure")
        {
            return false;
        }
        // Long pulse suffixes precede EventWidth in Parameter.Name2Type.
        if name.ends_with("-Area") || name.ends_with("_Area") {
            return self == Self::Area;
        }
        if name.ends_with("-Height") || name.ends_with("_Height") {
            return self == Self::Height;
        }
        if name.contains("EventWidth") {
            return false;
        }
        match self {
            Self::Height => name.ends_with("-H"),
            Self::Area => name.ends_with("-A"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedSpectrum {
    #[serde(default)]
    pub calibration: SavedSpectrumCalibration,
    pub dye: Option<String>,
    pub parameter: Option<String>,
    pub values: Option<Vec<f64>>,
    pub normalize_channel: Option<String>,
    pub emission_channel: Option<String>,
    pub auto_fluorescence: Option<bool>,
    pub unstained_owner: Option<String>,
    /// Unprojected provenance stays byte-exact in the archived source Graph.
    pub archived_metadata_fields: Vec<String>,
}
impl SavedSpectrum {
    fn nonempty(&self) -> bool {
        self.dye.as_ref().is_some_and(|s| !s.is_empty())
            && self.parameter.as_ref().is_some_and(|s| !s.is_empty())
            && self.values.as_ref().is_some_and(|v| !v.is_empty())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedBackground {
    #[serde(default)]
    pub calibration: SavedSpectrumCalibration,
    pub name: Option<String>,
    pub parameter: Option<String>,
    pub unstained_owner: Option<String>,
    pub values: Option<Vec<f64>>,
    pub archived_metadata_fields: Vec<String>,
}
impl SavedBackground {
    fn nonempty(&self) -> bool {
        [&self.name, &self.parameter, &self.unstained_owner]
            .iter()
            .all(|s| s.as_ref().is_some_and(|s| !s.is_empty()))
            && self.values.as_ref().is_some_and(|v| !v.is_empty())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedReferencePulse {
    #[serde(default)]
    pub channel_parameter_qc_gain_coefficients: SavedField<BTreeMap<String, f64>>,
    pub channels: Vec<String>,
    pub channel_parameters: Vec<String>,
    pub channel_use_flags: Option<Vec<bool>>,
    pub spectra: Vec<SavedSpectrum>,
    pub backgrounds: Vec<SavedBackground>,
    pub archived_metadata_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedChannelWeight {
    pub channel: Option<String>,
    pub parameter: String,
    pub model: Option<EventWeightModel>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedWeights {
    /// 0 default; 1 All entry; 2 per detector with All fallback. Unknown retained.
    pub use_option: i32,
    pub height: Option<Vec<SavedChannelWeight>>,
    pub area: Option<Vec<SavedChannelWeight>>,
}

/// Saved reference payload independent of an execution method or weight model.
/// Library entries contain this evidence without an enclosing Compensation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedReferenceSpectra {
    #[serde(default)]
    pub calibration: SavedSpectralCalibration,
    pub height: Option<SavedReferencePulse>,
    pub area: Option<SavedReferencePulse>,
    pub disabled_dyes: Vec<String>,
    pub unstained_controls: BTreeMap<String, i32>,
    pub active_unstained_owner: Option<String>,
    pub archived_metadata_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfSpectral {
    #[serde(default)]
    pub calibration: SavedSpectralCalibration,
    pub source_unmix_type: i32,
    pub height: Option<SavedReferencePulse>,
    pub area: Option<SavedReferencePulse>,
    pub disabled_dyes: Vec<String>,
    pub unstained_controls: BTreeMap<String, i32>,
    pub active_unstained_owner: Option<String>,
    pub weights: Option<SavedWeights>,
    pub archived_metadata_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PreparedNcfSpectral {
    pub pulse: SpectralPulse,
    pub source_unmix_type: i32,
    /// Historical mode 1 maps to WLS mode 3, exactly as the saved-model loader.
    pub effective_unmix_type: i32,
    pub method: String,
    pub input_indices: Vec<usize>,
    pub input_names: Vec<String>,
    pub output_names: Vec<String>,
    /// Detector rows, dye columns. The native spectral builder's default
    /// forcePositive policy clips nonpositive entries in every solver mode.
    pub mixing: Vec<Vec<f64>>,
    pub normalization_indices: Vec<usize>,
    pub detector_background: Vec<f64>,
    pub output_addback: Vec<f64>,
    pub weights: Vec<Option<EventWeightModel>>,
    pub diagnostics: Vec<String>,
}

impl PreparedNcfSpectral {
    /// Each input column must correspond to `input_indices` in that order.
    /// Suitable for a bounded event range; never mutates source columns.
    pub fn apply(&self, columns: &[Vec<f32>]) -> Result<UnmixResult, String> {
        if self.method == "wls_event" {
            event_unmix::unmix_event_weighted_with_background(
                columns,
                &self.mixing,
                Some(&self.weights),
                &self.detector_background,
                &self.output_addback,
            )
        } else if self.method == "ls" {
            event_unmix::unmix_with_background(
                columns,
                &self.mixing,
                None,
                &self.detector_background,
                &self.output_addback,
            )
        } else {
            Err(error("unknown prepared method"))
        }
    }
}

impl NcfSpectral {
    pub fn has_pulse(&self, pulse: SpectralPulse) -> bool {
        match pulse {
            SpectralPulse::Height => self.height.is_some(),
            SpectralPulse::Area => self.area.is_some(),
        }
    }
    pub fn prepare(
        &self,
        pulse: SpectralPulse,
        source_names: &[String],
    ) -> Result<PreparedNcfSpectral, String> {
        let effective = match self.source_unmix_type {
            1 | 3 => 3,
            2 => 2,
            _ => return Err(error("ordinary or unknown mode is not a spectral model")),
        };
        let refs = match pulse {
            SpectralPulse::Height => &self.height,
            SpectralPulse::Area => &self.area,
        }
        .as_ref()
        .ok_or_else(|| error("no reference spectra for this pulse"))?;
        if refs.channels.len() != refs.channel_parameters.len()
            || refs.channels.is_empty()
            || refs.channels.len() > LIMIT
            || refs.spectra.len() > LIMIT
            || refs
                .channel_use_flags
                .as_ref()
                .is_some_and(|v| v.len() != refs.channels.len())
        {
            return Err(error(
                "reference channel/mask dimensions disagree or exceed limit",
            ));
        }
        unique(&refs.channels, "channel identities")?;
        unique(&refs.channel_parameters, "channel parameters")?;
        unique(source_names, "source channel parameters")?;
        let selected: Vec<usize> = (0..refs.channels.len())
            .filter(|i| refs.channel_use_flags.as_ref().is_none_or(|v| v[*i]))
            .collect();
        if selected.is_empty() {
            return Err(error("no enabled detector channels"));
        }
        let input_names: Vec<_> = selected
            .iter()
            .map(|i| refs.channel_parameters[*i].clone())
            .collect();
        let input_indices = input_names
            .iter()
            .map(|n| {
                source_names
                    .iter()
                    .position(|v| v == n)
                    .ok_or_else(|| error(format!("missing detector source {n}")))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut output_names = Vec::new();
        let mut dye_values = Vec::new();
        let mut normalization_indices = Vec::new();
        let mut diagnostics = Vec::new();
        for spectrum in &refs.spectra {
            if !spectrum.nonempty() {
                continue;
            }
            let dye = spectrum.dye.as_ref().unwrap();
            let parameter = spectrum.parameter.as_ref().unwrap();
            if !pulse.matches(parameter) || self.disabled_dyes.contains(dye) {
                continue;
            }
            let af = spectrum
                .auto_fluorescence
                .ok_or_else(|| error("missing modern _isAutoFluor field"))?;
            if !self.unstained_controls.is_empty()
                && af
                && spectrum.unstained_owner != self.active_unstained_owner
            {
                continue;
            }
            let values = spectrum.values.as_ref().unwrap();
            validate_spectrum(values, refs.channels.len())?;
            let used: Vec<f64> = selected.iter().map(|i| values[*i]).collect();
            if used.iter().all(|v| *v <= 1e-7) {
                continue;
            }
            // An absent historical normalization field can invoke callbacks that
            // are intentionally not replayed by this modern-field projection.
            let normalization = spectrum.normalize_channel.as_ref().ok_or_else(|| {
                error("missing modern normalization channel; legacy migration is unresolved")
            })?;
            let normal = refs
                .channels
                .iter()
                .position(|n| n == normalization)
                .and_then(|i| selected.iter().position(|j| *j == i))
                .unwrap_or_else(|| {
                    let mut best = 0;
                    for i in 1..used.len() {
                        if used[i] > used[best] {
                            best = i;
                        }
                    }
                    best
                });
            output_names.push(parameter.clone());
            dye_values.push(used);
            normalization_indices.push(normal);
        }
        unique(&output_names, "selected dye parameters")?;
        if output_names.is_empty() {
            return Err(error("no visible enabled nonempty reference spectra"));
        }
        if selected.len() < output_names.len() {
            return Err(error(
                "underdetermined detector/reference system is not uniquely identifiable",
            ));
        }
        if dye_values.iter().flatten().any(|v| *v < 0.) {
            diagnostics.push("Native spectral forcePositive default clips negative reference entries to zero in LS and WLS; original values remain in saved spectra".into());
        }
        let mixing: Vec<Vec<f64>> = (0..selected.len())
            .map(|r| dye_values.iter().map(|v| v[r].max(0.)).collect())
            .collect();
        let method = if effective == 3 && selected.len() > output_names.len() {
            "wls_event"
        } else {
            "ls"
        };
        if effective == 3 && method == "ls" {
            diagnostics.push("Square spectral system uses LS and LS background addback".into());
        }
        if self.source_unmix_type == 1 {
            diagnostics.push("Historical mode 1 interpreted as WLS mode 3".into());
        }
        let mut detector_background = vec![0.; selected.len()];
        let mut output_addback = vec![0.; output_names.len()];
        // AF suppresses subtraction if nonempty even when selected values are
        // all zero or <=1e-7; the native check uses IsEmpty, not selected rank.
        let af_suppresses = refs.spectra.iter().any(|s| {
            s.auto_fluorescence == Some(true)
                && s.unstained_owner == self.active_unstained_owner
                && s.dye
                    .as_ref()
                    .is_some_and(|d| !self.disabled_dyes.contains(d))
                && s.nonempty()
        });
        if !self.unstained_controls.is_empty()
            && self.active_unstained_owner.is_some()
            && !af_suppresses
        {
            if let Some(bg) = refs
                .backgrounds
                .iter()
                .find(|b| b.unstained_owner == self.active_unstained_owner)
            {
                if bg.nonempty() {
                    let values = bg.values.as_ref().unwrap();
                    validate_spectrum(values, refs.channels.len())?;
                    detector_background = selected.iter().map(|i| values[*i]).collect();
                    if method == "ls" {
                        output_addback = normalization_indices
                            .iter()
                            .map(|i| detector_background[*i])
                            .collect();
                    } else {
                        diagnostics.push("Saved source WLS workflow subtracts detector background but uses zero addback: its prefixed output lookup does not match unprefixed normalization keys".into());
                    }
                }
            }
        }
        let weights = self.prepare_weights(pulse, &input_names, method == "wls_event")?;
        let prepared = PreparedNcfSpectral {
            pulse,
            source_unmix_type: self.source_unmix_type,
            effective_unmix_type: effective,
            method: method.into(),
            input_indices,
            input_names,
            output_names,
            mixing,
            normalization_indices,
            detector_background,
            output_addback,
            weights,
            diagnostics,
        };
        // Empty columns check rank, conditioning and solver admissibility once
        // before the store reads large event blocks.
        prepared.apply(&vec![vec![]; prepared.input_indices.len()])?;
        Ok(prepared)
    }

    fn prepare_weights(
        &self,
        pulse: SpectralPulse,
        channels: &[String],
        used: bool,
    ) -> Result<Vec<Option<EventWeightModel>>, String> {
        let empty = vec![None; channels.len()];
        if !used {
            return Ok(empty);
        }
        let Some(weights) = &self.weights else {
            return Ok(empty);
        };
        if weights.use_option == 0 {
            return Ok(empty);
        }
        if !matches!(weights.use_option, 1 | 2) {
            return Err(error("unknown weight model selection option"));
        }
        let entries = match pulse {
            SpectralPulse::Height => &weights.height,
            SpectralPulse::Area => &weights.area,
        };
        let Some(entries) = entries else {
            return Ok(empty);
        };
        let all = entries.iter().find(|e| e.parameter == "All");
        channels
            .iter()
            .map(|channel| {
                let entry = if weights.use_option == 2 {
                    entries.iter().find(|e| &e.parameter == channel).or(all)
                } else {
                    all
                };
                let model = entry.and_then(|e| e.model.clone());
                if let Some(model) = &model {
                    model.validate()?;
                }
                Ok(model)
            })
            .collect()
    }
}

fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF spectral model: {message}")
}
fn unique(values: &[String], label: &str) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    if values
        .iter()
        .any(|v| v.is_empty() || v.contains('\0') || !seen.insert(v))
    {
        Err(error(format!("empty, NUL or duplicate {label}")))
    } else {
        Ok(())
    }
}
fn validate_spectrum(values: &[f64], expected: usize) -> Result<(), String> {
    if values.len() != expected || values.iter().any(|v| !v.is_finite()) {
        Err(error(
            "spectrum dimensions disagree or nonfinite coefficients",
        ))
    } else {
        Ok(())
    }
}
fn class<'a>(doc: &'a Document, value: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    if c.metadata.name != name {
        return Err(error(format!("expected {name}, found {}", c.metadata.name)));
    }
    check_class(c)?;
    Ok(c)
}
fn check_class(c: &Class) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata.member_names.iter().any(|n| !seen.insert(n))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(())
}
fn field<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    c.member(name).map(|v| doc.resolve(v)).transpose()
}
fn required<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    field(doc, c, name)?.ok_or_else(|| error(format!("missing {name}")))
}
fn optional<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    Ok(field(doc, c, name)?.filter(|v| !matches!(v, Value::Null)))
}
fn string(doc: &Document, c: &Class, name: &str) -> Result<Option<String>, String> {
    optional(doc, c, name)?
        .map(|v| {
            v.as_str()
                .filter(|s| !s.contains('\0'))
                .map(str::to_owned)
                .ok_or_else(|| error(format!("invalid string {name}")))
        })
        .transpose()
}
fn boolean(doc: &Document, c: &Class, name: &str) -> Result<Option<bool>, String> {
    optional(doc, c, name)?
        .map(|v| {
            v.as_bool()
                .ok_or_else(|| error(format!("invalid Boolean {name}")))
        })
        .transpose()
}
fn int(doc: &Document, value: &Value, enum_name: Option<&str>) -> Result<i32, String> {
    let value = doc.resolve(value)?;
    let value = if value.as_class().is_some() {
        required(
            doc,
            class(
                doc,
                value,
                enum_name.ok_or_else(|| error("unexpected boxed integer"))?,
            )?,
            "value__",
        )?
    } else {
        value
    };
    match value {
        Value::Primitive(Primitive::Int32(n)) => Ok(*n),
        _ => Err(error("expected Int32")),
    }
}
fn double(doc: &Document, value: &Value) -> Result<f64, String> {
    match doc.resolve(value)? {
        Value::Primitive(Primitive::Double(n)) if n.is_finite() => Ok(*n),
        _ => Err(error("expected finite Double")),
    }
}
fn list<'a>(
    doc: &'a Document,
    value: &'a Value,
    element: &str,
    subclass: bool,
) -> Result<&'a [Value], String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected List"))?;
    check_class(c)?;
    let prefix = format!("System.Collections.Generic.List`1[[{element},");
    if !(c.metadata.name.starts_with(&prefix) && c.metadata.name.ends_with("]]"))
        && !(subclass && c.metadata.name == "NovoCyte.ExpClass.ChannelWeightModels")
    {
        return Err(error(format!("expected List<{element}>")));
    }
    let inherited = c.metadata.name == "NovoCyte.ExpClass.ChannelWeightModels";
    let member = |base: &str| -> Result<&Value, String> {
        let full = format!("List`1+{base}");
        if inherited {
            let prefixed = optional(doc, c, &full)?;
            let plain = optional(doc, c, base)?;
            if prefixed.is_some() && plain.is_some() {
                return Err(error("ambiguous inherited List fields"));
            }
            prefixed
                .or(plain)
                .ok_or_else(|| error(format!("missing inherited {base}")))
        } else {
            required(doc, c, base)
        }
    };
    let count = int(doc, member("_size")?, None)?;
    let array = member("_items")?
        .as_array()
        .ok_or_else(|| error("expected List array"))?;
    if array.dimensions.len() != 1
        || array.lower_bounds.iter().any(|v| *v != 0)
        || array.dimensions[0] != array.values.len()
        || count < 0
        || count as usize > array.values.len()
        || count as usize > LIMIT
    {
        return Err(error("invalid active List length or shape"));
    }
    Ok(&array.values[..count as usize])
}
fn names(doc: &Document, value: &Value) -> Result<Vec<String>, String> {
    let names = list(doc, value, "System.String", false)?
        .iter()
        .map(|v| {
            doc.resolve(v)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| error("non-string List member"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    unique(&names, "List names")?;
    Ok(names)
}
fn optional_names(doc: &Document, c: &Class, name: &str) -> Result<Vec<String>, String> {
    optional(doc, c, name)?
        .map(|v| names(doc, v))
        .transpose()
        .map(Option::unwrap_or_default)
}
fn spectrum_values(doc: &Document, c: &Class) -> Result<Option<Vec<f64>>, String> {
    optional(doc, c, "_spectrum")?
        .map(|v| {
            list(doc, v, "System.Double", false)?
                .iter()
                .map(|v| double(doc, v))
                .collect()
        })
        .transpose()
}
fn metadata(c: &Class, projected: &[&str]) -> Vec<String> {
    c.metadata
        .member_names
        .iter()
        .filter(|n| !projected.contains(&n.as_str()))
        .cloned()
        .collect()
}
fn spectrum(doc: &Document, value: &Value) -> Result<SavedSpectrum, String> {
    let c = class(doc, value, "NovoCyte.ExpClass.RefSpectrum")?;
    Ok(SavedSpectrum {
        calibration: ncf_spectral_calibration::spectrum(doc, c),
        dye: string(doc, c, "_dye")?,
        parameter: string(doc, c, "_dyePara")?,
        values: spectrum_values(doc, c)?,
        normalize_channel: string(doc, c, "_normalizeChannel")?,
        emission_channel: string(doc, c, "_emissionChannel")?,
        auto_fluorescence: boolean(doc, c, "_isAutoFluor")?,
        unstained_owner: string(doc, c, "_unstainName")?,
        archived_metadata_fields: metadata(
            c,
            &[
                "_dye",
                "_dyePara",
                "_spectrum",
                "_normalizeChannel",
                "_emissionChannel",
                "_isAutoFluor",
                "_unstainName",
                "_originChannelGains",
                "_isOriginGainCustom",
                "_flagUseQcGainCoef",
            ],
        ),
    })
}
fn background(doc: &Document, value: &Value) -> Result<SavedBackground, String> {
    let c = class(doc, value, "NovoCyte.ExpClass.BackgroundSpectrum")?;
    Ok(SavedBackground {
        calibration: ncf_spectral_calibration::spectrum(doc, c),
        name: string(doc, c, "_bgName")?,
        parameter: string(doc, c, "_bgParaName")?,
        unstained_owner: string(doc, c, "_unstainName")?,
        values: spectrum_values(doc, c)?,
        archived_metadata_fields: metadata(
            c,
            &[
                "_bgName",
                "_bgParaName",
                "_unstainName",
                "_spectrum",
                "_originChannelGains",
                "_isOriginGainCustom",
                "_flagUseQcGainCoef",
            ],
        ),
    })
}
fn reference_pulse(doc: &Document, value: &Value) -> Result<SavedReferencePulse, String> {
    let c = class(doc, value, "NovoCyte.ExpClass.RefSpectra")?;
    let spectra = optional(doc, c, "_spectra")?
        .map(|v| {
            list(doc, v, "NovoCyte.ExpClass.RefSpectrum", false)?
                .iter()
                .map(|v| spectrum(doc, v))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?
        .unwrap_or_default();
    let backgrounds = optional(doc, c, "_backgroundSpectra")?
        .map(|v| {
            list(doc, v, "NovoCyte.ExpClass.BackgroundSpectrum", false)?
                .iter()
                .map(|v| background(doc, v))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?
        .unwrap_or_default();
    let channel_use_flags = optional(doc, c, "_channelUseFlags")?
        .map(|v| {
            list(doc, v, "System.Boolean", false)?
                .iter()
                .map(|v| {
                    doc.resolve(v)?
                        .as_bool()
                        .ok_or_else(|| error("non-Boolean channel flag"))
                })
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    Ok(SavedReferencePulse {
        channel_parameter_qc_gain_coefficients: ncf_spectral_calibration::gains(
            doc,
            c,
            "_channelParaQcGainCoefs",
        ),
        channels: names(doc, required(doc, c, "_channels")?)?,
        channel_parameters: names(doc, required(doc, c, "_channelParas")?)?,
        spectra,
        backgrounds,
        channel_use_flags,
        archived_metadata_fields: metadata(
            c,
            &[
                "_channels",
                "_channelParas",
                "_spectra",
                "_backgroundSpectra",
                "_channelUseFlags",
                "_channelParaQcGainCoefs",
            ],
        ),
    })
}

fn unstained_controls(doc: &Document, value: &Value) -> Result<BTreeMap<String, i32>, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected unstained Dictionary"))?;
    check_class(c)?;
    if !c
        .metadata
        .name
        .starts_with("System.Collections.Generic.Dictionary`2[[System.String,")
        || !c
            .metadata
            .name
            .contains("],[NovoCyte.ExpClass.RefSpectras+ControlType_e,")
    {
        return Err(error("unexpected unstained Dictionary type"));
    }
    let hash_size = int(doc, required(doc, c, "HashSize")?, None)?;
    if hash_size < 0 {
        return Err(error("negative Dictionary HashSize"));
    }
    let pairs = optional(doc, c, "KeyValuePairs")?;
    if pairs.is_none() && hash_size == 0 {
        return Ok(BTreeMap::new());
    }
    let a = pairs
        .and_then(Value::as_array)
        .ok_or_else(|| error("missing Dictionary KeyValuePairs"))?;
    if a.dimensions.len() != 1
        || a.dimensions[0] != a.values.len()
        || a.lower_bounds.iter().any(|v| *v != 0)
        || a.values.len() > LIMIT
    {
        return Err(error("invalid Dictionary pair array"));
    }
    let mut out = BTreeMap::new();
    for value in &a.values {
        let p = doc
            .resolve(value)?
            .as_class()
            .ok_or_else(|| error("expected KeyValuePair"))?;
        check_class(p)?;
        if !p
            .metadata
            .name
            .starts_with("System.Collections.Generic.KeyValuePair`2[[System.String,")
            || !p
                .metadata
                .name
                .contains("],[NovoCyte.ExpClass.RefSpectras+ControlType_e,")
        {
            return Err(error("unexpected unstained KeyValuePair type"));
        }
        let key = string(doc, p, "key")?.ok_or_else(|| error("missing Dictionary key"))?;
        let control = int(
            doc,
            required(doc, p, "value")?,
            Some("NovoCyte.ExpClass.RefSpectras+ControlType_e"),
        )?;
        if key.is_empty() || out.insert(key, control).is_some() {
            return Err(error("empty or duplicate Dictionary key"));
        }
    }
    Ok(out)
}
fn channel_weights(doc: &Document, value: &Value) -> Result<Vec<SavedChannelWeight>, String> {
    let mut seen = BTreeSet::new();
    list(doc, value, "NovoCyte.ExpClass.ChannelWeightModel", true)?
        .iter()
        .filter_map(|v| match doc.resolve(v) {
            Ok(Value::Null) => None,
            other => Some(other),
        })
        .map(|value| {
            let c = class(doc, value?, "NovoCyte.ExpClass.ChannelWeightModel")?;
            let parameter = string(doc, c, "_channelPara")?
                .ok_or_else(|| error("missing weight channel parameter"))?;
            if parameter.is_empty() || !seen.insert(parameter.clone()) {
                return Err(error("empty or duplicate weight channel"));
            }
            let model = optional(doc, c, "_weightModel")?
                .map(|v| {
                    let w = class(doc, v, "NovoCyte.Algorithm.Unmixings.WeightModel")?;
                    Ok::<_, String>(EventWeightModel {
                        mfi0: double(doc, required(doc, w, "_mfi0")?)?,
                        sd0: double(doc, required(doc, w, "_sd0")?)?,
                        cv_limit: double(doc, required(doc, w, "_cvLimit")?)?,
                        alpha: double(doc, required(doc, w, "_alpha")?)?,
                        beta: double(doc, required(doc, w, "_beta")?)?,
                    })
                })
                .transpose()?;
            Ok(SavedChannelWeight {
                channel: string(doc, c, "_channel")?,
                parameter,
                model,
            })
        })
        .collect()
}
fn weights(doc: &Document, value: &Value) -> Result<SavedWeights, String> {
    let c = class(doc, value, "NovoCyte.ExpClass.ChannelWeightModelss")?;
    Ok(SavedWeights {
        use_option: int(
            doc,
            required(doc, c, "_useOption")?,
            Some("NovoCyte.ExpClass.ChannelWeightModelss+UseOption_ee"),
        )?,
        height: optional(doc, c, "_heightChannelWeightModels")?
            .map(|v| channel_weights(doc, v))
            .transpose()?,
        area: optional(doc, c, "_areaChannelWeightModels")?
            .map(|v| channel_weights(doc, v))
            .transpose()?,
    })
}
fn project_graph(doc: &Document) -> Result<Option<NcfSpectral>, String> {
    let graph = class(doc, doc.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let Some(comp) = optional(doc, graph, "_compensation")? else {
        return Ok(None);
    };
    inspect_value(doc, comp)
}

/// Project saved spectra from a Compensation inside a larger NRBF graph.
pub(crate) fn inspect_value(doc: &Document, value: &Value) -> Result<Option<NcfSpectral>, String> {
    let comp = class(doc, value, "NovoCyte.ExpClass.Compensation")?;
    inspect_reference_class(doc, comp, "_refSpectras")
}

/// Local control reference snapshot, independent of the applied references.
pub(crate) fn inspect_control_class(
    doc: &Document,
    comp: &Class,
) -> Result<Option<NcfSpectral>, String> {
    inspect_reference_class(doc, comp, "_controlRefSpectras")
}

fn inspect_reference_class(
    doc: &Document,
    comp: &Class,
    field: &str,
) -> Result<Option<NcfSpectral>, String> {
    let Some(refs) = optional(doc, comp, field)? else {
        return Ok(None);
    };
    let refs = inspect_references(doc, refs)?;
    Ok(Some(NcfSpectral {
        calibration: refs.calibration,
        source_unmix_type: int(
            doc,
            required(doc, comp, "_unmixType")?,
            Some("NovoCyte.ExpClass.Compensation+UnmixTypee"),
        )?,
        height: refs.height,
        area: refs.area,
        disabled_dyes: refs.disabled_dyes,
        unstained_controls: refs.unstained_controls,
        active_unstained_owner: refs.active_unstained_owner,
        weights: optional(doc, comp, "_channelWeightModelss")?
            .map(|v| weights(doc, v))
            .transpose()?,
        archived_metadata_fields: refs.archived_metadata_fields,
    }))
}

pub(crate) fn inspect_references(
    doc: &Document,
    value: &Value,
) -> Result<SavedReferenceSpectra, String> {
    let refs = class(doc, value, "NovoCyte.ExpClass.RefSpectras")?;
    Ok(SavedReferenceSpectra {
        calibration: ncf_spectral_calibration::global(doc, refs),
        height: optional(doc, refs, "_heightRefSpectra")?
            .map(|v| reference_pulse(doc, v))
            .transpose()?,
        area: optional(doc, refs, "_areaRefSpectra")?
            .map(|v| reference_pulse(doc, v))
            .transpose()?,
        disabled_dyes: optional_names(doc, refs, "_disableDyes")?,
        unstained_controls: optional(doc, refs, "_unstainControlTypes")?
            .map(|v| unstained_controls(doc, v))
            .transpose()?
            .unwrap_or_default(),
        active_unstained_owner: string(doc, refs, "_activeUnstainName")?,
        archived_metadata_fields: metadata(
            refs,
            &[
                "_heightRefSpectra",
                "_areaRefSpectra",
                "_disableDyes",
                "_unstainControlTypes",
                "_activeUnstainName",
                "_flagSpectraNormalToDataPeak",
                "_laserPowers",
                "_laserPowerPercentages",
                "_isLinearGain",
                "_originChannelGains",
                "_isOriginGainCustom",
                "_channelGains",
            ],
        ),
    })
}

pub fn inspect_graph(bytes: &[u8]) -> Result<Option<NcfSpectral>, String> {
    project_graph(&nrbf::parse(bytes)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, BinaryType, ClassMetadata};
    use std::sync::Arc;

    fn dye(name: &str, values: &[f64], normalize: &str) -> SavedSpectrum {
        SavedSpectrum {
            calibration: Default::default(),
            dye: Some(name.into()),
            parameter: Some(format!("{name}-H")),
            values: Some(values.to_vec()),
            normalize_channel: Some(normalize.into()),
            emission_channel: None,
            auto_fluorescence: Some(false),
            unstained_owner: None,
            archived_metadata_fields: vec![],
        }
    }
    fn model() -> NcfSpectral {
        NcfSpectral {
            calibration: Default::default(),
            source_unmix_type: 2,
            height: Some(SavedReferencePulse {
                channel_parameter_qc_gain_coefficients: SavedField::Missing,
                channels: vec!["C1".into(), "C2".into(), "C3".into()],
                channel_parameters: vec!["C1-H".into(), "C2-H".into(), "C3-H".into()],
                channel_use_flags: None,
                spectra: vec![dye("A", &[1., 0., 1.], "C1"), dye("B", &[0., 1., 1.], "C2")],
                backgrounds: vec![],
                archived_metadata_fields: vec![],
            }),
            area: None,
            disabled_dyes: vec![],
            unstained_controls: BTreeMap::new(),
            active_unstained_owner: None,
            weights: None,
            archived_metadata_fields: vec![],
        }
    }
    fn names() -> Vec<String> {
        vec!["Time".into(), "C3-H".into(), "C1-H".into(), "C2-H".into()]
    }
    fn with_background(m: &mut NcfSpectral) {
        m.unstained_controls.insert("U".into(), 2);
        m.active_unstained_owner = Some("U".into());
        m.height
            .as_mut()
            .unwrap()
            .backgrounds
            .push(SavedBackground {
                calibration: Default::default(),
                name: Some("BG".into()),
                parameter: Some("BG-H".into()),
                unstained_owner: Some("U".into()),
                values: Some(vec![2., 3., 4.]),
                archived_metadata_fields: vec![],
            });
    }
    fn close(actual: f32, expected: f64) {
        assert!(
            (f64::from(actual) - expected).abs() < 2e-5,
            "{actual} != {expected}"
        );
    }
    #[test]
    fn rectangular_ls_reorders_source_preserves_event_signs_and_allows_empty_ranges() {
        let p = model().prepare(SpectralPulse::Height, &names()).unwrap();
        assert_eq!(p.input_indices, vec![2, 3, 1]);
        assert_eq!(p.output_names, vec!["A-H", "B-H"]);
        let result = p
            .apply(&[vec![10., -2.], vec![20., 3.], vec![30., 1.]])
            .unwrap();
        close(result.columns[0][0], 10.);
        close(result.columns[1][1], 3.);
        assert_eq!(result.columns[0][1], -2.);
        assert!(p
            .apply(&[vec![], vec![], vec![]])
            .unwrap()
            .columns
            .iter()
            .all(Vec::is_empty));
        assert!(p.apply(&[vec![1.], vec![], vec![2.]]).is_err());
    }
    #[test]
    fn mask_and_disabled_dye_select_saved_domain_before_normalization_remap() {
        let mut m = model();
        m.disabled_dyes = vec!["B".into()];
        m.height.as_mut().unwrap().channel_use_flags = Some(vec![false, true, true]);
        with_background(&mut m);
        let p = m.prepare(SpectralPulse::Height, &names()).unwrap();
        assert_eq!(p.output_names, vec!["A-H"]);
        assert_eq!(p.input_names, vec!["C2-H", "C3-H"]);
        assert_eq!(p.normalization_indices, vec![1]);
        assert_eq!(p.detector_background, vec![3., 4.]);
        assert_eq!(p.output_addback, vec![4.]);
        close(p.apply(&[vec![3.], vec![14.]]).unwrap().columns[0][0], 14.);
    }
    #[test]
    fn ls_background_addback_and_rectangular_wls_zero_addback_are_distinct() {
        let mut m = model();
        with_background(&mut m);
        let ls = m.prepare(SpectralPulse::Height, &names()).unwrap();
        assert_eq!(ls.output_addback, vec![2., 3.]);
        let y = [vec![12.], vec![23.], vec![34.]];
        let ls_result = ls.apply(&y).unwrap();
        close(ls_result.columns[0][0], 12.);
        close(ls_result.columns[1][0], 23.);
        m.source_unmix_type = 3;
        let wls = m.prepare(SpectralPulse::Height, &names()).unwrap();
        assert_eq!(wls.output_addback, vec![0., 0.]);
        close(wls.apply(&y).unwrap().columns[0][0], 10.);
    }
    #[test]
    fn square_wls_uses_ls_addback_and_clamps_negative_reference() {
        let mut m = model();
        with_background(&mut m);
        m.source_unmix_type = 1;
        let refs = m.height.as_mut().unwrap();
        refs.channel_use_flags = Some(vec![true, true, false]);
        refs.spectra[0].values = Some(vec![1., -0.5, 1.]);
        let p = m.prepare(SpectralPulse::Height, &names()).unwrap();
        assert_eq!(p.method, "ls");
        assert_eq!(p.effective_unmix_type, 3);
        assert_eq!(p.mixing, vec![vec![1., 0.], vec![0., 1.]]);
        close(p.apply(&[vec![12.], vec![23.]]).unwrap().columns[0][0], 12.);
        assert_eq!(
            m.height.unwrap().spectra[0].values,
            Some(vec![1., -0.5, 1.])
        );
    }
    #[test]
    fn nonempty_zero_af_suppresses_background_but_disabled_af_does_not() {
        let mut m = model();
        with_background(&mut m);
        let mut af = dye("AF", &[0., 0., 0.], "C1");
        af.auto_fluorescence = Some(true);
        af.unstained_owner = Some("U".into());
        m.height.as_mut().unwrap().spectra.push(af);
        let p = m.prepare(SpectralPulse::Height, &names()).unwrap();
        assert_eq!(p.detector_background, vec![0., 0., 0.]);
        m.disabled_dyes.push("AF".into());
        assert_eq!(
            m.prepare(SpectralPulse::Height, &names())
                .unwrap()
                .detector_background,
            vec![2., 3., 4.]
        );
    }
    #[test]
    fn owner_visibility_and_pulse_filter_happen_before_solver_selection() {
        let mut m = model();
        with_background(&mut m);
        let mut other = dye("AF-other", &[1., 1., 0.], "C1");
        other.auto_fluorescence = Some(true);
        other.unstained_owner = Some("Other".into());
        let mut area = dye("Area", &[1., 0., 0.], "C1");
        area.parameter = Some("Area-A".into());
        m.height.as_mut().unwrap().spectra.extend([other, area]);
        assert_eq!(
            m.prepare(SpectralPulse::Height, &names())
                .unwrap()
                .output_names,
            vec!["A-H", "B-H"]
        );
        assert!(!m.has_pulse(SpectralPulse::Area));
        assert!(m.prepare(SpectralPulse::Area, &names()).is_err());
        assert!(!SpectralPulse::Height.matches("MFI-H"));
        assert!(!SpectralPulse::Height.matches("Weight-H"));
        assert!(SpectralPulse::Area.matches("Dye_Area"));
    }
    #[test]
    fn weights_use_channel_then_all_and_null_specific_uses_default() {
        let mut m = model();
        m.source_unmix_type = 3;
        let all = EventWeightModel {
            sd0: 20.,
            ..EventWeightModel::default()
        };
        let specific = EventWeightModel {
            sd0: 5.,
            ..EventWeightModel::default()
        };
        m.weights = Some(SavedWeights {
            use_option: 2,
            height: Some(vec![
                SavedChannelWeight {
                    channel: None,
                    parameter: "All".into(),
                    model: Some(all.clone()),
                },
                SavedChannelWeight {
                    channel: None,
                    parameter: "C1-H".into(),
                    model: Some(specific.clone()),
                },
                SavedChannelWeight {
                    channel: None,
                    parameter: "C2-H".into(),
                    model: None,
                },
            ]),
            area: None,
        });
        assert_eq!(
            m.prepare(SpectralPulse::Height, &names()).unwrap().weights,
            vec![Some(specific), None, Some(all.clone())]
        );
        m.weights.as_mut().unwrap().use_option = 1;
        assert_eq!(
            m.prepare(SpectralPulse::Height, &names()).unwrap().weights,
            vec![Some(all); 3]
        );
        m.weights.as_mut().unwrap().use_option = 99;
        assert!(m.prepare(SpectralPulse::Height, &names()).is_err());
        m.source_unmix_type = 2;
        assert!(m.prepare(SpectralPulse::Height, &names()).is_ok());
    }
    #[test]
    fn missing_sources_mismatched_masks_unknown_modes_legacy_and_rank_fail_closed() {
        let mut m = model();
        assert!(m.prepare(SpectralPulse::Height, &names()[..2]).is_err());
        m.height.as_mut().unwrap().channel_use_flags = Some(vec![true]);
        assert!(m.prepare(SpectralPulse::Height, &names()).is_err());
        m = model();
        m.source_unmix_type = 9;
        assert!(m.prepare(SpectralPulse::Height, &names()).is_err());
        m = model();
        m.height.as_mut().unwrap().spectra[0].normalize_channel = None;
        assert!(m.prepare(SpectralPulse::Height, &names()).is_err());
        m = model();
        m.height.as_mut().unwrap().spectra[1].values = Some(vec![1., 0., 1.]);
        assert!(m
            .prepare(SpectralPulse::Height, &names())
            .unwrap_err()
            .contains("rank"));
    }
    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(n, _)| (*n).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn integer(n: i32) -> Value {
        Value::Primitive(Primitive::Int32(n))
    }
    fn array(values: Vec<Value>) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Object,
            values,
        })
    }
    fn document(root: Value) -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::from([(1, root)]),
            libraries: BTreeMap::new(),
        }
    }
    #[test]
    fn typed_lists_use_active_length_and_reject_duplicate_or_inherited_ambiguity() {
        let list_value = object(
            "System.Collections.Generic.List`1[[System.Double, mscorlib]]",
            vec![
                ("_size", integer(1)),
                (
                    "_items",
                    array(vec![Value::Primitive(Primitive::Double(2.)), Value::Null]),
                ),
            ],
        );
        let doc = document(list_value.clone());
        assert_eq!(
            list(&doc, doc.root().unwrap(), "System.Double", false)
                .unwrap()
                .len(),
            1
        );
        let duplicate = object(
            "System.Collections.Generic.List`1[[System.Double, mscorlib]]",
            vec![("_size", integer(1)), ("_size", integer(1))],
        );
        assert!(list(&doc, &duplicate, "System.Double", false).is_err());
        let inherited = object(
            "NovoCyte.ExpClass.ChannelWeightModels",
            vec![
                ("List`1+_size", integer(0)),
                ("List`1+_items", array(vec![Value::Null])),
            ],
        );
        assert!(channel_weights(&doc, &inherited).unwrap().is_empty());
        let ambiguous = object(
            "NovoCyte.ExpClass.ChannelWeightModels",
            vec![
                ("List`1+_size", integer(0)),
                ("_size", integer(0)),
                ("List`1+_items", array(vec![])),
            ],
        );
        assert!(channel_weights(&doc, &ambiguous).is_err());
    }
    #[test]
    fn dictionary_shape_and_duplicate_keys_are_not_interpreted_as_arbitrary_objects() {
        let pair=object("System.Collections.Generic.KeyValuePair`2[[System.String, mscorlib],[NovoCyte.ExpClass.RefSpectras+ControlType_e, NovoExpress]]",vec![
            ("key",Value::String("U".into())),("value",integer(2))]);
        let dict = |pairs: Vec<Value>| {
            object("System.Collections.Generic.Dictionary`2[[System.String, mscorlib],[NovoCyte.ExpClass.RefSpectras+ControlType_e, NovoExpress]]",vec![
            ("HashSize",integer(3)),("KeyValuePairs",array(pairs))])
        };
        let doc = document(dict(vec![pair.clone()]));
        assert_eq!(
            unstained_controls(&doc, doc.root().unwrap()).unwrap(),
            BTreeMap::from([("U".into(), 2)])
        );
        assert!(unstained_controls(&doc, &dict(vec![pair.clone(), pair])).is_err());
        assert!(unstained_controls(&doc, &object("Untrusted", vec![])).is_err());
    }
    #[test]
    fn absence_is_not_invented_as_an_empty_or_default_spectral_model() {
        let doc = document(object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![("_compensation", Value::Null)],
        ));
        assert!(project_graph(&doc).unwrap().is_none());
        let doc = document(object(
            "NovoCyte.ExpClass.SampleGraph",
            vec![(
                "_compensation",
                object(
                    "NovoCyte.ExpClass.Compensation",
                    vec![("_refSpectras", Value::Null)],
                ),
            )],
        ));
        assert!(project_graph(&doc).unwrap().is_none());
        assert!(inspect_graph(b"not an NRBF record").is_err());
    }

    #[test]
    fn calibration_errors_preserve_effective_operator_and_legacy_projection_readback() {
        let sources = ["BL1-H", "BL2-H", "BL3-H", "Time"].map(str::to_owned);
        let bytes = include_bytes!(
            "../../../fixtures/ncf-spectral/wls-background-zero-addback-sample-0.nrbf"
        );
        let mut doc = nrbf::parse(bytes).unwrap();
        let before = project_graph(&doc).unwrap().unwrap();
        let expected =
            serde_json::to_value(before.prepare(SpectralPulse::Height, &sources).unwrap()).unwrap();
        let mut changed = 0;
        for value in doc.objects.values_mut() {
            let Value::Class(c) = value else {
                continue;
            };
            let (name, value) = match c.metadata.name.as_str() {
                "NovoCyte.ExpClass.RefSpectras" => ("_channelGains", integer(123)),
                "NovoCyte.ExpClass.RefSpectra" => ("_channelParaQcGainCoefs", integer(123)),
                "NovoCyte.ExpClass.RefSpectrum" | "NovoCyte.ExpClass.BackgroundSpectrum" => {
                    ("_originChannelGains", integer(123))
                }
                _ => continue,
            };
            if let Some(i) = c.metadata.member_names.iter().position(|n| n == name) {
                c.values[i] = value;
            } else {
                let meta = Arc::make_mut(&mut c.metadata);
                meta.member_names.push(name.into());
                meta.member_types.push(BinaryType::Object);
                c.values.push(value);
            }
            changed += 1;
        }
        assert!(changed >= 4);
        let after = project_graph(&doc).unwrap().unwrap();
        assert!(matches!(
            after.calibration.channel_gains,
            SavedField::Invalid { .. }
        ));
        let h = after.height.as_ref().unwrap();
        assert!(matches!(
            h.channel_parameter_qc_gain_coefficients,
            SavedField::Invalid { .. }
        ));
        assert!(h.spectra.iter().all(|s| matches!(
            s.calibration.origin_channel_gains,
            SavedField::Invalid { .. }
        )));
        assert!(h.backgrounds.iter().all(|s| matches!(
            s.calibration.origin_channel_gains,
            SavedField::Invalid { .. }
        )));
        assert_eq!(
            serde_json::to_value(after.prepare(SpectralPulse::Height, &sources).unwrap()).unwrap(),
            expected
        );
        let mut old = serde_json::to_value(before).unwrap();
        old.as_object_mut().unwrap().remove("calibration");
        for pulse in ["height", "area"] {
            if let Some(p) = old[pulse].as_object_mut() {
                p.remove("channel_parameter_qc_gain_coefficients");
                for name in ["spectra", "backgrounds"] {
                    for row in p[name].as_array_mut().unwrap() {
                        row.as_object_mut().unwrap().remove("calibration");
                    }
                }
            }
        }
        let reopened: NcfSpectral = serde_json::from_value(old).unwrap();
        assert_eq!(reopened.calibration, SavedSpectralCalibration::default());
        assert_eq!(
            serde_json::to_value(reopened.prepare(SpectralPulse::Height, &sources).unwrap())
                .unwrap(),
            expected
        );
    }

    #[test]
    fn standalone_library_reference_projection_does_not_invent_execution_mode() {
        let refs = object(
            "NovoCyte.ExpClass.RefSpectras",
            vec![("_laserPowers", Value::Null), ("_futureField", integer(7))],
        );
        let doc = document(refs);
        let saved = inspect_references(&doc, doc.root().unwrap()).unwrap();
        assert_eq!(saved.calibration.laser_powers, SavedField::Null);
        assert_eq!(saved.calibration.linear_gain, SavedField::Missing);
        assert_eq!(saved.archived_metadata_fields, ["_futureField"]);
        let value = serde_json::to_value(saved).unwrap();
        assert!(value.get("source_unmix_type").is_none());
        assert!(value.get("weights").is_none());
        assert!(inspect_references(&doc, &object("Untrusted.RefSpectras", vec![])).is_err());
    }

    #[test]
    fn independent_nrbf_writer_projects_typed_arrays_dictionary_and_weight_subclass() {
        let sources = ["BL1-H", "BL2-H", "BL3-H", "Time"].map(str::to_owned);
        let model = inspect_graph(include_bytes!(
            "../../../fixtures/ncf-spectral/ls-rectangular-height-sample-0.nrbf"
        ))
        .unwrap()
        .unwrap();
        assert_eq!(
            model
                .prepare(SpectralPulse::Height, &sources)
                .unwrap()
                .method,
            "ls"
        );
        let model = inspect_graph(include_bytes!(
            "../../../fixtures/ncf-spectral/wls-background-zero-addback-sample-0.nrbf"
        ))
        .unwrap()
        .unwrap();
        let prepared = model.prepare(SpectralPulse::Height, &sources).unwrap();
        assert!(prepared.detector_background.iter().any(|v| *v != 0.));
        assert!(prepared.output_addback.iter().all(|v| *v == 0.));
        let model = inspect_graph(include_bytes!(
            "../../../fixtures/ncf-spectral/wls-one-ignores-channel-sample-0.nrbf"
        ))
        .unwrap()
        .unwrap();
        let prepared = model.prepare(SpectralPulse::Height, &sources).unwrap();
        assert!(prepared.weights.iter().all(Option::is_some));
        assert!(prepared.weights.windows(2).all(|w| w[0] == w[1]));
    }
}
