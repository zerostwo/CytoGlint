//! Read-only, bounded text summaries for loaded samples. Never send raw detector
//! configuration blobs, event arrays, file paths or private importer state to the table.
use crate::session::{Sample, Session};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

fn safe_text(s: &str) -> bool {
    let t = s.trim();
    !t.is_empty()
        && s.len() <= 512
        && !s.chars().any(char::is_control)
        && !s.contains('\\')
        && !t.starts_with('/')
        && !t.contains("://")
        && !t.starts_with(['{', '[', '<'])
        && !t.contains(" /")
        && !t.contains("../")
        && !t
            .split_whitespace()
            .any(|item| item.len() > 180 && item.is_ascii())
}
pub(crate) fn visible(key: &str, value: &str) -> bool {
    if !safe_text(key) || key.len() > 96 || !safe_text(value) {
        return false;
    }
    let upper = key.to_ascii_uppercase();
    let k = upper.trim_start_matches('$');
    if k.starts_with(['#', '_'])
        || [
            "NC",
            "FLOWFORGE",
            "SPILL",
            "DFC",
            "SPECTRALMATRIX",
            "UNMIXINGMATRIX",
            "COMPENSATIONMATRIX",
        ]
        .iter()
        .any(|p| k.starts_with(p))
        || [
            "PASSWORD",
            "TOKEN",
            "SECRET",
            "PATH",
            "CREDENTIAL",
            "PRIVATE",
            "API_KEY",
        ]
        .iter()
        .any(|word| k.contains(word))
        || matches!(k, "COMP" | "FILENAME" | "FILE" | "FIL") && value.contains('/')
    {
        return false;
    }
    true
}
fn merge(data: &crate::model::Dataset) -> Option<Vec<Value>> {
    let text = data.metadata.get("FLOWFORGE_MERGE_INFO")?;
    if text.len() > 1_048_576 {
        return None;
    }
    let info: Value = serde_json::from_str(text).ok()?;
    let parts = info["inputs"].as_array()?;
    if info["version"] != 1
        || info["events"].as_u64()? != data.events() as u64
        || info["gapSeconds"] != 30
        || !(2..=4096).contains(&parts.len())
    {
        return None;
    }
    let mut rows = Vec::new();
    let mut last = 0u64;
    for part in parts {
        let events = part["events"].as_u64()?;
        if events == 0 || part["start"].as_u64()? != last.checked_add(1)? {
            return None;
        }
        last = last.checked_add(events)?;
        if last != part["end"].as_u64()? {
            return None;
        }
        let file = part["file"].as_str()?;
        let date = part["date"].as_str()?;
        let time = part["time"].as_str()?;
        if ![file, date, time].iter().all(|s| safe_text(s)) || file.contains('/') {
            return None;
        }
        let sample = part["sample"]
            .as_str()
            .filter(|s| safe_text(s))
            .unwrap_or(file);
        let mut row = json!({"sample_name":sample,"file":file,"events":events,"date":date,"time":time,"start":part["start"],"end":last});
        if let Some(spec) = part["specimen"].as_str().filter(|s| safe_text(s)) {
            row["specimen"] = json!(spec);
        }
        // Optional historical label. Never resolve it against the new session.
        if let Some(id) = part["sourceIdAtMerge"].as_str().filter(|id| {
            id.strip_prefix('s').is_some_and(|digits| {
                (1..=16).contains(&digits.len())
                    && !digits.starts_with('0')
                    && digits.bytes().all(|b| b.is_ascii_digit())
            })
        }) {
            row["source_id_at_merge"] = json!(id);
        }
        rows.push(row);
    }
    (last == data.events() as u64).then_some(rows)
}
// Detector settings are separate from FCS amplifier gain. The native decoder
// also accepts PnV and substitutes defaults for computation, so an effective
// map alone cannot establish that the file explicitly supplied gain.
fn recorded_gains(sample: &Sample) -> BTreeMap<String, f32> {
    let mut out = BTreeMap::new();
    let Some(native) = &sample.native_acquisition else {
        return out;
    };
    let p = &native.provenance;
    let acq = &p["acquisition"];
    if p["kind"] != "fcs_native_acquisition_v1"
        || p["instrument_path"] != "decoded_native_snapshot"
        || acq["native_configuration"] != true
        || acq["instrument"]["for_cyte2"] != true
    {
        return out;
    }
    let data = &sample.original;
    let mut conflicts = HashSet::new();
    for record in acq["gain_records"].as_array().into_iter().flatten() {
        let Some(detector) = record["physical_channel"].as_str() else {
            continue;
        };
        let gain = (|| {
            let i = usize::try_from(record["parameter_index"].as_u64()?).ok()?;
            let source = data.channels.get(i)?;
            let basis = sample.base_data().channels.get(i)?;
            // Native channel ids are zero-based, native gain and FCS names one-based.
            let id = data
                .metadata
                .get(&format!("#NCP{i}C"))?
                .trim()
                .parse()
                .ok()?;
            if crate::quick_pulse_identity::native_name(id)?.as_str() != detector
                || native.detector_channels.get(&basis.name)? != detector
                || data.metadata.get(&format!("$P{}N", i + 1))? != &source.name
            {
                return None;
            }
            let value = data
                .metadata
                .get(&format!("#NCP{}G", i + 1))?
                .trim()
                .parse::<f32>()
                .ok()?;
            (value.is_finite() && value > 0.).then_some(value)
        })();
        match gain {
            Some(v)
                if out
                    .insert(detector.to_owned(), v)
                    .is_none_or(|old| old == v) => {}
            _ => {
                conflicts.insert(detector);
            }
        }
    }
    out.retain(|name, _| !conflicts.contains(name.as_str()));
    out
}

pub(crate) fn describe(s: &Session, payload: Value) -> Result<Value, String> {
    let ids: Vec<String> =
        serde_json::from_value(payload["sample_ids"].clone()).map_err(|e| e.to_string())?;
    if ids.is_empty()
        || ids.len() > s.samples.len()
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err("Invalid sample list".into());
    }
    let mut out = vec![];
    for id in ids {
        let sample = s
            .samples
            .iter()
            .find(|v| v.id == id)
            .ok_or("Unknown sample")?;
        let d = &sample.original;
        let keywords: BTreeMap<_, _> = d
            .metadata
            .iter()
            .filter(|(k, v)| visible(k, v))
            .take(2048)
            .collect();
        let note = ["SAMPLE_NOTES", "SAMPLE NOTES", "NOTES", "$COM"]
            .iter()
            .find_map(|k| d.metadata.get(*k).filter(|value| visible(k, value)));
        let mut row =
            json!({"sample_id":id,"keywords":keywords,"notes":note,"merge_sources":merge(d)});
        let gains = recorded_gains(sample);
        if !gains.is_empty() {
            row["detector_gains"] = json!(gains);
        }
        // Final-value exports can encode unity in PnG solely for interchange.
        if d.metadata
            .get("FLOWFORGE_INPUT_STAGE")
            .is_some_and(|v| v.starts_with("final_"))
        {
            row["final_values"] = json!(true);
        }
        out.push(row);
    }
    Ok(Value::Array(out))
}
