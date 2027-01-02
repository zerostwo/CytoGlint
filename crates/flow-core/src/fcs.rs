//! Independent list-mode FCS codec. Event values remain in their source units.
pub use crate::model::synthetic_demo;
use crate::model::{Channel, Dataset, MAX_CHANNELS, MAX_VALUES};
use std::collections::BTreeMap;

fn number(s: &str, key: &str) -> Result<usize, String> {
    s.trim()
        .parse()
        .map_err(|_| format!("Invalid nonnegative integer in {key}"))
}
pub(crate) fn get<'a>(m: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
    m.iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
}
pub(crate) fn required<'a>(m: &'a BTreeMap<String, String>, key: &str) -> Result<&'a str, String> {
    get(m, key).ok_or_else(|| format!("Missing FCS keyword {key}"))
}
fn integer(m: &BTreeMap<String, String>, key: &str) -> Result<usize, String> {
    number(required(m, key)?, key)
}
pub(crate) fn header_offset(bytes: &[u8], start: usize) -> Result<usize, String> {
    let s = std::str::from_utf8(&bytes[start..start + 8])
        .map_err(|_| "Non-ASCII FCS header".to_string())?;
    if s.trim().is_empty() {
        Ok(0)
    } else {
        number(s, "HEADER offset")
    }
}

pub(crate) fn parse_text(bytes: &[u8]) -> Result<BTreeMap<String, String>, String> {
    let delimiter = *bytes.first().ok_or("Empty TEXT segment")?;
    if !delimiter.is_ascii() || delimiter == 0 {
        return Err("TEXT delimiter must be a nonzero ASCII byte".into());
    }
    let mut fields = Vec::new();
    let mut field = Vec::new();
    let mut i = 1;
    while i < bytes.len() {
        if bytes[i] == delimiter {
            if i + 1 < bytes.len() && bytes[i + 1] == delimiter {
                field.push(delimiter);
                i += 2;
            } else {
                fields.push(
                    String::from_utf8(std::mem::take(&mut field))
                        .map_err(|_| "Only ASCII/UTF-8 TEXT is supported".to_string())?,
                );
                i += 1;
            }
        } else {
            field.push(bytes[i]);
            i += 1;
        }
    }
    if !field.is_empty() || fields.len() % 2 != 0 || fields.is_empty() {
        return Err("TEXT must contain terminated keyword/value pairs".into());
    }
    let mut map = BTreeMap::new();
    for pair in fields.chunks_exact(2) {
        if pair[0].is_empty() || pair[1].is_empty() {
            return Err("Empty TEXT keyword/value is unsupported".into());
        }
        if get(&map, &pair[0]).is_some() {
            return Err(format!("Duplicate TEXT keyword {}", pair[0]));
        }
        map.insert(pair[0].clone(), pair[1].clone());
    }
    Ok(map)
}

