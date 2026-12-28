//! Editable project metadata. Source FCS keywords and data remain immutable.
use crate::{edit_history::EditSnapshot, session::Session};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Annotations {
    pub note: String,
    pub keywords: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub statistics: BTreeMap<String, StatisticBinding>,
}

// Only a stable table and column reference is persisted. The display name is
// useful for identifying missing bindings, never for looking up a replacement.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatisticBinding {
    pub uid: String,
    pub column: String,
    pub table: String,
}

fn valid_text(value: &str, limit: usize) -> bool {
    !value.contains('\0') && value.encode_utf16().count() <= limit
}

impl Annotations {
    pub(crate) fn needs_v77(&self) -> bool {
        !self.statistics.is_empty() || self.keywords.keys().any(|name| name.starts_with('#'))
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.keywords.len() + self.statistics.len() > 128 || !valid_text(&self.note, 4096) {
            return Err("Invalid working notes or too many keywords".into());
        }
        let mut seen = HashSet::new();
        for reference in self.statistics.values() {
            let uid = &reference.uid;
            if uid.len() != 36
                || !uid.bytes().enumerate().all(|(i, c)| match i {
                    8 | 13 | 18 | 23 => c == b'-',
                    14 => c == b'4',
                    19 => matches!(c, b'8' | b'9' | b'a' | b'b'),
                    _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
                })
                || reference.table.trim().is_empty()
                || !valid_text(&reference.table, 256)
                || reference.column.trim().is_empty()
                || !valid_text(&reference.column, 4096)
                || ["statistic:", "working:", "keyword:"]
                    .iter()
                    .any(|p| reference.column.starts_with(p))
            {
                return Err("Invalid statistics table reference".into());
            }
        }
        if self.keywords.values().any(|v| !valid_text(v, 1024)) {
            return Err("Invalid working keyword".into());
        }
        for name in self.keywords.keys().chain(self.statistics.keys()) {
            let key = name.to_uppercase();
            if name.is_empty()
                || name.trim() != name
                || name.starts_with('$')
                || name.strip_prefix('#').is_some_and(|rest| {
                    rest.trim().is_empty()
                        || rest.starts_with(['#', '@', '$'])
                        || ["#NC", "#DFC", "#FLOWFORGE"]
                            .iter()
                            .any(|p| key.starts_with(p))
                })
                || name.starts_with('\u{feff}')
                || name.ends_with('\u{feff}')
                || name.bytes().any(|b| b.is_ascii_control())
                || key.starts_with("FLOWFORGE")
                || matches!(key.as_str(), "__PROTO__" | "PROTOTYPE" | "CONSTRUCTOR")
                || !valid_text(name, 80)
                || !seen.insert(key)
            {
                return Err("Invalid or duplicate working keyword".into());
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    id: String,
    source: String,
    events: usize,
    #[serde(deserialize_with = "Option::deserialize")]
    expected: Option<Annotations>,
    value: Annotations,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    changes: Vec<Change>,
}

impl Session {
    /// Validate the entire selection before recording one reversible edit per sample.
    pub(crate) fn set_sample_annotations(
        &mut self,
        payload: Value,
        previous: Option<&crate::plots::PreviousView>,
    ) -> Result<Value, String> {
        let Request { changes } =
            serde_json::from_value(payload).map_err(|_| "Invalid sample annotations")?;
        if changes.is_empty() || changes.len() > self.samples.len() {
            return Err("Invalid sample selection".into());
        }
        let mut seen = HashSet::new();
        let mut plan = Vec::new();
        for change in changes {
            change.value.validate()?;
            let index = self
                .samples
                .iter()
                .position(|s| s.id == change.id)
                .ok_or("Sample no longer available")?;
            let sample = &self.samples[index];
            if !seen.insert(index)
                || sample.original.name != change.source
                || sample.original.events() != change.events
                || sample.annotations != change.expected
            {
                return Err(
                    "Sample or annotations have changed. Reopen sample information.".into(),
                );
            }
            let next = (!change.value.note.is_empty()
                || !change.value.keywords.is_empty()
                || !change.value.statistics.is_empty())
            .then_some(change.value);
            if next != sample.annotations {
                plan.push((index, EditSnapshot::capture(sample), next));
            }
        }
        // The view can reject an invalid workspace. Prepare it before changing any state.
        let mut view = self.multiplot_view(previous, None)?;
        for (index, before, next) in plan {
            self.samples[index].annotations = next;
            let summary = &mut view["samples"][index];
            if let Some(notes) = &self.samples[index].annotations {
                summary["annotations"] = serde_json::json!(notes);
            } else if let Some(record) = summary.as_object_mut() {
                record.remove("annotations");
            }
            self.record_edit(before, "set_sample_annotations", false);
        }
        view["edit_history"] = self.edit_history_view();
        Ok(view)
    }
}
