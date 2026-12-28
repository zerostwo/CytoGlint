//! Named population export. Selection is always evaluated against the live
//! analysis, never against the output units or an active-plot selection.
use crate::{
    fcs,
    model::Dataset,
    plots, post_gain,
    session::{Sample, Session},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Format {
    Csv,
    Fcs30,
    Fcs31,
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Range {
    Default,
    Auto,
    Plots,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    sample_id: String,
    #[serde(deserialize_with = "Option::deserialize")]
    gate_id: Option<String>,
    expected_count: usize,
    raw: bool,
    format: Format,
    range: Range,
    aliases: bool,
    #[serde(default)]
    editable: bool,
    gains: Option<Vec<f64>>,
    #[serde(default)]
    include_keywords: bool,
    #[serde(default)]
    include_note: bool,
    statistical_keywords: Option<BTreeMap<String, String>>,
}

fn sample<'a>(s: &'a Session, id: &str) -> Result<&'a Sample, String> {
    s.samples
        .iter()
        .find(|sample| sample.id == id)
        .ok_or_else(|| "Export sample not found".into())
}

pub(crate) fn fields(s: &Session, payload: Value) -> Result<Value, String> {
    let ids: Vec<String> =
        serde_json::from_value(payload["sample_ids"].clone()).map_err(|e| e.to_string())?;
    if ids.is_empty()
        || ids.len() > s.samples.len()
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err("Invalid export sample list".into());
    }
    let mut result = vec![];
    for id in ids {
        let data = &sample(s, &id)?.original;
        let date = fcs::get(&data.metadata, "$DATE").or_else(|| fcs::get(&data.metadata, "DATE"));
        let keywords: BTreeMap<_, _> = data
            .metadata
            .iter()
            .filter(|(k, v)| {
                let u = k.to_ascii_uppercase();
                !k.starts_with(['$', '#'])
                    && k.len() <= 96
                    && !v.trim().is_empty()
                    && v.len() <= 240
                    && !u.starts_with("FLOWFORGE")
                    && !u.starts_with("NC")
                    && !u.starts_with("DFC")
                    && !matches!(
                        u.as_str(),
                        "SPILL" | "SPILLOVER" | "COMP" | "DATE" | "FILENAME" | "FILE"
                    )
            })
            .take(256)
            .collect();
        result.push(json!({"id":id,"date":date,"keywords":keywords}));
    }
    Ok(Value::Array(result))
}

fn auto_bounds(col: &[f32], mask: Option<&[bool]>, gain: f64) -> Option<[f64; 2]> {
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for (i, &v) in col.iter().enumerate() {
        if v.is_finite() && mask.is_none_or(|m| m[i]) {
            let value = v as f64 * gain;
            low = low.min(value);
            high = high.max(value);
        }
    }
    if !low.is_finite() || !high.is_finite() {
        return None;
    }
    let pad = ((high - low) * 0.01).max(if low == high {
        low.abs().max(1.) * 0.01
    } else {
        0.
    });
    Some([low - pad, high + pad])
}

fn plot_bounds(
    s: &Sample,
    d: &Dataset,
    gains: Option<&[f64]>,
) -> Result<Vec<Option<[f64; 2]>>, String> {
    let masks = s.masks()?;
    let mut bounds = vec![None; d.channels.len()];
    let mut plots = s
        .plots
        .iter()
        .filter(|p| p.visible && p.kind != "spectrum")
        .collect::<Vec<_>>();
    plots.sort_by_key(|p| (s.active_plot_id.as_deref() != Some(&p.id), p.order));
    for p in plots {
        let a = &p.settings;
        let channels = [a.x, a.y];
        let count = if p.kind == "histogram" { 1 } else { 2 };
        let eligible = |i: usize| {
            d.channels
                .get(i)
                .zip(s.data().channels.get(i))
                .is_some_and(|(c, b)| c.name == b.name && c.label == b.label)
        };
        if channels[..count]
            .iter()
            .all(|&i| !eligible(i) || bounds[i].is_some())
        {
            continue;
        }
        let Ok(v) = plots::resolved_bounds(s.data(), p, &s.gates, &masks) else {
            continue;
        };
        for (j, &i) in channels[..count].iter().enumerate() {
            if !eligible(i) || bounds[i].is_some() {
                continue;
            }
            let t = if j == 0 {
                &a.x_transform
            } else {
                &a.y_transform
            };
            let gain = gains.map_or(1., |g| g[i]);
            if let (Ok(x), Ok(y)) = (t.inverse(v[2 * j]), t.inverse(v[2 * j + 1])) {
                let (lo, hi) = (x * gain, y * gain);
                if lo.is_finite() && hi.is_finite() && lo < hi {
                    bounds[i] = Some([lo, hi])
                }
            }
        }
    }
    if bounds.iter().all(Option::is_none) {
        return Err("No compatible plot range".into());
    }
    Ok(bounds)
}