pub fn parse_fcs(bytes: &[u8], name: &str) -> Result<Dataset, String> {
    if bytes.len() < 58 {
        return Err("FCS header is truncated".into());
    }
    if !matches!(&bytes[..6], b"FCS2.0" | b"FCS3.0" | b"FCS3.1") {
        return Err("Expected FCS2.0, FCS3.0 or FCS3.1".into());
    }
    let text_start = header_offset(bytes, 10)?;
    let text_end = header_offset(bytes, 18)?;
    if text_start < 58
        || text_end < text_start
        || text_end >= bytes.len()
        || text_end - text_start > 16 * 1024 * 1024
    {
        return Err("Invalid or oversized TEXT offsets".into());
    }
    let metadata = parse_text(&bytes[text_start..=text_end])?;
    if get(&metadata, "$MODE") != Some("L") {
        return Err("Only list mode ($MODE=L) is supported".into());
    }
    if let Some(next) = get(&metadata, "$NEXTDATA") {
        if number(next, "$NEXTDATA")? != 0 {
            return Err("Multiple FCS datasets are unsupported".into());
        }
    }
    if let Some(offset) = get(&metadata, "$BEGINSTEXT") {
        if number(offset, "$BEGINSTEXT")? != 0 {
            return Err("Supplemental TEXT is unsupported".into());
        }
    }
    if get(&metadata, "$UNICODE").is_some() {
        return Err("Legacy $UNICODE codepages are unsupported; use UTF-8 FCS3.1".into());
    }
    let n = integer(&metadata, "$PAR")?;
    let events = integer(&metadata, "$TOT")?;
    if n == 0 || n > MAX_CHANNELS || events.checked_mul(n).is_none_or(|v| v > MAX_VALUES) {
        return Err(format!(
            "Dataset exceeds limits ({MAX_CHANNELS} channels, {MAX_VALUES} values)"
        ));
    }
    let datatype = required(&metadata, "$DATATYPE")?;
    if !matches!(datatype, "F" | "D" | "I") {
        return Err(format!("Unsupported $DATATYPE={datatype}"));
    }
    let byte_order = required(&metadata, "$BYTEORD")?.replace(' ', "");
    let little = match byte_order.as_str() {
        "1" | "1,2" | "1,2,3,4" | "1,2,3,4,5,6,7,8" => true,
        "2,1" | "4,3,2,1" | "8,7,6,5,4,3,2,1" => false,
        _ => return Err("Unsupported $BYTEORD permutation".into()),
    };
    let mut channels = Vec::with_capacity(n);
    let mut widths = Vec::with_capacity(n);
    let mut masks = Vec::with_capacity(n);
    for p in 1..=n {
        if let Some(t) = get(&metadata, &format!("$P{p}DATATYPE")) {
            if t != datatype {
                return Err("Per-channel datatype overrides are unsupported".into());
            }
        }
        let bits = integer(&metadata, &format!("$P{p}B"))?;
        if !matches!(
            (datatype, bits),
            ("F", 32) | ("D", 64) | ("I", 8 | 16 | 24 | 32)
        ) {
            return Err(format!("Unsupported {datatype} channel width {bits}; packed integers and I64 are unsupported"));
        }
        let range: f64 = required(&metadata, &format!("$P{p}R"))?
            .parse()
            .map_err(|_| "Invalid parameter range".to_string())?;
        if !range.is_finite() || range <= 0.0 {
            return Err("Parameter range must be positive and finite".into());
        }
        let mask = if datatype == "I" {
            if range.fract() != 0.0 || range > 2.0_f64.powi(bits as i32) {
                return Err(
                    "Integer parameter range exceeds storage width or is fractional".into(),
                );
            }
            let significant = range.log2().ceil() as u32;
            if significant == 32 {
                u32::MAX
            } else {
                (1_u32 << significant) - 1
            }
        } else {
            u32::MAX
        };
        masks.push(mask);
        widths.push(bits / 8);
        channels.push(Channel {
            name: required(&metadata, &format!("$P{p}N"))?.into(),
            label: get(&metadata, &format!("$P{p}S")).unwrap_or("").into(),
            range,
        });
    }
    let data_start = resolve_offset(bytes, 26, &metadata, "$BEGINDATA")?;
    let data_end = resolve_offset(bytes, 34, &metadata, "$ENDDATA")?;
    let row_bytes: usize = widths.iter().sum();
    let needed = events.checked_mul(row_bytes).ok_or("DATA size overflow")?;
    if needed > 0 {
        if data_start <= text_end
            || data_end < data_start
            || data_end >= bytes.len()
            || data_end - data_start + 1 < needed
        {
            return Err("Invalid, overlapping or truncated DATA segment".into());
        }
    } else if !((data_start == 0 && data_end == 0)
        || (data_start > text_end
            && data_start <= bytes.len()
            && data_end.checked_add(1) == Some(data_start)))
    {
        return Err("Invalid empty DATA offsets".into());
    }
    let mut columns: Vec<Vec<f32>> = (0..n).map(|_| Vec::with_capacity(events)).collect();
    if datatype == "F" {
        // A validated F32 row has exactly one four-byte word per channel.
        // Deinterleave cache-sized tiles into contiguous output runs. Keep
        // the bit pattern of signed zero, subnormals and non-finite values.
        let tile = (32 * 1024 / row_bytes).max(1) * row_bytes;
        for block in bytes[data_start..data_start + needed].chunks(tile) {
            let (words, _) = block.as_chunks::<4>();
            for (channel, column) in columns.iter_mut().enumerate() {
                let values = words[channel..].iter().step_by(n).copied();
                if little {
                    column.extend(values.map(f32::from_le_bytes));
                } else {
                    column.extend(values.map(f32::from_be_bytes));
                }
            }
        }
    } else {
        let mut at = data_start;
        for _ in 0..events {
            for p in 0..n {
                let width = widths[p];
                let slice = &bytes[at..at + width];
                let value = match datatype {
                    "D" => {
                        let a = slice.try_into().unwrap();
                        let x = if little {
                            f64::from_le_bytes(a)
                        } else {
                            f64::from_be_bytes(a)
                        };
                        let converted = x as f32;
                        if x.is_finite() && !converted.is_finite() {
                            return Err("D64 value exceeds f32 storage range".into());
                        }
                        converted
                    }
                    _ => {
                        let mut v = 0_u32;
                        for (i, byte) in slice.iter().enumerate() {
                            let shift = if little { i * 8 } else { (width - 1 - i) * 8 };
                            v |= (*byte as u32) << shift;
                        }
                        (v & masks[p]) as f32
                    }
                };
                columns[p].push(value);
                at += width;
            }
        }
    }
    let dataset = Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels,
        columns,
        metadata,
    };
    dataset.validate()?;
    Ok(dataset)
}

