use super::{dataset, parent_child, Session};
use crate::annotations::Annotations;
use serde_json::{json, Value};
use std::collections::HashSet;

const PREVIEW: &str = "preview_plate_templates";
const APPLY: &str = "apply_plate_templates";

fn plate() -> Session {
    let mut s = parent_child();
    for i in 1..7 {
        let mut d = dataset(80 + i);
        if i == 3 {
            d.channels[0].label = "Other marker".into();
            d.channels.reverse();
            d.columns.reverse();
        }
        s.add_dataset(d).unwrap();
    }
    s.samples[1].plots[0].name = "Second template".into();
    let source = s.samples[0].id.clone();
    s.replace_post_gain(&source, Some(vec![2., 1.])).unwrap();
    for i in [0, 3] {
        s.samples[i].annotations = Some(Annotations {
            note: format!("note-{i}"),
            keywords: [("Run".into(), i.to_string())].into(),
            ..Default::default()
        });
    }
    s
}

fn request(s: &Session, sources: &[usize], targets: &[usize]) -> Value {
    let sources: Vec<_> = sources
        .iter()
        .map(|&i| {
            let id = &s.samples[i].id;
            let template = s.export_template(json!({"sample_id":id})).unwrap();
            json!({"sample_id":id,"template":template})
        })
        .collect();
    let targets: Vec<_> = targets.iter().map(|&i| &s.samples[i].id).collect();
    json!({"sources":sources,"targets":targets})
}

fn reject(s: &mut Session, payload: &Value) {
    let before = serde_json::to_value(&s).unwrap();
    let history = (s.edit_sequence, s.edit_history.len(), s.edit_future.len());
    for command in [PREVIEW, APPLY] {
        assert!(s.dispatch(command, payload.clone()).is_err(), "{command}");
        assert_eq!(serde_json::to_value(&s).unwrap(), before);
        assert_eq!(
            (s.edit_sequence, s.edit_history.len(), s.edit_future.len()),
            history
        );
    }
}

