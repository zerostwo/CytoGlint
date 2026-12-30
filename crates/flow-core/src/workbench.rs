//! Offline sample annotations and independent analysis copies.
use crate::{
    plots,
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

mod templates;

pub(crate) fn validate_sample_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name != name.trim() || name.chars().count() > 120
        || name.chars().any(char::is_control)
    {
        return Err("Expected a sample name of 1–120 characters without control characters".into());
    }
    Ok(())
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Location {
    plate: String,
    well: String,
}
impl Location {
    pub(crate) fn well(&self) -> &str {
        &self.well
    }
    pub(crate) fn parse(plate: &str, well: &str) -> Option<Self> {
        let plate = plate.trim();
        let w = well.trim().to_ascii_uppercase();
        if plate.is_empty()
            || plate.len() > 160
            || plate.chars().any(char::is_control)
            || !(2..=3).contains(&w.len())
            || !matches!(w.as_bytes()[0], b'A'..=b'P')
            || !w[1..].bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let column = w[1..].parse::<u8>().ok()?;
        (1..=24).contains(&column).then(|| Self {
            plate: plate.into(),
            well: format!("{}{column}", &w[..1]),
        })
    }
    pub(crate) fn standard96(&self) -> bool {
        self.well.as_bytes().first().is_some_and(|&b| (b'A'..=b'H').contains(&b))
            && self.well.get(1..).and_then(|v|v.parse::<u8>().ok()).is_some_and(|x|(1..=12).contains(&x))
    }
    pub fn validate(&self) -> Result<(), String> {
        if Self::parse(&self.plate, &self.well).as_ref() != Some(self) {
            return Err("Invalid plate location A1–P24".into());
        }
        Ok(())
    }
}
impl Sample {
    pub(crate) fn location(&self) -> Option<Location> {
        if let Some(l) = &self.manual_location {
            return Some(l.clone());
        }
        if self.suppress_source_location { return None; }
        // No inference from file names, sample order or a lone well. Reject ambiguous aliases.
        let keyword = |aliases: &[&str]| {
            let values: HashSet<_> = self
                .original
                .metadata
                .iter()
                .filter(|(k, _)| {
                    aliases
                        .iter()
                        .any(|a| k.trim_start_matches('$').eq_ignore_ascii_case(a))
                })
                .map(|(_, v)| v.trim())
                .collect();
            (values.len() == 1).then(|| *values.iter().next().unwrap())
        };
        Location::parse(
            keyword(&["PLATEID", "PLATE", "PLATE ID", "PLATE_ID"])?,
            keyword(&["WELLID", "WELL", "WELL ID", "WELL_ID"])?,
        )
    }
    fn supports_template(&self) -> bool {
        self.control_gate_groups.is_empty()
            && self.spectral_control.is_none()
            && self.ordinary_control.is_none()
            && !self.compensation_control
            && self.auto_compensation.is_none()
            && self.reference_spectra.is_none()
            && self.plots.iter().all(|p| p.kind != "spectrum")
    }
    // Match the visible geometric gates offered by the comparison controls.
    // A legacy gate without a plot owner must still match both axes and parent.
    fn validate_quick_comparison(&self, ids: &[String; 2]) -> Result<(), String> {
        let plot = self.active_plot().ok_or("No visible comparison plot")?;
        let axes = &plot.settings;
        if ids[0] == ids[1]
            || !matches!(plot.kind.as_str(), "scatter" | "density" | "contour")
            || axes.x == axes.y
            || self.compensation_state.as_ref().is_some_and(|m| m.method != "compensation")
        {
            return Err("Choose two distinct gates on an ordinary compensation plot".into());
        }
        for id in ids {
            let matched = self.gates.iter().any(|gate| {
                &gate.id == id
                    && gate.parent_id == plot.population_gate_id
                    && gate.geometry().is_some_and(|g| {
                        g.owner_plot_id.as_ref().is_none_or(|owner| owner == &plot.id)
                            && g.x == axes.x && g.y == axes.y
                            && g.x_transform == axes.x_transform
                            && g.y_transform == axes.y_transform
                    })
            });
            if !matched {
                return Err("Comparison gate does not belong to the active plot and parent".into());
            }
        }
        Ok(())
    }
}
impl Session {
    // Keep the full drawing budget so preview and commit display the same event IDs.
    pub(crate) fn quick_workspace(
        &mut self,
        sample_index: usize,
        state: crate::compensation::CompensationState,
        comparison_gate_ids: Option<[String; 2]>,
    ) -> Result<Value, String> {
        let s = &self.samples[sample_index];
        if let Some(ids) = &comparison_gate_ids {
            s.validate_quick_comparison(ids)?;
        }
        let independent = self.ordinary_specimens.is_empty()
            && self.spectral_specimens.is_empty()
            && self.samples.iter().all(|sample| {
                sample.supports_template()
                    && sample.ordinary_source.is_none()
                    && sample.compensation_source_id.is_none()
                    && sample.native_residual_snapshot.is_none()
            });
        let visible = self
            .samples
            .iter()
            .flat_map(|sample| &sample.plots)
            .filter(|p| p.visible)
            .count();
        let preview = plots::QuickPreview { visible, comparison_gate_ids };
        let view = if independent && state.method == "compensation"
            && s.compensation_palette.is_none()
            && s.declared_spectral_channels.is_empty()
        {
            // Lend the sample to the one-well view. Stage the new layer and
            // swap it back before propagating any error. No accepted working
            // or original columns are copied into the temporary session.
            let mut candidate = Session {
                active_id: Some(s.id.clone()),
                next_id: self.next_id,
                samples: vec![self.samples.remove(sample_index)],
                ..Default::default()
            };
            let result = candidate.preview_ordinary_model(state, preview);
            self.samples.insert(sample_index, candidate.samples.pop().unwrap());
            result?
        } else {
            // Linked and spectral changes can affect other models and caches.
            let mut candidate = if independent {
                Session {
                    samples: vec![s.clone()],
                    active_id: Some(s.id.clone()),
                    next_id: self.next_id,
                    ..Default::default()
                }
            } else {
                self.clone()
            };
            candidate.commit_compensation_model(Some(state))?;
            if preview.comparison_gate_ids.is_some() {
                let draft = candidate.active()?;
                if s.id != draft.id || s.active_plot_id != draft.active_plot_id {
                    return Err("Stale compensation preview".into());
                }
            }
            candidate.render_quick_preview(preview)?
        };
        let mut response = serde_json::json!({});
        response["workspace"] = view;
        Ok(response)
    }

    pub(crate) fn render_quick_preview(&self, preview: plots::QuickPreview) -> Result<Value, String> {
        if let Some(ids) = &preview.comparison_gate_ids {
            self.active()?.validate_quick_comparison(ids)?;
        }
        self.multiplot_view(None, Some(preview))
    }
    pub(crate) fn rename_sample(
        &mut self,
        payload: Value,
        previous: Option<&plots::PreviousView>,
    ) -> Result<Value, String> {
        let i = self
            .samples
            .iter()
            .position(|s| payload["sample_id"] == s.id)
            .ok_or("Unknown sample")?;
        let name = match payload.get("name") {
            Some(Value::Null) => None,
            Some(Value::String(value)) => {
                // Trim user-entered padding without silently dropping control characters.
                let name = value.trim_matches(|c: char| c.is_whitespace() && !c.is_control());
                validate_sample_name(name)?;
                (name != self.samples[i].original.name).then(|| name.to_owned())
            }
            _ => return Err("Expected a sample name or null".into()),
        };
        let old = std::mem::replace(&mut self.samples[i].display_name, name);
        let result = self.view_with_previous(previous);
        if result.is_err() {
            self.samples[i].display_name = old;
        }
        result
    }
    pub(crate) fn map_well(&mut self, payload: Value) -> Result<Value, String> {
        if self.fixed_source_plate() { return Err("Source plate is read-only".into()); }
        let i = self
            .samples
            .iter()
            .position(|s| payload["sample_id"] == s.id)
            .ok_or("Unknown sample")?;
        let location = match payload.get("location").ok_or("Missing location")? {
            Value::Null => None,
            v => {
                let l = Location::parse(
                    v["plate"].as_str().unwrap_or_default(),
                    v["well"].as_str().unwrap_or_default(),
                )
                .filter(Location::standard96)
                .ok_or("Expected plate and well A1–H12")?;
                if self
                    .samples
                    .iter()
                    .enumerate()
                    .any(|(j, s)| i != j && s.location().as_ref() == Some(&l))
                {
                    return Err("Well already occupied".into());
                }
                Some(l)
            }
        };
        let old = std::mem::replace(&mut self.samples[i].manual_location, location);
        let result = self.view();
        if result.is_err() {
            self.samples[i].manual_location = old;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    mod plate_templates;
    mod planned_import;
    mod specimen_templates;
    use super::*;
    use crate::model::{Channel, Dataset};
    use serde_json::json;
    fn dataset(n: usize) -> Dataset {
        Dataset {
            name: "A12.fcs".into(),
            channels: ["FITC-A", "PE-A"]
                .map(|c| Channel {
                    name: c.into(),
                    label: String::new(),
                    range: 1000.,
                })
                .into(),
            columns: vec![(0..n).map(|x| x as f32).collect(), vec![10.; n]],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        }
    }
    fn settings() -> Value {
        json!({"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
    }
    fn parent_child() -> Session {
        let mut s = Session::default();
        let w = s.add_dataset(dataset(240)).unwrap();
        let p = &w["active_plot_id"];
        s.dispatch("set_plot", json!({"plot_id":p,"settings":settings()}))
            .unwrap();
        let view=s.dispatch("add_gate",json!({"plot_id":p,"name":"parent","shape":{"type":"rectangle","x_min":12.,"x_max":169.,"y_min":0.,"y_max":11.}})).unwrap();
        let parent = &view["gates"][0]["id"];
        let w = s
            .dispatch(
                "create_plot",
                json!({"settings":settings(),"kind":"scatter","population_gate_id":parent}),
            )
            .unwrap();
        s.dispatch("add_gate",json!({"plot_id":w["active_plot_id"],"name":"child","parent_id":parent,"shape":{"type":"ellipse","cx":40.,"cy":10.,"rx":35.,"ry":3.,"angle":0.}})).unwrap();
        s
    }
    #[test]
    fn sample_name_is_project_metadata_with_stable_identity_and_selection() {
        let mut s = parent_child();
        let first = s.active_id.clone().unwrap();
        let second = s.add_dataset(dataset(90)).unwrap()["active_id"].clone();
        let mut expected = s.dispatch("select_sample", json!({"id": first})).unwrap();
        assert_eq!(expected["samples"][0]["name"], expected["samples"][1]["name"]);
        let raw = s.export_raw_events("fcs", true).unwrap();
        let unchanged = s.export_project().unwrap();

        // Rename an inactive sample with the same source name as the active one.
        let view = s.dispatch(
            "rename_sample",
            json!({"sample_id": second, "name": "  同名样本 B  "}),
        ).unwrap();
        expected["samples"][1]["display_name"] = json!("同名样本 B");
        assert_eq!(view, expected);
        let mut previous = plots::PreviousView::capture(&s, &view, None).unwrap();
        let delta = previous.dispatch(
            &mut s,
            "rename_sample",
            json!({"sample_id": first, "name": "样本 A"}),
        ).unwrap();
        expected["samples"][0]["display_name"] = json!("样本 A");
        assert_eq!(s.view().unwrap(), expected);
        assert_eq!(delta["samples"], expected["samples"]);
        assert!(delta["plot_views"].as_array().unwrap().iter().all(|p| p["data"]["reuse_plot"] == true));
        assert_eq!(s.export_raw_events("fcs", true).unwrap(), raw);

        let text = s.export_project().unwrap();
        let mut saved: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(saved["version"], 72);
        let mut restored = Session::default();
        let opened = restored.import_project(&text).unwrap();
        for field in ["active_id", "active_plot_id", "selected_gate", "gates", "statistics", "experiment_hierarchy"] {
            assert_eq!(opened[field], expected[field], "{field}");
        }
        assert_eq!(opened["samples"][0]["display_name"], "样本 A");
        assert_eq!(opened["samples"][1]["display_name"], "同名样本 B");
        assert_eq!(restored.samples[0].original.name, "A12.fcs");
        assert_eq!(restored.export_raw_events("fcs", true).unwrap(), raw);
        saved["version"] = json!(71);
        assert!(restored.import_project(&saved.to_string()).is_err());
        assert_eq!(restored.view().unwrap(), opened);

        s.dispatch("rename_sample", json!({"sample_id": first, "name": null})).unwrap();
        s.dispatch("rename_sample", json!({"sample_id": second, "name": "A12.fcs"})).unwrap();
        assert_eq!(s.export_project().unwrap(), unchanged);
    }
    #[test]
    fn sample_name_rejects_invalid_requests_and_project_fields_atomically() {
        let mut s = parent_child();
        let id = s.active_id.clone().unwrap();
        let limit = "细".repeat(120);
        s.dispatch("rename_sample", json!({"sample_id": id, "name": limit})).unwrap();
        let before = s.export_project().unwrap();
        let mut project: Value = serde_json::from_str(&before).unwrap();
        for value in [json!(""), json!(" "), json!("a\nb"), json!("\tname"), json!("细".repeat(121)), json!(42)] {
            assert!(s.dispatch("rename_sample", json!({"sample_id": id, "name": value})).is_err());
            project["session"]["samples"][0]["display_name"] = value;
            assert!(s.import_project(&project.to_string()).is_err());
        }
        assert!(s.dispatch("rename_sample", json!({"sample_id": id})).is_err());
        assert!(s.dispatch("rename_sample", json!({"sample_id": "missing", "name": "Other"})).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    #[test]
    fn plate_explicit_metadata_only_roundtrip() {
        let mut s = parent_child();
        let first = s.active_id.clone();
        let gates = s.samples[0].gates.clone();
        assert!(s.samples[0].location().is_none());
        let mut d = dataset(90);
        d.metadata.insert("$WELLID".into(), "b02".into());
        s.add_dataset(d.clone()).unwrap();
        assert!(s.samples[1].location().is_none());
        d.metadata.insert("$PLATEID".into(), "01".into());
        s.add_dataset(d.clone()).unwrap();
        assert_eq!(s.samples[2].location(), Location::parse("01", "B2"));
        d.metadata.insert("Plate".into(), "02".into());
        s.add_dataset(d).unwrap();
        assert!(s.samples[3].location().is_none());
        for w in ["A0", "A13", "B2", "H001", "I1", "2", "A+1"] {
            assert!(s
                .dispatch(
                    "map_well",
                    json!({"sample_id":first,"location":{"plate":"01","well":w}})
                )
                .is_err());
        }
        s.dispatch(
            "map_well",
            json!({"sample_id":first,"location":{"plate":"02","well":"h12"}}),
        )
        .unwrap();
        s.dispatch("select_sample", json!({"id":first})).unwrap();
        let mut other = Session::default();
        other.import_project(&s.export_project().unwrap()).unwrap();
        assert_eq!(other.samples[0].location(), Location::parse("02", "H12"));
        assert_eq!(other.samples[0].gates, gates);
        assert!(other.samples[0].original.metadata.is_empty());
        assert_eq!(other.samples[0].original.columns, dataset(240).columns);
    }
    #[test]
    fn local_limits_preserve_membership_and_full_statistics() {
        let mut s = parent_child();
        let view = s.view().unwrap();
        let masks = s.samples[0].masks().unwrap();
        let peer = s.samples[0].plots[0].clone();
        let gates = s.samples[0].gates.clone();
        for r in [
            json!({"x":[10.,40.]}),
            json!({"y":[5.,70.]}),
            json!({"x":[-2.,250.]}),
        ] {
            let changed=s.dispatch("set_plot_axes",json!({"plot_id":view["active_plot_id"],"settings":settings(),"display_ranges":r,"local_viewport":true})).unwrap();
            assert_eq!(peer, s.samples[0].plots[0]);
            assert_eq!(gates, s.samples[0].gates);
            assert_eq!(masks, s.samples[0].masks().unwrap());
            assert_eq!(view["statistics"], changed["statistics"]);
            assert_eq!(s.samples[0].original.columns, dataset(240).columns);
        }
    }
    #[test]
    fn template_reordered_channels_independent_parents_atomic_and_undoable() {
        let mut s = parent_child();
        let source = s.active_id.clone();
        let mut d = dataset(130);
        d.channels.reverse();
        d.columns.reverse();
        s.add_dataset(d.clone()).unwrap();
        let a = s.active_id.clone();
        s.add_dataset(dataset(60)).unwrap();
        let b = s.active_id.clone();
        d.channels[0].name = "absent".into();
        s.add_dataset(d).unwrap();
        let bad = s.active_id.clone();
        s.dispatch("select_sample", json!({"id":source})).unwrap();
        let old = s.export_project().unwrap();
        assert!(s
            .dispatch(
                "apply_template",
                json!({"source_id":source,"targets":[a,bad]})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), old);
        let w = s
            .dispatch(
                "apply_template",
                json!({"source_id":source,"targets":[a,b]}),
            )
            .unwrap();
        for (i, n) in [(0, 158), (1, 118), (2, 48)] {
            let g = &w["samples"][i]["gates"];
            assert_eq!(g[1]["parent_id"], g[0]["id"]);
            assert_eq!(g[0]["count"], n);
            let count = g[1]["count"].as_f64().unwrap();
            assert!(count > 0.);
            assert!(
                (g[1]["percent_parent"].as_f64().unwrap() - 100. * count / n as f64).abs() < 1e-9
            );
        }
        assert_ne!(s.samples[0].gates[0].id, s.samples[1].gates[0].id);
        let mut other = Session::default();
        other.import_project(&s.export_project().unwrap()).unwrap();
        assert_eq!(
            other.samples[2].masks().unwrap(),
            s.samples[2].masks().unwrap()
        );
        s.dispatch("select_sample", json!({"id":a})).unwrap();
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(s.samples[1].gates.is_empty());
        assert_eq!(s.samples[2].gates.len(), 2);
    }
    #[test]
    fn compensation_candidate_and_commit_match_without_side_effects() {
        let mut s = parent_child();
        let old = s.view().unwrap();
        let snapshot = s.export_project().unwrap();
        let input = json!({"source":0,"target":1,"percent":10.,"plot_id":old["active_plot_id"]});
        let draft = s
            .dispatch("preview_quick_workspace", input.clone())
            .unwrap();
        assert!(draft["workspace"].get("quick_comparison").is_none());
        assert_eq!(s.export_project().unwrap(), snapshot);
        let accepted = s.dispatch("quick_compensate", input).unwrap();
        assert_ne!(accepted["gates"][1]["count"], old["gates"][1]["count"]);
        for k in ["statistics", "plot_views", "gates"] {
            assert_eq!(draft["workspace"][k], accepted[k]);
        }
        assert_eq!(s.samples[0].original.columns, dataset(240).columns);
    }

    fn quick_fixture() -> (Session, Value, Vec<String>) {
        let mut session = Session::default();
        let mut data = dataset(1024);
        data.channels.push(Channel {
            name: "APC-A".into(),
            label: String::new(),
            range: 2000.,
        });
        data.columns.push((0..1024).map(|i| (2 * i) as f32).collect());
        let w = session.add_dataset(data).unwrap();
        let plot = &w["active_plot_id"];
        session.replace_post_gain(w["active_id"].as_str().unwrap(), Some(vec![1., 2., 1.])).unwrap();
        session.dispatch("set_plot", json!({"plot_id":plot, "settings":settings()})).unwrap();
        for (name, left, right, low, high) in [
            ("wide", -1., 1024., -500., 50.),
            ("middle", 100.5, 724.5, -500., 50.),
            ("empty after adjustment", 100.5, 724.5, 19., 21.),
        ] {
            session.dispatch("add_gate", json!({
                "plot_id":plot,"name":name,
                "shape":{"type":"rectangle","x_min":left,"x_max":right,"y_min":low,"y_max":high}
            })).unwrap();
        }
        let ids = session.active().unwrap().gates.iter().map(|g| g.id.clone()).collect();
        (session, json!({"source":0,"target":1,"percent":10.,"plot_id":plot}), ids)
    }

    #[test]
    fn ordinary_previews_match_private_commits_and_restore_original_buffers() {
        let (mut s, mut input, ids) = quick_fixture();
        s.dispatch("quick_compensate", input.clone()).unwrap();
        let active = s.active_id.clone();
        s.add_dataset(dataset(61)).unwrap();
        s.dispatch("select_sample", json!({"id":active})).unwrap();
        let snapshot = s.export_project().unwrap();
        let original_view = s.view().unwrap();
        let buffers = |s: &Session| {
            let sample = s.active().unwrap();
            (sample.original.columns[0].as_ptr(), sample.working.as_ref().unwrap().columns[1].as_ptr(),
                sample.data().columns[1].as_ptr())
        };
        let prior = buffers(&s);
        let history = s.compensation_history.len();
        for percent in [10., 24.1, 0.] {
            input["percent"] = json!(percent);
            let mut private = Session {
                samples: vec![s.active().unwrap().clone()],
                active_id: active.clone(),
                next_id: s.next_id,
                ..Default::default()
            };
            private.dispatch("quick_compensate", input.clone()).unwrap();
            let expected = private.multiplot_view(None, Some(plots::QuickPreview {
                visible: 2,
                comparison_gate_ids: Some([ids[0].clone(), ids[1].clone()]),
            })).unwrap();
            let mut preview = input.clone();
            preview["comparison_gate_ids"] = json!([ids[0], ids[1]]);
            let actual = s.dispatch("preview_quick_workspace", preview).unwrap();
            assert_eq!(actual["workspace"], expected);
            assert_eq!(buffers(&s), prior);
            assert_eq!(s.export_project().unwrap(), snapshot);
            assert_eq!(s.compensation_history.len(), history);
        }
        // Bad gains fail while staging. A missing parent fails in the renderer
        // after the temporary exchange. Both failures must leave the sample in
        // its original slot with all accepted observations and gains intact.
        let old_gains = s.samples[0].post_gain.replace(vec![1.]);
        assert!(s.dispatch("preview_quick_workspace", input.clone()).is_err());
        s.samples[0].post_gain = old_gains;
        assert_eq!(buffers(&s), prior);
        s.samples[0].gates[0].parent_id = Some("missing".into());
        assert!(s.dispatch("preview_quick_workspace", input).is_err());
        s.samples[0].gates[0].parent_id = None;
        assert_eq!(buffers(&s), prior);
        assert_eq!(s.export_project().unwrap(), snapshot);
        assert_eq!(s.view().unwrap(), original_view);
        assert_eq!(s.compensation_history.len(), history);
    }

    #[test]
    fn quick_comparison_matches_commit_even_when_counts_do_not_change() {
        let (mut s, input, ids) = quick_fixture();
        let before = s.view().unwrap();
        let snapshot = s.export_project().unwrap();
        let plain = s.dispatch("preview_quick_workspace", input.clone()).unwrap();
        let mut request = input.clone();
        // Neither gate is selected. Gate order is deliberately reversed.
        request["comparison_gate_ids"] = json!([ids[1], ids[0]]);
        let mut draft = s.dispatch("preview_quick_workspace", request).unwrap();
        let table = draft["workspace"].as_object_mut().unwrap().remove("quick_comparison").unwrap();
        assert_eq!(draft, plain);
        assert_eq!(s.export_project().unwrap(), snapshot);
        assert_eq!(s.view().unwrap(), before);
        assert_eq!(table.as_array().unwrap().len(), 2);
        assert_eq!(table[0]["gate_id"], ids[1]);
        assert_eq!(table[1]["gate_id"], ids[0]);
        assert_eq!(table[0]["count"], 624);
        assert_eq!(table[1]["count"], 1024);
        assert!(draft["workspace"]["plot"]["shown"].as_u64().unwrap() < 624);
        for row in table.as_array().unwrap() {
            let current = s.dispatch("population_statistics",
                json!({"sample_id":before["active_id"],"gate_id":row["gate_id"]})).unwrap();
            assert_eq!(current["count"], row["count"]);
            assert_eq!(current["statistics"][1]["mean"], 20.);
            assert_ne!(current["statistics"][1]["mean"], row["statistics"][1]["mean"]);
        }
        let accepted = s.dispatch("quick_compensate", input).unwrap();
        assert!(accepted.get("quick_comparison").is_none());
        for row in table.as_array().unwrap() {
            let expected = s.dispatch("population_statistics",
                json!({"sample_id":accepted["active_id"],"gate_id":row["gate_id"]})).unwrap();
            assert_eq!(row["count"], expected["count"]);
            assert_eq!(row["statistics"].as_array().unwrap().len(), 3);
            assert_eq!(row["statistics"], expected["statistics"]);
        }
        assert!((table[0]["statistics"][1]["mean"].as_f64().unwrap() + 62.5).abs() < 1e-5);
    }

    #[test]
    fn quick_comparison_preserves_empty_gate_and_selected_summary() {
        let (mut s, mut request, ids) = quick_fixture();
        assert_eq!(s.view().unwrap()["gates"][2]["count"], 624);
        request["comparison_gate_ids"] = json!([ids[0], ids[2]]);
        let draft = s.dispatch("preview_quick_workspace", request).unwrap();
        let view = &draft["workspace"];
        let empty = &view["quick_comparison"][1];
        assert_eq!(empty["gate_id"], view["selected_gate"]);
        assert_eq!(empty["count"], 0);
        assert_eq!(empty["statistics"], view["statistics"]);
        let stats = empty["statistics"].as_array().unwrap();
        assert_eq!(stats.len(), 3);
        for stat in stats {
            assert_eq!(stat["available"], true);
            assert_eq!(stat["count"], 0);
            assert_eq!(stat["valid_count"], 0);
            assert!(stat["mean"].is_null() && stat["median"].is_null());
        }
    }

    #[test]
    fn quick_comparison_is_preview_only_and_rejects_malformed_or_stale_requests() {
        let (mut s, mut input, ids) = quick_fixture();
        let before = s.view().unwrap();
        let snapshot = s.export_project().unwrap();
        for invalid in [
            Value::Null, json!(ids[0]), json!([]), json!([ids[0]]), json!(ids),
            json!([ids[0], ids[0]]), json!([ids[1], false]), json!([ids[0], "deleted"]),
        ] {
            input["comparison_gate_ids"] = invalid;
            assert!(s.dispatch("preview_quick_workspace", input.clone()).is_err());
        }
        input["comparison_gate_ids"] = json!([ids[0], ids[1]]);
        for command in ["resolve_quick_compensation", "preview_compensation", "quick_compensate"] {
            assert!(s.dispatch(command, input.clone()).is_err());
        }
        for stale in [Value::Null, json!(12), json!("deleted")] {
            input["plot_id"] = stale;
            assert!(s.dispatch("preview_quick_workspace", input.clone()).is_err());
        }
        input.as_object_mut().unwrap().remove("plot_id");
        assert!(s.dispatch("preview_quick_workspace", input).is_err());
        assert_eq!(s.export_project().unwrap(), snapshot);
        assert_eq!(s.view().unwrap(), before);
    }

    #[test]
    fn quick_comparison_requires_current_plot_parent_axes_and_visible_geometry() {
        let mut s = parent_child();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        let parent = s.active().unwrap().gates[0].id.clone();
        // Legacy ownerless gates are visible only for matching axes and parent.
        s.dispatch("add_gate", json!({"parent_id":parent,"name":"legacy",
            "shape":{"type":"rectangle","x_min":12.,"x_max":120.,"y_min":0.,"y_max":11.}})).unwrap();
        let ids: Vec<_> = s.active().unwrap().gates.iter().map(|g| g.id.clone()).collect();
        let input = json!({"source":0,"target":1,"percent":10.,"plot_id":plot,
            "comparison_gate_ids":[ids[1],ids[2]]});
        let draft = s.dispatch("preview_quick_workspace", input.clone()).unwrap();
        assert_eq!(draft["workspace"]["quick_comparison"][0]["gate_id"], ids[1]);
        let mut stale = input.clone();
        stale["plot_id"] = json!(s.active().unwrap().plots[0].id);
        assert!(s.dispatch("preview_quick_workspace", stale).is_err());
        for change in 0..5 {
            let mut bad = s.clone();
            let sample = &mut bad.samples[0];
            let gate = &mut sample.gates[2];
            match change {
                0 => gate.parent_id = None,
                1 => gate.geometry_mut().unwrap().owner_plot_id = Some(sample.plots[0].id.clone()),
                2 => gate.geometry_mut().unwrap().x = 1,
                3 => gate.geometry_mut().unwrap().y_transform = crate::session::PlotSettings::default().y_transform,
                _ => sample.plots[1].visible = false,
            }
            assert!(bad.dispatch("preview_quick_workspace", input.clone()).is_err());
        }
    }

    #[test]
    fn batch_view_matches_sequential_import_and_invalid_sample_rolls_back() {
        let mut s = parent_child();
        let old = s.export_project().unwrap();
        let history = s.edit_history_view();
        let mut invalid = dataset(500);
        invalid.columns.pop();
        assert!(s.import_fcs_batch(vec![dataset(300), invalid]).is_err());
        assert_eq!(s.export_project().unwrap(), old);
        assert_eq!(history, s.edit_history_view());
        let mut sequential = s.clone();
        let files = vec![dataset(200), dataset(320), dataset(240)];
        for d in &files {
            let mut convert = Session::default();
            convert.add_dataset(d.clone()).unwrap();
            let bytes = convert.export_raw_events("fcs", false).unwrap();
            sequential.import_fcs(&d.name, &bytes).unwrap();
        }
        let w = s.import_fcs_batch(files).unwrap();
        let expected = sequential.view().unwrap();
        for k in [
            "active_id",
            "plot_views",
            "gates",
            "statistics",
            "experiment_hierarchy",
        ] {
            assert_eq!(w[k], expected[k]);
        }
    }
}