fn resolve_offset(
    bytes: &[u8],
    position: usize,
    metadata: &BTreeMap<String, String>,
    key: &str,
) -> Result<usize, String> {
    let header = header_offset(bytes, position)?;
    let text = get(metadata, key).map(|s| number(s, key)).transpose()?;
    if header != 0 {
        if text.is_some_and(|t| t != 0 && t != header) {
            return Err(format!("HEADER/TEXT disagreement for {key}"));
        }
        Ok(header)
    } else {
        Ok(text.unwrap_or(0))
    }
}

pub(crate) fn selection_count(
    dataset: &Dataset,
    selection: Option<&[bool]>,
) -> Result<usize, String> {
    dataset.validate()?;
    dataset.require_channels(&(0..dataset.channels.len()).collect::<Vec<_>>())?;
    match selection {
        Some(mask) if mask.len() != dataset.events() => {
            Err("Selection length differs from event count".into())
        }
        Some(mask) => Ok(mask.iter().filter(|&&b| b).count()),
        None => Ok(dataset.events()),
    }
}

/// Writes current final dye values from a pre-unmixed input without carrying an
/// executable residual or reference model into the new file. This is distinct
/// from vendor pre-residual export and from immutable raw source export.
/// The caller must select this path only for a reconstructed only-unmixed basis.
pub fn write_current_fcs(dataset: &Dataset, selection: Option<&[bool]>) -> Result<Vec<u8>, String> {
    write_final_spectral_fcs(dataset, selection, true)
}

/// Current detector-plus-dye view, with all executable source models removed.
/// The immutable source exporter is the path for replayable import metadata.
pub fn write_current_spectral_fcs(
    dataset: &Dataset,
    selection: Option<&[bool]>,
) -> Result<Vec<u8>, String> {
    write_final_spectral_fcs(dataset, selection, false)
}

fn write_final_spectral_fcs(
    dataset: &Dataset,
    selection: Option<&[bool]>,
    dye_only: bool,
) -> Result<Vec<u8>, String> {
    let output_metadata = final_metadata(dataset, dye_only);
    write_fcs_with_metadata(dataset, selection, &output_metadata, None)
}