#[test]
fn cycles_in_copied_order_and_keeps_identity_gains_and_per_sample_undo() {
    let mut s = plate();
    let targets = [5, 3, 4, 2, 6];
    let payload = request(&s, &[1, 0], &targets);
    let original = s.clone();
    let preview = s.dispatch(PREVIEW, payload.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(&s).unwrap(),
        serde_json::to_value(&original).unwrap()
    );
    assert_eq!(s.edit_sequence, original.edit_sequence);
    assert_eq!(preview["rows"].as_array().unwrap().len(), targets.len());
    for (i, &index) in targets.iter().enumerate() {
        let source = &s.samples[[1, 0][i % 2]];
        let row = &preview["rows"][i];
        assert_eq!(row["source_id"], source.id);
        assert_eq!(row["sample_id"], s.samples[index].id);
        assert_eq!(row["plot_count"], source.plots.len());
        assert_eq!(row["gate_count"], source.gates.len());
        assert_eq!(row["plots_after"], row["plot_count"]);
        assert_eq!(row["gates_after"], row["gate_count"]);
        assert_eq!(row["keyword_changes"], json!([]));
    }
    let row = &preview["rows"][1];
    assert_eq!(
        row["gain_changes"],
        json!([{"channel":"FITC-A","before":1.,"after":2.}])
    );
    assert_eq!(
        row["label_mismatches"],
        json!([{"channel":"FITC-A","source_label":"","target_label":"Other marker"}])
    );
    let view = s.dispatch(APPLY, payload).unwrap();
    assert_eq!(
        view["active_id"],
        original.active_id.as_ref().unwrap().as_str()
    );
    assert_eq!(
        s.edit_sequence,
        original.edit_sequence + targets.len() as u64
    );
    assert_eq!(s.samples[3].post_gain, Some(vec![1., 2.]));
    assert_eq!(
        s.samples[3].gates[1].parent_id.as_ref(),
        Some(&s.samples[3].gates[0].id)
    );
    assert_eq!(s.samples[6].plots[0].name, "Second template");
    assert_eq!(s.samples[6].post_gain, None);
    let mut ids = HashSet::new();
    for (new, old) in s.samples.iter().zip(&original.samples) {
        assert_eq!(new.original.columns, old.original.columns);
        assert_eq!(new.annotations, old.annotations);
        assert_eq!(new.compensation_state, old.compensation_state);
        for id in new
            .plots
            .iter()
            .map(|p| &p.id)
            .chain(new.gates.iter().map(|g| &g.id))
        {
            assert!(ids.insert(id));
        }
    }
    for i in 0..2 {
        assert_eq!(s.samples[i].plots, original.samples[i].plots);
        assert_eq!(s.samples[i].gates, original.samples[i].gates);
    }
    s.dispatch("select_sample", json!({"id":s.samples[3].id}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[3].plots, original.samples[3].plots);
    assert_eq!(s.samples[3].gates, original.samples[3].gates);
    assert_eq!(s.samples[3].post_gain, None);
    assert_eq!(s.samples[2].gates.len(), 2);
}

#[test]
fn checks_every_snapshot_and_id_on_preview_and_apply() {
    let mut s = plate();
    let valid = request(&s, &[0, 1], &[2, 3]);
    s.dispatch(PREVIEW, valid.clone()).unwrap();
    for bad in [
        request(&s, &[], &[2]),
        request(&s, &[0], &[]),
        request(&s, &[0, 0], &[2]),
        request(&s, &[0], &[2, 2]),
        request(&s, &[0, 1], &[2, 1]),
    ] {
        reject(&mut s, &bad);
    }
    let mut unknown = valid.clone();
    unknown["targets"][1] = json!("not-loaded");
    reject(&mut s, &unknown);
    for (key, value) in [
        ("keywords", json!({"Run":"1"})),
        ("notes", json!("n")),
        ("version", json!(3)),
        ("plots", json!([])),
    ] {
        let mut tampered = valid.clone();
        tampered["sources"][1]["template"][key] = value;
        reject(&mut s, &tampered);
    }
    let mut incomplete = valid.clone();
    incomplete["sources"][0]["template"]
        .as_object_mut()
        .unwrap()
        .remove("labels");
    reject(&mut s, &incomplete);
    // Recheck even a copied source beyond the last selected target.
    let short = request(&s, &[0, 1], &[2]);
    s.samples[1].plots[0].name = "Changed".into();
    reject(&mut s, &valid);
    reject(&mut s, &short);
}

#[test]
fn javascript_number_roundtrip_is_valid_but_coordinate_changes_are_not() {
    let mut s = plate();
    use crate::{gates::Shape, session::GateDefinition};
    let GateDefinition::Geometry(g) = &mut s.samples[0].gates[0].definition else {
        panic!()
    };
    let Shape::Rectangle { y_min, .. } = &mut g.shape else {
        panic!()
    };
    *y_min = -0.;
    let mut copied = request(&s, &[0], &[2]);
    let template = &mut copied["sources"][0]["template"];
    // JSON.stringify emits integers for these floating-point fields.
    template["gates"][0]["shape"]["x_min"] = json!(12);
    template["gates"][0]["shape"]["y_min"] = json!(0);
    template["post_gain"] = json!([2, 1]);
    let copied: Value = serde_json::from_str(&copied.to_string()).unwrap();
    s.dispatch(PREVIEW, copied.clone()).unwrap();
    let mut stale = copied.clone();
    stale["sources"][0]["template"]["post_gain"][0] = json!(2.0000000000000004);
    reject(&mut s, &stale);
    let mut stale = copied.clone();
    stale["sources"][0]["template"]["gates"][0]["shape"]["x_min"] = json!(12.000000000000002);
    reject(&mut s, &stale);
    s.dispatch(APPLY, copied).unwrap();
}

#[test]
fn implicit_and_explicit_specimens_must_not_span_targets() {
    let mut s = plate();
    let payload = request(&s, &[0, 1], &[2, 3]);
    s.samples[3].compensation_group = "Other".into();
    reject(&mut s, &payload);
    s.samples[3].compensation_group = s.samples[2].compensation_group.clone();
    let mut h = s.resolved_experiment_hierarchy();
    let mut extra = h.specimen_for(&s.samples[3].id).unwrap().clone();
    let id = s.samples[3].id.clone();
    h.nodes
        .iter_mut()
        .for_each(|n| n.sample_ids.retain(|sid| sid != &id));
    extra.id = "new-specimen".into();
    extra.name = "Other".into();
    extra.sample_ids = vec![id];
    h.nodes.push(extra);
    s.experiment_hierarchy = Some(h);
    reject(&mut s, &payload);
    let valid = request(&s, &[0, 1], &[2, 4]);
    s.dispatch(APPLY, valid).unwrap();
}

#[test]
fn rejects_controls_and_spectrum_sources_and_targets() {
    let s = plate();
    let payload = request(&s, &[0, 1], &[2, 3]);
    for i in [1, 3] {
        let mut altered = s.clone();
        altered.samples[i].compensation_control = true;
        reject(&mut altered, &payload);
        let mut altered = s.clone();
        altered.samples[i].plots[0].kind = "spectrum".into();
        reject(&mut altered, &payload);
    }
}

#[test]
fn late_failure_never_applies_an_earlier_template() {
    let mut s = plate();
    let payload = request(&s, &[1, 0], &[2, 3]);
    s.samples[3].original.channels[1].name = "Missing".into();
    reject(&mut s, &payload);
    s.samples[3].original.channels[1].name = "FITC-A".into();
    s.samples[3].original.columns[1][23] = f32::MAX;
    let err = s.dispatch(APPLY, payload.clone()).unwrap_err();
    assert!(err.contains("precision range"), "{err}");
    reject(&mut s, &payload);
}