// Some readers recognize standard and vendor aliases even without a $ or #.
// A user keyword must never influence interpretation of the events on reimport.
pub(crate) fn reserved(key: &str) -> bool {
    const STANDARD: &[&str] = &[
        "PAR",
        "TOT",
        "MODE",
        "DATATYPE",
        "BYTEORD",
        "BEGINANALYSIS",
        "ENDANALYSIS",
        "BEGINSTEXT",
        "ENDSTEXT",
        "NEXTDATA",
        "UNICODE",
        "COMP",
        "TIMESTEP",
        "CRC",
        "DATE",
        "BTIM",
        "ETIM",
        "FILE",
        "FIL",
        "FILENAME",
        "COM",
        "CYT",
        "CYTSN",
        "EXP",
        "INST",
        "OP",
        "PROJ",
        "SMNO",
        "SRC",
        "SYS",
        "TR",
        "VOL",
        "GUID",
        "ABRT",
        "LOST",
        "CELLS",
        "CSMODE",
        "CSVBITS",
        "GATE",
        "GATING",
        "LAST_MODIFIED",
        "LAST_MODIFIER",
        // Aliases read by the plate, report, import-basis and merge readers
        // must not become acquisition facts when a working field is exported.
        "PLATE",
        "PLATE ID",
        "PLATE_ID",
        "WELL",
        "WELL ID",
        "WELL_ID",
        "@BASELINEOFFSET",
        "OPTICAL_CONFIGURATION",
        "ABSOLUTE_COUNT_MODE",
        "SPECIMEN_NO",
        "SPECIMEN NO",
        "SPECIMEN NO.",
        "SPECIMEN_NUMBER",
        "SPECIMEN NUMBER",
        "SPECIMEN_NAME",
        "SPECIMEN NAME",
        "SPECIMEN_INFO",
        "SPECIMEN INFO",
        "SPECIMEN INFORMATION",
        "SPECIMEN_INFORMATION",
        "ACQSOFT",
        "EXPERIMENT_TEMPLATE",
        "EXPERIMENT TEMPLATE",
        "EXPERIMENT_TEMPLATE_NAME",
        "EXPERIMENT TEMPLATE NAME",
        "PLATEID",
        "PLATENAME",
        "WELLID",
        "ORIGINALITY",
        "SAMPLE_NOTES",
        "SAMPLE NOTES",
        "NOTES",
    ];
    let u = key.to_uppercase();
    STANDARD.contains(&u.as_str())
        || u.starts_with(['$', '#'])
        || [
            "NC",
            "DFC",
            "FLOWFORGE",
            "SPILL",
            "SPECTRALMATRIX",
            "COMPENSATIONMATRIX",
            "UNMIXINGMATRIX",
        ]
        .iter()
        .any(|prefix| u.starts_with(prefix))
        || ["BEGINDATA", "ENDDATA", "CHECKSUM"]
            .iter()
            .any(|term| u.contains(term))
        || u.strip_prefix(['P', 'G', 'R'])
            .is_some_and(|rest| rest.as_bytes().first().is_some_and(u8::is_ascii_digit))
}