pub(crate) fn final_metadata(dataset: &Dataset, dye_only: bool) -> BTreeMap<String, String> {
    // Metadata-only copy: exporting must not duplicate large event arrays.
    let mut output_metadata = dataset.metadata.clone();
    output_metadata.retain(|key, _| {
        let normalized = crate::fcs_compensation::normalized_key(key);
        let indexed_dfc = normalized
            .strip_prefix("DFC")
            .and_then(|s| s.split_once("TO"))
            .is_some_and(|(source, target)| {
                [source, target]
                    .iter()
                    .all(|v| !v.is_empty() && v.bytes().all(|c| c.is_ascii_digit()))
            });
        !indexed_dfc
            && !normalized.starts_with("NCUNMIX")
            && !normalized.starts_with("NCCHANNEL")
            && !normalized.starts_with("NCPOSTGAIN")
            && !(normalized.starts_with("NCP") && normalized.ends_with("SCALE"))
            && !crate::fcs_compensation::indexed(&normalized, "P", "G")
            && !matches!(
                normalized.as_str(),
                "SPILLOVER"
                    | "SPILL"
                    | "COMP"
                    | "DFC"
                    | "NCFLUOROCHROMES"
                    | "NCFLUOROCHROMESINFO"
                    | "NCREFERENCESPECTRA"
                    | "NCSPECTRAINFO"
                    | "NCSPECTRA"
                    | "NCSPILLOVERFORDYEINFO"
                    | "NCSPILLOVERFORDYE"
                    | "NCSPILLOVERFORDYEUNMIXED"
                    | "NCRESIDUALSPILLOVER"
                    | "NCSPECTRALMATRIX"
                    | "SPECTRALMATRIX"
                    | "UNMIXINGMATRIX"
                    | "FLOWFORGE_PROCESSING"
                    | "FLOWFORGE_INPUT_STAGE"
            )
    });
    // Keep dye-only capability restrictions on reimport. This flag does not
    // authorize a pre-residual import: processing/stage markers distinguish it.
    if dye_only {
        output_metadata.insert("#NCUnmixed".into(), "True".into());
    }
    output_metadata.insert(
        "FLOWFORGE_INPUT_STAGE".into(),
        if dye_only {
            "final_dye_values"
        } else {
            "final_detector_and_dye_values"
        }
        .into(),
    );
    output_metadata.insert(
        "FLOWFORGE_PROCESSING".into(),
        if dye_only {
            "Final dye values; residual already applied; detector observations unavailable"
        } else {
            "Final detector and dye values; spectral processing already applied"
        }
        .into(),
    );
    for p in 1..=dataset.channels.len() {
        output_metadata.insert(format!("$P{p}G"), "1".into());
    }
    output_metadata
}

/// Writes source-valued floating point events, with no gain/log/time conversion.
pub fn write_fcs(dataset: &Dataset, selection: Option<&[bool]>) -> Result<Vec<u8>, String> {
    write_fcs_with_metadata(dataset, selection, &dataset.metadata, None)
}

pub(crate) fn write_fcs_with_metadata(
    dataset: &Dataset,
    selection: Option<&[bool]>,
    source_metadata: &BTreeMap<String, String>,
    gains: Option<&[f64]>,
) -> Result<Vec<u8>, String> {
    write_configured(
        dataset,
        selection,
        source_metadata,
        gains,
        &Default::default(),
    )
}

#[derive(Default)]
pub(crate) struct Output {
    pub legacy: bool,
    pub aliases: bool,
    pub bounds: Vec<Option<[f64; 2]>>,
    pub additions: Vec<(String, String)>,
}

/// A source-valued FCS 3.1 stream. The carrier length is available before
/// writing its bytes so the hosted review protocol need not buffer a second
/// copy of all events in the native process.
pub struct FcsStream<'a> {
    dataset: &'a Dataset,
    header: Vec<u8>,
    data_len: usize,
}

impl<'a> FcsStream<'a> {
    pub fn new(dataset: &'a Dataset) -> Result<Self, String> {
        let (header, data_len) =
            encode_header(dataset, None, &dataset.metadata, None, &Output::default())?;
        Ok(Self {
            dataset,
            header,
            data_len,
        })
    }

