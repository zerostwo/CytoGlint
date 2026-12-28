//! Atomic history of existing control objects changed by a specimen operation.
//! Event arrays and unrelated later layout edits never enter these deltas.
use crate::{plots, session::Sample};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

#[derive(Clone, Debug)]
pub(crate) struct ControlMetadataEdit {
    pub sample_id: String,
    before: Value,
    after: Value,
}

fn metadata(sample: &Sample) -> Value {
    serde_json::json!({"plots":sample.plots,"gates":sample.gates,"groups":sample.control_gate_groups,
        "active_plot_id":sample.active_plot_id,"selected_gate":sample.selected_gate,
        "channels":sample.data().channels.iter().map(|c| &c.name).collect::<Vec<_>>()})
}

// Metadata replays before the numerical transaction. Express both snapshots in
// the CURRENT channel order first; the transaction then remaps by name to its
// destination model. This prevents a removed dye's index from becoming another
// dye's index when structural deletion changed the output order.
fn mapped_metadata(value: &Value, sample: &Sample) -> Result<Value, String> {
    let names: Vec<String> =
        serde_json::from_value(value["channels"].clone()).map_err(|e| e.to_string())?;
    let map = |index: usize| -> Option<usize> {
        let name = names.get(index)?;
        if names.iter().filter(|n| *n == name).count() != 1 {
            return None;
        }
        let indices: Vec<_> = sample
            .data()
            .channels
            .iter()
            .enumerate()
            .filter(|(_, c)| &c.name == name)
            .map(|(i, _)| i)
            .collect();
        (indices.len() == 1).then(|| indices[0])
    };
    let mut plots: Vec<crate::plots::PlotState> =
        serde_json::from_value(value["plots"].clone()).map_err(|e| e.to_string())?;
    for plot in &mut plots {
        plot.settings.x = map(plot.settings.x).unwrap_or(0);
        plot.settings.y =
            map(plot.settings.y).unwrap_or(usize::from(sample.data().channels.len() > 1));
        plot.logicle_settings = plot
            .logicle_settings
            .iter()
            .filter_map(|(i, setting)| map(*i).map(|i| (i, setting.clone())))
            .collect();
    }
    let mut gates: Vec<crate::session::Gate> =
        serde_json::from_value(value["gates"].clone()).map_err(|e| e.to_string())?;
    for gate in &mut gates {
        if let Some(geometry) = gate.geometry_mut() {
            geometry.x = map(geometry.x).ok_or_else(conflict)?;
            geometry.y = if matches!(geometry.shape, crate::gates::Shape::Range { .. }) {
                map(geometry.y).unwrap_or(geometry.x)
            } else {
                map(geometry.y).ok_or_else(conflict)?
            };
        }
    }
    let mut mapped = value.clone();
    mapped["plots"] = serde_json::to_value(plots).map_err(|e| e.to_string())?;
    mapped["gates"] = serde_json::to_value(gates).map_err(|e| e.to_string())?;
    Ok(mapped)
}

// Merge only changed object fields. A later name/order/visibility edit survives;
// conflicting scientific edits stop the whole Undo rather than being overwritten.
fn merge(current: &mut Value, expected: &Value, desired: &Value) -> Result<(), String> {
    if expected == desired || current == desired {
        return Ok(());
    }
    if current == expected {
        *current = desired.clone();
        return Ok(());
    }
    if let (Some(c), Some(e), Some(d)) = (
        current.as_object_mut(),
        expected.as_object(),
        desired.as_object(),
    ) {
        let keys: std::collections::BTreeSet<_> = e.keys().chain(d.keys()).collect();
        for key in keys {
            if e.get(key) == d.get(key) || c.get(key) == d.get(key) {
                continue;
            }
            if c.get(key) == e.get(key) {
                match d.get(key) {
                    Some(v) => {
                        c.insert(key.clone(), v.clone());
                    }
                    None => {
                        c.remove(key);
                    }
                }
            } else if let (Some(c), Some(e), Some(d)) = (c.get_mut(key), e.get(key), d.get(key)) {
                merge(c, e, d)?;
            } else {
                return Err(conflict());
            }
        }
        return Ok(());
    }
    Err(conflict())
}
fn conflict() -> String {
    "Control metadata changed after this compensation operation; undo the conflicting edits first"
        .into()
}

