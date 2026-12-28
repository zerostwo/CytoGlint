//! Independent, bounded decoder of NovoExpress spectral FCS metadata.
//! Decoding does not execute compensation, unmixing, gain migration, or QC.
//! See docs/FCS-SPECTRAL-WIRE-RESEARCH.md for the static evidence boundary.
use std::collections::{BTreeMap, BTreeSet};

use nalgebra::DMatrix;
use serde::{Deserialize, Serialize};

const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_ITEMS: usize = 4096;
const MAX_RESIDUAL: usize = 256;
const MAX_CELLS: usize = 1_048_576;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum SpectralMethod {
    Absent,
    Ls,
    EventWeightedLs,
    OrdinaryDye,
    Unknown(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectralImportMetadata {
    pub method: SpectralMethod,
    /// Missing remains distinct from explicit false. Neither authorizes computation.
    pub only_unmixed: Option<bool>,
    pub fluorochromes_info: Option<FluorochromesInfo>,
    pub fluorochromes: Option<FluorochromesTable>,
    pub spectra_info: Option<SpectraInfo>,
    pub spectra: Option<Spectra>,
    pub residual: Option<ResidualMatrix>,
    /// Original keywords include channel descriptors, source tables, and unknown extensions.
    pub source_keywords: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FluorochromesInfo {
    pub unstain_names: Vec<String>,
    pub active_unstain_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FluorochromesTable {
    pub declared_columns: usize,
    pub columns: Vec<String>,
    pub rows: Vec<Fluorochrome>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fluorochrome {
    pub name: String,
    pub display_name: Option<String>,
    pub marker: Option<String>,
    pub is_auto_fluor: Option<bool>,
    pub unstain_name: Option<String>,
    pub is_disabled: Option<bool>,
    pub emission_channel: Option<String>,
    /// Exact source column names and values, including VirtualFilter extensions.
    pub fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectraInfo {
    pub unstain_control_types: BTreeMap<String, String>,
    pub active_unstain_name: String,
    /// Source absence is retained; the vendor's historical effective default is true.
    pub is_linear_gain: Option<bool>,
    pub is_origin_gain_custom: Option<bool>,
    /// Vendor effective flag after missing origin gains clear custom-gain state.
    pub effective_is_origin_gain_custom: bool,
    pub normalize_to_data_peak: Option<bool>,
    pub origin_channel_gains: Option<BTreeMap<String, f64>>,
    pub channel_gains: Option<BTreeMap<String, f64>>,
    pub disabled_dyes: Vec<String>,
    pub laser_powers: Option<BTreeMap<String, f64>>,
    pub laser_power_percentages: Option<BTreeMap<String, f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Spectra {
    pub height: PulseSpectra,
    pub area: PulseSpectra,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PulseSpectra {
    pub channels: Vec<String>,
    pub channel_parameters: Vec<String>,
    pub qc_gain_coefficients: Option<BTreeMap<String, f64>>,
    pub spectra: SpectrumTable,
    pub background: SpectrumTable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumTable {
    /// This vendor field is not necessarily equal to actual header length.
    pub declared_columns: usize,
    pub metadata_columns: usize,
    pub columns: Vec<String>,
    pub rows: Vec<SpectrumRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumRow {
    pub name: String,
    pub parameter: String,
    pub display_name: Option<String>,
    pub emission_channel: Option<String>,
    pub normalize_channel: Option<String>,
    pub is_auto_fluor: Option<bool>,
    pub unstain_name: Option<String>,
    pub acquisition_time: Option<String>,
    pub control_type: Option<String>,
    pub is_origin_gain_custom: Option<bool>,
    /// A present blank gain cell clears this flag; a historical omitted gain block does not.
    pub effective_is_origin_gain_custom: bool,
    pub cytometer_serial: Option<String>,
    pub use_qc_gain_coefficient: Option<bool>,
    /// Any empty numeric spectrum cell means an absent spectrum, not a zero vector.
    pub spectrum: Option<Vec<f64>>,
    pub origin_channel_gains: Option<BTreeMap<String, f64>>,
    /// Preserves source metadata and numeric cells, including partially empty vectors.
    pub fields: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResidualMatrix {
    pub parameters: Vec<String>,
    /// Vendor CompMatrix.Value, C = -inverse(S), indexed [receiver][source].
    pub negative_inverse: Vec<Vec<f64>>,
    /// S = -inverse(C), indexed [receiver][source]. Empty is a valid zero-domain wire.
    pub spillover: Vec<Vec<f64>>,
}

/// Decode metadata without changing events or asserting that the model is applicable.
/// Keyword lookup follows the vendor's exact $ / # / unprefixed precedence.
pub fn decode(
    metadata: &BTreeMap<String, String>,
) -> Result<Option<SpectralImportMetadata>, String> {
    let size = metadata
        .iter()
        .try_fold(0usize, |sum, (key, value)| {
            sum.checked_add(key.len())
                .and_then(|n| n.checked_add(value.len()))
        })
        .ok_or("Spectral metadata size overflow")?;
    if size > MAX_BYTES || metadata.len() > MAX_ITEMS * 8 {
        return Err("Spectral metadata exceeds decoder limits".into());
    }
    let markers = [
        "NCUnmixMethod",
        "NCUnmixed",
        "NCSpectraInfo",
        "NCSpectra",
        "NCFluorochromesInfo",
        "NCFluorochromes",
        "NCSpilloverForDyeUnmixed",
        "NCSpilloverForDyeInfo",
        "NCSpilloverForDye",
    ];
    if !markers.iter().any(|name| keyword(metadata, name).is_some()) {
        return Ok(None);
    }
    let method = match keyword(metadata, "NCUnmixMethod") {
        None => SpectralMethod::Absent,
        Some("SpectralUnmix_LS" | "2") => SpectralMethod::Ls,
        Some("SpectralUnmix_Hi-Fi LS" | "SpectralUnmix_WLS" | "SpectralUnmix" | "1" | "3") => {
            SpectralMethod::EventWeightedLs
        }
        Some("CompensationMatrix" | "0") => SpectralMethod::OrdinaryDye,
        Some(other) => SpectralMethod::Unknown(other.into()),
    };
    Ok(Some(SpectralImportMetadata {
        method,
        only_unmixed: keyword(metadata, "NCUnmixed").map(boolean).transpose()?,
        fluorochromes_info: keyword(metadata, "NCFluorochromesInfo")
            .map(parse_fluor_info)
            .transpose()?,
        fluorochromes: keyword(metadata, "NCFluorochromes")
            .map(parse_fluorochromes)
            .transpose()?,
        spectra_info: keyword(metadata, "NCSpectraInfo")
            .map(parse_spectra_info)
            .transpose()?,
        spectra: keyword(metadata, "NCSpectra")
            .map(parse_spectra)
            .transpose()?,
        residual: keyword(metadata, "NCSpilloverForDyeUnmixed")
            .map(parse_residual)
            .transpose()?,
        source_keywords: metadata.clone(),
    }))
}

fn keyword<'a>(metadata: &'a BTreeMap<String, String>, name: &str) -> Option<&'a str> {
    [format!("${name}"), format!("#{name}"), name.into()]
        .iter()
        .find_map(|key| metadata.get(key).map(String::as_str))
}

fn boolean(value: &str) -> Result<bool, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(format!("Invalid spectral boolean: {value}")),
    }
}

fn number(value: &str) -> Result<f64, String> {
    let value = value
        .trim()
        .parse::<f64>()
        .map_err(|_| "Invalid spectral numeric value")?;
    if value.is_finite() {
        Ok(value)
    } else {
        Err("Non-finite spectral numeric value".into())
    }
}

fn count(value: &str, limit: usize) -> Result<usize, String> {
    let value = value
        .trim()
        .parse::<usize>()
        .map_err(|_| "Invalid spectral count")?;
    if value <= limit {
        Ok(value)
    } else {
        Err("Spectral count exceeds decoder limits".into())
    }
}

fn unique(names: &[String]) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    if names
        .iter()
        .any(|name| name.is_empty() || !seen.insert(name))
    {
        Err("Empty or duplicate spectral identifier".into())
    } else {
        Ok(())
    }
}

struct Lines<'a> {
    lines: Vec<&'a str>,
    next: usize,
}
impl<'a> Lines<'a> {
    fn new(value: &'a str) -> Result<Self, String> {
        if value.len() > MAX_BYTES {
            return Err("Spectral block exceeds decoder limits".into());
        }
        // The vendor wire uses CRLF. Reject lone LF rather than silently changing grammar.
        if value.replace("\r\n", "").contains(['\r', '\n']) {
            return Err("Spectral table requires CRLF line separators".into());
        }
        let mut lines: Vec<_> = value.split("\r\n").collect();
        if lines.last() == Some(&"") {
            lines.pop();
        }
        if lines.len() > MAX_ITEMS * 8 {
            return Err("Too many spectral table lines".into());
        }
        Ok(Self { lines, next: 0 })
    }
    fn row(&mut self) -> Result<Vec<&'a str>, String> {
        let line = self
            .lines
            .get(self.next)
            .ok_or("Truncated spectral table")?;
        self.next += 1;
        let row: Vec<_> = line.split(',').collect();
        if row.len() > MAX_ITEMS * 3 {
            return Err("Too many spectral table columns".into());
        }
        Ok(row)
    }
    fn peek_name(&self) -> Option<&str> {
        self.lines
            .get(self.next)
            .map(|line| line.split(',').next().unwrap_or(""))
    }
    fn finished(&self) -> Result<(), String> {
        if self.next == self.lines.len() {
            Ok(())
        } else {
            Err("Unexpected trailing spectral table rows".into())
        }
    }
    fn named(&mut self, name: &str) -> Result<Vec<&'a str>, String> {
        let row = self.row()?;
        if row.first() != Some(&name) {
            return Err(format!("Expected spectral row {name}"));
        }
        Ok(row)
    }
    fn optional_bool(&mut self, name: &str) -> Result<Option<bool>, String> {
        if self.peek_name() != Some(name) {
            return Ok(None);
        }
        let row = self.named(name)?;
        exact(&row, 2)?;
        Ok(Some(boolean(row[1])?))
    }
}

fn exact(row: &[&str], len: usize) -> Result<(), String> {
    if row.len() == len {
        Ok(())
    } else {
        Err("Spectral row dimension mismatch".into())
    }
}
fn cell<'a>(row: &'a [&str], index: usize) -> Result<&'a str, String> {
    row.get(index)
        .copied()
        .ok_or_else(|| "Truncated spectral row".into())
}
fn strings(row: &[&str]) -> Vec<String> {
    row.iter().map(|s| (*s).into()).collect()
}
fn bool_field(fields: &BTreeMap<String, String>, key: &str) -> Result<Option<bool>, String> {
    fields.get(key).map(|v| boolean(v)).transpose()
}
fn field(fields: &BTreeMap<String, String>, key: &str) -> Option<String> {
    fields.get(key).cloned()
}
fn required(fields: &BTreeMap<String, String>, key: &str) -> Result<String, String> {
    fields
        .get(key)
        .filter(|v| !v.is_empty())
        .cloned()
        .ok_or_else(|| format!("Missing spectral identity field {key}"))
}
fn row_fields(columns: &[String], row: &[&str]) -> Result<BTreeMap<String, String>, String> {
    exact(row, columns.len())?;
    Ok(columns
        .iter()
        .cloned()
        .zip(row.iter().map(|v| (*v).into()))
        .collect())
}

fn parse_fluor_info(value: &str) -> Result<FluorochromesInfo, String> {
    let mut lines = Lines::new(value)?;
    let row = lines.named("Unstained")?;
    let n = count(cell(&row, 1)?, MAX_ITEMS)?;
    if n == 0 {
        exact(&row, 2)?;
        lines.finished()?;
        return Ok(FluorochromesInfo {
            unstain_names: vec![],
            active_unstain_name: None,
        });
    }
    exact(&row, n + 4)?;
    if row[2] != "1" || row[3] != "UnstainName" {
        return Err("Invalid fluorochrome unstain header".into());
    }
    let names = strings(&row[4..]);
    unique(&names)?;
    let active = lines.named("ActiveUnstainName")?;
    exact(&active, 2)?;
    lines.finished()?;
    Ok(FluorochromesInfo {
        unstain_names: names,
        active_unstain_name: Some(active[1].into()),
    })
}

fn parse_fluorochromes(value: &str) -> Result<FluorochromesTable, String> {
    let mut lines = Lines::new(value)?;
    let dims = lines.row()?;
    exact(&dims, 2)?;
    let n = count(dims[0], MAX_ITEMS)?;
    let width = count(dims[1], MAX_ITEMS)?;
    if n.saturating_mul(width) > MAX_CELLS {
        return Err("Fluorochrome table exceeds cell limit".into());
    }
    let mut header = lines.row()?;
    // Writer emits a final comma when there are no virtual filters.
    if header.len() == width + 1 && header.last() == Some(&"") {
        header.pop();
    }
    exact(&header, width)?;
    let columns = strings(&header);
    unique(&columns)?;
    let mut rows = Vec::with_capacity(n);
    for _ in 0..n {
        let mut row = lines.row()?;
        if row.len() == width + 1 && row.last() == Some(&"") {
            row.pop();
        }
        let fields = row_fields(&columns, &row)?;
        rows.push(Fluorochrome {
            name: required(&fields, "Name")?,
            display_name: field(&fields, "DisPlayName"),
            marker: field(&fields, "Marker"),
            is_auto_fluor: bool_field(&fields, "IsAutoFluor")?,
            unstain_name: field(&fields, "UnstainName"),
            is_disabled: bool_field(&fields, "IsDisable")?,
            emission_channel: field(&fields, "EmissionChannel"),
            fields,
        });
    }
    unique(&rows.iter().map(|r| r.name.clone()).collect::<Vec<_>>())?;
    lines.finished()?;
    Ok(FluorochromesTable {
        declared_columns: width,
        columns,
        rows,
    })
}

fn dictionary(
    lines: &mut Lines<'_>,
    name: &str,
    zero_is_null: bool,
) -> Result<Option<BTreeMap<String, f64>>, String> {
    let row = lines.named(name)?;
    exact(&row, 2)?;
    if row[1].is_empty() {
        return Ok(None);
    }
    let n = count(row[1], MAX_ITEMS)?;
    if n == 0 && zero_is_null {
        return Ok(None);
    }
    let mut keys = lines.row()?;
    let mut values = lines.row()?;
    if n == 0 && keys == [""] && values == [""] {
        keys.clear();
        values.clear();
    }
    exact(&keys, n)?;
    exact(&values, n)?;
    unique(&strings(&keys))?;
    keys.into_iter()
        .zip(values)
        .map(|(k, v)| Ok((k.into(), number(v)?)))
        .collect::<Result<BTreeMap<_, _>, String>>()
        .map(Some)
}

fn parse_spectra_info(value: &str) -> Result<SpectraInfo, String> {
    let mut lines = Lines::new(value)?;
    let header = lines.named("Unstains")?;
    let n = count(cell(&header, 1)?, MAX_ITEMS)?;
    let mut controls = BTreeMap::new();
    if n == 0 {
        exact(&header, 2)?;
    } else {
        exact(&header, 5)?;
        if header[2] != "2" {
            return Err("Invalid unstain table width".into());
        }
        for _ in 0..n {
            let row = lines.row()?;
            exact(&row, 2)?;
            if row[0].is_empty() || controls.insert(row[0].into(), row[1].into()).is_some() {
                return Err("Invalid duplicate unstain name".into());
            }
        }
    }
    let active = lines.named("ActiveUnstainName")?;
    exact(&active, 2)?;
    let is_linear_gain = lines.optional_bool("IsLinearGain")?;
    let is_origin_gain_custom = lines.optional_bool("IsOriginGainCustom")?;
    let normalize_to_data_peak = lines.optional_bool("FlagSpectraNormalToDataPeak")?;
    let origin_channel_gains = dictionary(&mut lines, "OriginChannelGains", false)?;
    let channel_gains = dictionary(&mut lines, "ChannelGains", false)?;
    let disabled = lines.named("DisableDyes")?;
    let n = count(cell(&disabled, 1)?, MAX_ITEMS)?;
    exact(&disabled, n + 2)?;
    let disabled_dyes = strings(&disabled[2..]);
    unique(&disabled_dyes)?;
    let laser_powers = if lines.peek_name() == Some("LaserPowers") {
        dictionary(&mut lines, "LaserPowers", false)?
    } else {
        None
    };
    let laser_power_percentages = if lines.peek_name() == Some("LaserPowerPercentages") {
        dictionary(&mut lines, "LaserPowerPercentages", false)?
    } else {
        None
    };
    lines.finished()?;
    Ok(SpectraInfo {
        unstain_control_types: controls,
        active_unstain_name: active[1].into(),
        is_linear_gain,
        is_origin_gain_custom,
        effective_is_origin_gain_custom: origin_channel_gains.is_some()
            && is_origin_gain_custom.unwrap_or(false),
        normalize_to_data_peak,
        origin_channel_gains,
        channel_gains,
        disabled_dyes,
        laser_powers,
        laser_power_percentages,
    })
}

fn parse_spectra(value: &str) -> Result<Spectra, String> {
    let mut lines = Lines::new(value)?;
    let height = pulse(&mut lines, "Height")?;
    let area = pulse(&mut lines, "Area")?;
    lines.finished()?;
    Ok(Spectra { height, area })
}

fn pulse(lines: &mut Lines<'_>, pulse: &str) -> Result<PulseSpectra, String> {
    let row = lines.named(&format!("{pulse} Channels"))?;
    let n = count(cell(&row, 1)?, MAX_ITEMS)?;
    let channels = if n == 0 && row.len() == 3 && row[2].is_empty() {
        vec![]
    } else {
        exact(&row, n + 2)?;
        strings(&row[2..])
    };
    unique(&channels)?;
    let qc_name = format!("{pulse}ChannelParaQcGainCoefs");
    let qc_gain_coefficients = if lines.peek_name() == Some(&qc_name) {
        dictionary(lines, &qc_name, true)?
    } else {
        None
    };
    let (spectra, channel_parameters) =
        spectrum_table(lines, &format!("{pulse} Spectra"), channels.len(), false)?;
    let (background, background_parameters) =
        spectrum_table(lines, &format!("{pulse} Background"), channels.len(), true)?;
    if !background.rows.is_empty() && background_parameters != channel_parameters {
        return Err("Spectral background parameter order differs from spectra".into());
    }
    Ok(PulseSpectra {
        channels,
        channel_parameters,
        qc_gain_coefficients,
        spectra,
        background,
    })
}

fn spectrum_table(
    lines: &mut Lines<'_>,
    name: &str,
    channel_count: usize,
    background: bool,
) -> Result<(SpectrumTable, Vec<String>), String> {
    let dims = lines.named(name)?;
    exact(&dims, 4)?;
    let n = count(dims[1], MAX_ITEMS)?;
    let width = count(dims[2], MAX_ITEMS * 3)?;
    let meta = count(dims[3], MAX_ITEMS)?;
    if background && n == 0 {
        return Ok((
            SpectrumTable {
                declared_columns: width,
                metadata_columns: meta,
                columns: vec![],
                rows: vec![],
            },
            vec![],
        ));
    }
    let header = lines.row()?;
    if header.len() < meta || n.saturating_mul(header.len()) > MAX_CELLS {
        return Err("Invalid or oversized spectral table dimensions".into());
    }
    let columns = strings(&header);
    unique(&columns)?;
    let numeric = columns.len() - meta;
    if numeric < channel_count {
        return Err("Spectral table is shorter than channel domain".into());
    }
    let mut spectrum_count = numeric - channel_count;
    // Historical wire can omit origin-gain cells and have exactly one numeric channel block.
    if spectrum_count == 0 {
        spectrum_count = numeric;
    }
    for identity in if background {
        ["BgName", "BgParaName"]
    } else {
        ["Dye", "DyePara"]
    } {
        if !columns[..meta].iter().any(|name| name == identity) {
            return Err(format!(
                "Missing spectral metadata identity column {identity}"
            ));
        }
    }
    let parameters = columns[meta..meta + spectrum_count].to_vec();
    let gain_names = &columns[meta + spectrum_count..];
    let mut rows = Vec::with_capacity(n);
    for _ in 0..n {
        let raw = lines.row()?;
        let fields = row_fields(&columns, &raw)?;
        // Diagnose non-finite cells even when another empty cell nulls the vector.
        for value in raw[meta..].iter().filter(|value| !value.is_empty()) {
            number(value)?;
        }
        let values = &raw[meta..meta + spectrum_count];
        let spectrum = if values.iter().any(|v| v.is_empty()) {
            None
        } else {
            Some(
                values
                    .iter()
                    .map(|v| number(v))
                    .collect::<Result<Vec<_>, _>>()?,
            )
        };
        let gain_values = &raw[meta + spectrum_count..];
        let origin_channel_gains =
            if gain_names.is_empty() || gain_values.iter().any(|v| v.is_empty()) {
                None
            } else {
                Some(
                    gain_names
                        .iter()
                        .cloned()
                        .zip(gain_values.iter())
                        .map(|(k, v)| Ok((k, number(v)?)))
                        .collect::<Result<BTreeMap<_, _>, String>>()?,
                )
            };
        rows.push(SpectrumRow {
            name: required(&fields, if background { "BgName" } else { "Dye" })?,
            parameter: required(&fields, if background { "BgParaName" } else { "DyePara" })?,
            display_name: field(&fields, "DyeDisplayName"),
            emission_channel: field(&fields, "EmissionChannel"),
            normalize_channel: field(&fields, "NormalizeChannel"),
            is_auto_fluor: bool_field(&fields, "IsAutoFluor")?,
            unstain_name: field(&fields, "UnstainName"),
            acquisition_time: field(&fields, "AcquisitionTime"),
            control_type: field(&fields, "ControlType"),
            is_origin_gain_custom: bool_field(&fields, "IsOriginGainCustom")?,
            effective_is_origin_gain_custom: !gain_values.iter().any(|v| v.is_empty())
                && bool_field(&fields, "IsOriginGainCustom")?.unwrap_or(false),
            cytometer_serial: field(&fields, "CytometerSN"),
            use_qc_gain_coefficient: bool_field(&fields, "FlagUseQcGcGainCoef")?,
            spectrum,
            origin_channel_gains,
            fields,
        });
    }
    unique(&rows.iter().map(|r| r.parameter.clone()).collect::<Vec<_>>())?;
    Ok((
        SpectrumTable {
            declared_columns: width,
            metadata_columns: meta,
            columns,
            rows,
        },
        parameters,
    ))
}

fn parse_residual(value: &str) -> Result<ResidualMatrix, String> {
    if value.len() > MAX_BYTES {
        return Err("Residual matrix exceeds decoder limits".into());
    }
    let mut tokens: Vec<_> = value.split(',').collect();
    let n = count(tokens.first().copied().unwrap_or(""), MAX_RESIDUAL)?;
    let expected = 1 + n + n * n;
    if tokens.len() == expected + 1 && tokens.last() == Some(&"") {
        tokens.pop();
    }
    exact(&tokens, expected)?;
    let parameters = strings(&tokens[1..1 + n]);
    unique(&parameters)?;
    let mut negative_inverse = vec![vec![0.0; n]; n];
    for source in 0..n {
        for (receiver, row) in negative_inverse.iter_mut().enumerate() {
            row[source] = number(tokens[1 + n + source * n + receiver])?;
        }
    }
    let spillover = if n == 0 {
        vec![]
    } else {
        let matrix = DMatrix::from_fn(n, n, |r, c| negative_inverse[r][c]);
        let inverse = matrix
            .clone()
            .try_inverse()
            .ok_or("Singular spectral residual matrix")?;
        if inverse.iter().any(|v| !v.is_finite()) {
            return Err("Non-finite residual matrix inverse".into());
        }
        let error = (&matrix * &inverse - DMatrix::identity(n, n)).amax();
        if !error.is_finite() || error > 1e-8 {
            return Err("Unstable spectral residual matrix inverse".into());
        }
        (0..n)
            .map(|r| (0..n).map(|c| -inverse[(r, c)]).collect())
            .collect()
    };
    Ok(ResidualMatrix {
        parameters,
        negative_inverse,
        spillover,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn residual_is_negative_inverse_and_column_major() {
        let parsed = parse_residual("2,D1-A,D2-A,-1,0.25,0.5,-1,").unwrap();
        assert_eq!(
            parsed.negative_inverse,
            vec![vec![-1., 0.5], vec![0.25, -1.]]
        );
        assert!((parsed.spillover[0][1] - 4.0 / 7.0).abs() < 1e-12);
        assert!((parsed.spillover[1][0] - 2.0 / 7.0).abs() < 1e-12);
        assert!(parse_residual("0,").unwrap().parameters.is_empty());
    }
    #[test]
    fn historical_absent_gain_block_retains_custom_flag() {
        let value =
            "Height Spectra,1,4,3\r\nDye,DyePara,IsOriginGainCustom,BL1-H\r\nD1,D1-H,True,1";
        let mut lines = Lines::new(value).unwrap();
        let (table, _) = spectrum_table(&mut lines, "Height Spectra", 1, false).unwrap();
        let row = &table.rows[0];
        assert!(row.origin_channel_gains.is_none());
        assert_eq!(row.is_origin_gain_custom, Some(true));
        assert!(row.effective_is_origin_gain_custom);
    }

    #[test]
    fn malformed_residual_is_rejected() {
        for text in [
            "-1",
            "257",
            "2,A,A,-1,0,0,-1",
            "1,A,NaN",
            "2,A,B,1,1,1,1",
            "0,,",
            "1,A,-1,extra",
        ] {
            assert!(parse_residual(text).is_err(), "{text}");
        }
    }
    #[test]
    fn missing_unknown_and_only_unmixed_remain_distinct() {
        assert!(decode(&BTreeMap::new()).unwrap().is_none());
        let keywords = BTreeMap::from([
            ("#NCUnmixMethod".into(), "other".into()),
            ("#NCUnmixed".into(), "True".into()),
        ]);
        let model = decode(&keywords).unwrap().unwrap();
        assert_eq!(model.method, SpectralMethod::Unknown("other".into()));
        assert_eq!(model.only_unmixed, Some(true));
        assert!(model.spectra.is_none());
        assert_eq!(model.source_keywords, keywords);
    }
}