    pub fn encoded_len(&self) -> usize {
        self.header.len() + self.data_len
    }

    pub fn write_to(&self, mut sink: impl std::io::Write) -> std::io::Result<()> {
        sink.write_all(&self.header)?;
        let stride = self.dataset.columns.len();
        let rows = (32 * 1024 / (stride * 4)).max(1);
        let mut block = vec![[0u8; 4]; rows * stride];
        for start in (0..self.dataset.events()).step_by(rows) {
            let end = (start + rows).min(self.dataset.events());
            let tile = &mut block[..(end - start) * stride];
            for (index, column) in self.dataset.columns.iter().enumerate() {
                let words = tile[index..].iter_mut().step_by(stride);
                for (word, value) in words.zip(&column[start..end]) {
                    *word = value.to_le_bytes();
                }
            }
            sink.write_all(tile.as_flattened())?;
        }
        Ok(())
    }
}

fn encode_header(
    dataset: &Dataset,
    selection: Option<&[bool]>,
    source_metadata: &BTreeMap<String, String>,
    gains: Option<&[f64]>,
    options: &Output,
) -> Result<(Vec<u8>, usize), String> {
    let count = selection_count(dataset, selection)?;
    // DATA stays in raw source units. Declaring a logarithmically amplified
    // channel as linear floating-point would silently change its physical
    // interpretation in downstream FCS readers. Do not erase that contract.
    for p in 1..=dataset.channels.len() {
        let key = format!("$P{p}E");
        if let Some(value) = get(source_metadata, &key) {
            let amplification = value
                .split(',')
                .map(|part| part.trim().parse::<f64>())
                .collect::<Result<Vec<_>, _>>();
            let linear = amplification.is_ok_and(|parts| {
                parts.len() == 2 && parts.iter().all(|v| v.is_finite() && *v == 0.0)
            });
            if !linear {
                return Err(format!(
                    "Cannot export FCS: {key}={value:?} is nonzero or invalid; raw source values have not been linearized. Export raw CSV or a FlowForge project instead."
                ));
            }
        }
    }
    // Regenerate storage metadata. Preserve descriptive/instrument/spillover keywords.
    let mut metadata = BTreeMap::new();
    for (key, value) in source_metadata {
        let upper = key.to_ascii_uppercase();
        let structural = [
            "$PAR",
            "$TOT",
            "$MODE",
            "$DATATYPE",
            "$BYTEORD",
            "$BEGINDATA",
            "$ENDDATA",
            "$BEGINANALYSIS",
            "$ENDANALYSIS",
            "$BEGINSTEXT",
            "$ENDSTEXT",
            "$NEXTDATA",
            "$UNICODE",
        ];
        let parameter = upper
            .strip_prefix("$P")
            .is_some_and(|s| s.chars().next().is_some_and(|c| c.is_ascii_digit()));
        // Vendor event locations/counts and checksums cannot describe the rewritten DATA.
        let vendor_storage = upper.starts_with("$NCFILTERED")
            || crate::editable_wire::reserved(key)
            || upper.contains("BEGINDATA")
            || upper.contains("ENDDATA")
            || upper.contains("CHECKSUM")
            || upper == "$CRC";
        if !structural.contains(&upper.as_str())
            && !parameter
            && !vendor_storage
            && !key.is_empty()
            && !value.is_empty()
        {
            if get(&metadata, key).is_some() {
                return Err("Case-insensitive duplicate metadata key".into());
            }
            metadata.insert(key.clone(), value.clone());
        }
    }
    for (key, value) in [
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$NEXTDATA", "0"),
        ("$BEGINANALYSIS", "0"),
        ("$ENDANALYSIS", "0"),
        ("$BEGINSTEXT", "0"),
        ("$ENDSTEXT", "0"),
    ] {
        metadata.insert(key.into(), value.into());
    }
    metadata.insert("$PAR".into(), dataset.channels.len().to_string());
    metadata.insert("$TOT".into(), count.to_string());
    for (i, channel) in dataset.channels.iter().enumerate() {
        let p = i + 1;
        for (suffix, value) in [
            ("N", channel.name.clone()),
            ("B", "32".into()),
            (
                "R",
                (channel.range * gains.map_or(1., |g| g[i])).to_string(),
            ),
            ("E", "0,0".into()),
        ] {
            metadata.insert(format!("$P{p}{suffix}"), value);
        }
        if !channel.label.is_empty() {
            metadata.insert(format!("$P{p}S"), channel.label.clone());
        }
        // PnG is retained because values remain raw source units. Descriptive channel metadata survives.
        for (key, value) in source_metadata {
            let upper = key.to_ascii_uppercase();
            if let Some(suffix) = upper.strip_prefix(&format!("$P{p}")) {
                if !suffix.is_empty()
                    && !suffix.starts_with(|c: char| c.is_ascii_digit())
                    && !["N", "S", "B", "R", "E", "DATATYPE"].contains(&suffix)
                    && !value.is_empty()
                {
                    metadata.insert(upper, value.clone());
                }
            }
        }
    }
    if options.aliases {
        let mut seen = std::collections::HashSet::new();
        for (i, c) in dataset.channels.iter().enumerate() {
            let label = c.label.trim();
            let name = if label.is_empty() {
                c.name.as_str()
            } else {
                label
            };
            if name.is_empty()
                || name.chars().any(char::is_control)
                || !seen.insert(name.to_lowercase())
            {
                return Err("Parameter aliases are blank or ambiguous".into());
            }
            if name != c.name {
                let p = i + 1;
                metadata.insert(format!("$P{p}N"), name.into());
                metadata.insert(format!("$P{p}S"), c.name.clone());
            }
        }
    }
    for (i, bound) in options.bounds.iter().enumerate() {
        let Some([lo, hi]) = bound else {
            continue;
        };
        let p = i + 1;
        // A display range is a recommendation. Never clamp, filter or
        // rescale an event. Keep PnR large enough for source values.
        if !options.legacy {
            metadata.insert(format!("$P{p}D"), format!("Linear,{lo},{hi}"));
        } else {
            metadata.insert(
                format!("FLOWFORGE_P{p}_DISPLAY_RANGE"),
                format!("{lo},{hi}"),
            );
        }
        let effective = dataset.channels[i].range * gains.map_or(1., |g| g[i]);
        let range = effective.max(*hi);
        metadata.insert(format!("$P{p}R"), range.ceil().to_string());
    }
    // Preserve both the source field and an identically named working field.
    // Add after regeneration to avoid interpreting descriptive values as storage metadata.
    if !options.additions.is_empty() {
        let mut used: std::collections::HashSet<_> = metadata
            .keys()
            .chain(source_metadata.keys())
            .map(|k| k.trim().trim_start_matches(['$', '#']).to_uppercase())
            .collect();
        for (name, value) in &options.additions {
            let mut key = name.clone();
            let mut index = 0;
            while !used.insert(key.to_uppercase()) {
                index += 1;
                key = format!("{name}({index})");
            }
            metadata.insert(key, value.clone());
        }
    }
    if options.legacy {
        for i in 1..=dataset.channels.len() {
            metadata.remove(&format!("$P{i}D"));
        }
        if metadata.iter().any(|(k, v)| !k.is_ascii() || !v.is_ascii()) {
            return Err("Use FCS 3.1 for non-ASCII labels or keywords".into());
        }
    }
    // Fixed-width decimal TEXT offsets avoid a circular text-length calculation.
    metadata.insert("$BEGINDATA".into(), "00000000000000000000".into());
    metadata.insert("$ENDDATA".into(), "00000000000000000000".into());
    // A field beginning with the delimiter could be decoded as the previous
    // field ending with it. Avoid digits so changes to offsets cannot affect size.
    let delimiter = std::iter::once('|')
        .chain(('!'..='~').filter(|c| !c.is_ascii_digit()))
        .find(|&c| {
            metadata
                .iter()
                .all(|(k, v)| !k.starts_with(c) && !v.starts_with(c))
        })
        .ok_or("No unambiguous FCS delimiter")?;
    let text_size = encode_text(&metadata, delimiter).len();
    if text_size > 16 * 1024 * 1024 {
        return Err("TEXT exceeds 16 MiB".into());
    }
    let data_start = 58 + text_size;
    let data_len = count
        .checked_mul(dataset.channels.len())
        .and_then(|n| n.checked_mul(4))
        .ok_or("Output size overflow")?;
    let data_end = data_start + data_len - 1;
    metadata.insert("$BEGINDATA".into(), format!("{data_start:020}"));
    metadata.insert("$ENDDATA".into(), format!("{data_end:020}"));
    let text = encode_text(&metadata, delimiter);
    let mut bytes = vec![b' '; 58];
    bytes[..6].copy_from_slice(if options.legacy { b"FCS3.0" } else { b"FCS3.1" });
    for (at, offset) in [
        (10, 58),
        (18, data_start - 1),
        (
            26,
            if data_end <= 99_999_999 {
                data_start
            } else {
                0
            },
        ),
        (34, if data_end <= 99_999_999 { data_end } else { 0 }),
        (42, 0),
        (50, 0),
    ] {
        bytes[at..at + 8].copy_from_slice(format!("{offset:>8}").as_bytes());
    }
    bytes.extend_from_slice(&text);
    Ok((bytes, data_len))
}

