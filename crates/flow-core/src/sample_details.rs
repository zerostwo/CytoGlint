//! Read-only, bounded text summaries for loaded samples. Never send raw detector
//! configuration blobs, event arrays, file paths or private importer state to the table.
use crate::session::Session;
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
        let d = &s
            .samples
            .iter()
            .find(|v| v.id == id)
            .ok_or("Unknown sample")?
            .original;
        let keywords: BTreeMap<_, _> = d
            .metadata
            .iter()
            .filter(|(k, v)| visible(k, v))
            .take(2048)
            .collect();
        let note = ["SAMPLE_NOTES", "SAMPLE NOTES", "NOTES", "$COM"]
            .iter()
            .find_map(|k| d.metadata.get(*k).filter(|value| visible(k, value)));
        out.push(json!({"sample_id":id,"keywords":keywords,"notes":note,"merge_sources":merge(d)}));
    }
    Ok(Value::Array(out))
}