fn additions(s: &Sample, req: &Export) -> Result<Vec<(String, String)>, String> {
    let mut fields = Vec::new();
    if let Some(values) = &req.statistical_keywords {
        let a = s
            .annotations
            .as_ref()
            .ok_or("Unknown statistical keywords")?;
        a.validate()?;
        if values.is_empty() || !a.statistics.keys().eq(values.keys()) {
            return Err("Incomplete or unknown statistical keywords".into());
        }
        for (name, value) in values {
            if value.len() > 64 || !value.parse::<f64>().is_ok_and(f64::is_finite) {
                return Err("Invalid statistical keyword value".into());
            }
            let key = if reserved(name) {
                format!("USER_{name}")
            } else {
                name.clone()
            };
            fields.push((key, value.clone()));
        }
    }
    if !req.include_keywords && !req.include_note {
        return Ok(fields);
    }
    if let Some(a) = &s.annotations {
        a.validate()?;
        if req.include_keywords {
            for (name, value) in &a.keywords {
                if !value.trim().is_empty() {
                    let key = if reserved(name) {
                        format!("USER_{name}")
                    } else {
                        name.clone()
                    };
                    fields.push((key, value.clone()));
                }
            }
        }
        if req.include_note && !a.note.trim().is_empty() {
            fields.push(("FLOWFORGE_SAMPLE_NOTE".into(), a.note.clone()));
        }
    }
    Ok(fields)
}

impl Session {
    pub fn export_event_selection(&self, payload: Value) -> Result<Vec<u8>, String> {
        let req: Export = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let s = sample(self, &req.sample_id)?;
        if req.editable && (req.raw || req.format != Format::Fcs31 || req.aliases) {
            return Err(crate::editable_fcs::OPTIONS.into());
        }
        let data = if req.raw {
            &s.original
        } else {
            s.ungained_data()
        };
        if req.raw && req.gains.is_some() {
            return Err("Raw events cannot have post gain".into());
        }
        let gains = req.gains.as_deref();
        if let Some(g) = gains {
            let changed = g
                .iter()
                .position(|&x| x != 1.)
                .ok_or("No post gain specified")?;
            self.validate_gains(s, changed, g)?;
        }
        let selection = post_gain::selection(s, req.gate_id.as_deref())?;
        let mask = selection.as_deref();
        let count = mask.map_or(data.events(), |m| m.iter().filter(|v| **v).count());
        if count == 0 || count != req.expected_count {
            return Err("Export population is empty or changed".into());
        }
        if req.format == Format::Csv {
            if req.aliases
                || req.range != Range::Default
                || req.include_keywords
                || req.include_note
                || req.statistical_keywords.is_some()
            {
                return Err("Invalid CSV options".into());
            }
            return Ok(fcs::export_csv_with_gain(data, mask, gains)?.into_bytes());
        }
        let meta;
        let source = if let Some(g) = gains {
            meta = post_gain::metadata(s, g);
            &meta
        } else if !req.raw && (s.fcs_unmixed_basis.is_some() || s.fcs_spectral_basis.is_some()) {
            meta = fcs::final_metadata(data, s.fcs_unmixed_basis.is_some());
            &meta
        } else {
            &data.metadata
        };
        if req.aliases
            && data
                .channels
                .iter()
                .any(|c| !c.label.trim().is_empty() && c.name != c.label.trim())
            && source.keys().any(|k| {
                let key = crate::fcs_compensation::normalized_key(k);
                matches!(
                    key.as_str(),
                    "SPILLOVER" | "SPILL" | "COMP" | "SPECTRALMATRIX" | "UNMIXINGMATRIX"
                ) || key.starts_with("DFC")
                    || key.starts_with("NCSPILL")
                    || key.starts_with("NCFLUORO")
                    || key.starts_with("NCREFERENCE")
                    || key.starts_with("NCCHANNEL")
            })
        {
            return Err("Keep detector names for files with channel-linked metadata".into());
        }
        let bounds = match req.range {
            Range::Default => vec![],
            Range::Auto => data
                .columns
                .iter()
                .enumerate()
                .map(|(i, c)| auto_bounds(c, mask, gains.map_or(1., |g| g[i])))
                .collect(),
            Range::Plots => plot_bounds(s, data, gains)?,
        };
        let remapped;
        let source = if req.include_keywords && !s.imported_keyword_aliases.is_empty() {
            remapped = s.keyword_export_metadata(source)?;
            &remapped
        } else {
            source
        };
        let options = fcs::Output {
            aliases: req.aliases,
            bounds,
            legacy: req.format == Format::Fcs30,
            // An unchanged imported working field is already in the source.
            additions: additions(s, &req)?.into_iter().filter(|(name, value)|
                req.editable || source.get(name) != Some(value) || reserved(name)).collect(),
        };
        if req.editable {
            return crate::editable_fcs::write(s, mask, gains, &options);
        }
        fcs::write_configured(data, mask, source, gains, &options)
    }
}