fn restore_objects<T: Serialize + DeserializeOwned>(
    current: &mut Vec<T>,
    expected: &Value,
    desired: &Value,
) -> Result<(), String> {
    let mut values = serde_json::to_value(&current).map_err(|e| e.to_string())?;
    let values = values.as_array_mut().unwrap();
    let expected = expected.as_array().unwrap();
    let desired = desired.as_array().unwrap();
    for old in expected {
        let Some(next) = desired.iter().find(|v| v["id"] == old["id"]) else {
            if let Some(index) = values.iter().position(|v| v["id"] == old["id"]) {
                if &values[index] != old {
                    return Err(conflict());
                }
                values.remove(index);
            }
            continue;
        };
        if old == next {
            continue;
        }
        let value = values
            .iter_mut()
            .find(|v| v["id"] == old["id"])
            .ok_or_else(conflict)?;
        merge(value, old, next)?;
    }
    for (index, next) in desired.iter().enumerate() {
        if expected.iter().any(|v| v["id"] == next["id"]) {
            continue;
        }
        if let Some(current) = values.iter().find(|v| v["id"] == next["id"]) {
            if current != next {
                return Err(conflict());
            }
            continue;
        }
        let insert = desired[..index]
            .iter()
            .rev()
            .find_map(|previous| {
                values
                    .iter()
                    .position(|v| v["id"] == previous["id"])
                    .map(|i| i + 1)
            })
            .unwrap_or(0);
        values.insert(insert, next.clone());
    }
    *current = serde_json::from_value(Value::Array(values.clone())).map_err(|e| e.to_string())?;
    Ok(())
}
impl ControlMetadataEdit {
    pub(crate) fn capture(before: &Sample, after: &Sample) -> Option<Self> {
        let (a, b) = (metadata(before), metadata(after));
        (a != b).then(|| Self {
            sample_id: before.id.clone(),
            before: a,
            after: b,
        })
    }
    pub(crate) fn replay(&self, sample: &mut Sample, undo: bool) -> Result<(), String> {
        let (expected, desired) = if undo {
            (&self.after, &self.before)
        } else {
            (&self.before, &self.after)
        };
        let expected = mapped_metadata(expected, sample)?;
        let desired = mapped_metadata(desired, sample)?;
        // Stage all fields before publishing even to the caller's draft.
        let mut plots = sample.plots.clone();
        let mut gates = sample.gates.clone();
        let mut groups = sample.control_gate_groups.clone();
        restore_objects(&mut plots, &expected["plots"], &desired["plots"])?;
        restore_objects(&mut gates, &expected["gates"], &desired["gates"])?;
        restore_objects(&mut groups, &expected["groups"], &desired["groups"])?;
        plots.sort_by_key(|p| p.order);
        let mut active = sample.active_plot_id.clone();
        if expected["active_plot_id"] != desired["active_plot_id"]
            && serde_json::json!(active) == expected["active_plot_id"]
        {
            active = serde_json::from_value(desired["active_plot_id"].clone())
                .map_err(|e| e.to_string())?;
        }
        plots::next_active(&plots, &mut active);
        let mut selected = sample.selected_gate.clone();
        if expected["selected_gate"] != desired["selected_gate"]
            && serde_json::json!(selected) == expected["selected_gate"]
        {
            selected = serde_json::from_value(desired["selected_gate"].clone())
                .map_err(|e| e.to_string())?;
        }
        if selected
            .as_ref()
            .is_some_and(|id| !gates.iter().any(|g| &g.id == id))
        {
            selected = None;
        }
        plots::validate_metadata(sample.data(), &gates, &plots, active.as_deref())?;
        crate::control_gates::validate_group_metadata(sample, &groups, &plots, &gates)?;
        sample.plots = plots;
        sample.gates = gates;
        sample.control_gate_groups = groups;
        sample.active_plot_id = active;
        sample.selected_gate = selected;
        sample.sync_active_plot_aliases();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn structural_changes_preserve_unrelated_edits_and_reject_identifier_conflicts() {
        let before = json!([{"id":"deleted","value":1},{"id":"kept","value":2,"name":"old"}]);
        let after = json!([{"id":"kept","value":3,"name":"old"}]);
        let mut current = vec![
            json!({"id":"kept","value":3,"name":"renamed"}),
            json!({"id":"newer","value":4}),
        ];
        restore_objects(&mut current, &after, &before).unwrap();
        assert_eq!(
            current,
            vec![
                json!({"id":"deleted","value":1}),
                json!({"id":"kept","value":2,"name":"renamed"}),
                json!({"id":"newer","value":4})
            ]
        );
        restore_objects(&mut current, &before, &after).unwrap();
        assert_eq!(
            current,
            vec![
                json!({"id":"kept","value":3,"name":"renamed"}),
                json!({"id":"newer","value":4})
            ]
        );
        current.push(json!({"id":"deleted","value":999}));
        assert!(restore_objects(&mut current, &after, &before).is_err());
    }
    #[test]
    fn independent_fields_survive_but_conflicting_geometry_fails() {
        let expected = json!({"name":"old","shape":{"min":1,"max":4},"flag":true});
        let desired = json!({"name":"old","shape":{"min":0,"max":3}});
        let mut current = json!({"name":"renamed","shape":{"min":1,"max":4},"flag":true});
        merge(&mut current, &expected, &desired).unwrap();
        assert_eq!(current, json!({"name":"renamed","shape":{"min":0,"max":3}}));
        let mut conflicting = json!({"name":"old","shape":{"min":8,"max":4},"flag":true});
        assert!(merge(&mut conflicting, &expected, &desired).is_err());
    }
}