pub(crate) fn write_configured(
    dataset: &Dataset,
    selection: Option<&[bool]>,
    source_metadata: &BTreeMap<String, String>,
    gains: Option<&[f64]>,
    options: &Output,
) -> Result<Vec<u8>, String> {
    let (mut bytes, data_len) = encode_header(dataset, selection, source_metadata, gains, options)?;
    bytes.reserve(data_len);
    for event in 0..dataset.events() {
        if selection.is_none_or(|mask| mask[event]) {
            for (i, column) in dataset.columns.iter().enumerate() {
                let value = match gains {
                    Some(factors) => crate::post_gain::adjusted(column[event], factors[i])?,
                    None => column[event],
                };
                bytes.extend_from_slice(&value.to_le_bytes());
            }
        }
    }
    Ok(bytes)
}

fn encode_text(metadata: &BTreeMap<String, String>, delimiter: char) -> Vec<u8> {
    let escape = format!("{delimiter}{delimiter}");
    let mut text = String::from(delimiter);
    for (key, value) in metadata {
        text.push_str(&key.replace(delimiter, &escape));
        text.push(delimiter);
        text.push_str(&value.replace(delimiter, &escape));
        text.push(delimiter);
    }
    text.into_bytes()
}

pub fn export_csv(dataset: &Dataset, selection: Option<&[bool]>) -> Result<String, String> {
    export_csv_with_gain(dataset, selection, None)
}

pub(crate) fn export_csv_with_gain(
    dataset: &Dataset,
    selection: Option<&[bool]>,
    gains: Option<&[f64]>,
) -> Result<String, String> {
    selection_count(dataset, selection)?;
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
    let mut result = dataset
        .channels
        .iter()
        .enumerate()
        .map(|(i, c)| {
            if gains.is_some_and(|g| g[i] != 1.) {
                quote(&format!("{}*", c.name))
            } else {
                quote(&c.name)
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    result.push('\n');
    for i in 0..dataset.events() {
        if selection.is_none_or(|mask| mask[i]) {
            for (p, column) in dataset.columns.iter().enumerate() {
                if p > 0 {
                    result.push(',');
                }
                let value = match gains {
                    Some(factors) => crate::post_gain::adjusted(column[i], factors[p])?,
                    None => column[i],
                };
                result.push_str(&value.to_string());
            }
            result.push('\n');
        }
    }
    Ok(result)
}
