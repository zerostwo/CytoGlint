use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

const REPLACE: &str = "replace_sample_analysis";

fn data(events: usize) -> Dataset {
    Dataset {
        name: format!("{events}.fcs"),
        channels: ["FITC-A", "PE-A", "APC-A"]
            .map(|name| Channel {
                name: name.into(),
                label: format!("marker {name}"),
                range: 1000.,
            })
            .into(),
        columns: vec![
            (0..events).map(|i| i as f32).collect(),
            vec![10.; events],
            vec![50.; events],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}

fn matrix(s: &mut Session, x: usize, y: usize, spill: f64) {
    s.dispatch(
        "compensate",
        json!({"method":"compensation","channels":[x,y],"matrix":[[1.,0.],[spill,1.]]}),
    )
    .unwrap();
}

fn gain(s: &mut Session, gains: &[f64]) {
    let sample = s.active().unwrap();
    let names: Vec<_> = sample
        .data()
        .channels
        .iter()
        .map(|c| c.name.clone())
        .collect();
    s.dispatch(
        "set_post_gain",
        json!({"sample_id":sample.id,"channels":names,"gains":gains}),
    )
    .unwrap();
}

fn add_gate(s: &mut Session, name: &str) {
    let plot = s.active().unwrap().active_plot_id.clone();
    s.dispatch("add_gate", json!({"plot_id":plot,"name":name,"shape":{"type":"rectangle","x_min":12.,"x_max":169.,"y_min":0.,"y_max":11.}})).unwrap();
}

fn setup() -> Session {
    let mut s = Session::default();
    let v = s.add_dataset(data(181)).unwrap();
    let settings = json!({"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100});
    s.dispatch(
        "set_plot",
        json!({"plot_id":v["active_plot_id"],"settings":settings}),
    )
    .unwrap();
    add_gate(&mut s, "parent");
    let gate = s.active().unwrap().gates[0].id.clone();
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","population_gate_id":gate,"settings":settings}),
    )
    .unwrap();
    s.dispatch("add_gate", json!({"plot_id":s.active().unwrap().active_plot_id,"name":"child","shape":{"type":"range","min":20.,"max":60.}})).unwrap();
    gain(&mut s, &[1., 1., 3.]);
    matrix(&mut s, 0, 1, 0.25);

    // The donor gain on APC-A is intentionally inapplicable here.
    let mut reversed = data(140);
    reversed.columns.pop();
    reversed.channels.pop();
    reversed.columns.reverse();
    reversed.channels.reverse();
    s.add_dataset(reversed).unwrap();
    add_gate(&mut s, "old");
    matrix(&mut s, 1, 0, 0.1);
    gain(&mut s, &[1., 2.]);
    s.add_dataset(data(35)).unwrap();
    s.add_dataset(data(30)).unwrap();
    s
}

fn request(s: &Session) -> Value {
    json!({"source_id":s.samples[0].id,"targets":[s.samples[1].id,s.samples[2].id]})
}

fn samples(s: &Session) -> Value {
    serde_json::from_str::<Value>(&s.export_project().unwrap()).unwrap()["session"]["samples"]
        .clone()
}

fn reject(s: &mut Session, cmd: &str, input: Value) -> String {
    let before = s.export_project().unwrap();
    let view = s.view().unwrap();
    let history = format!(
        "{:?}",
        (
            &s.edit_history,
            &s.edit_future,
            &s.compensation_history,
            &s.compensation_future
        )
    );
    let message = s.dispatch(cmd, input).unwrap_err();
    assert_eq!(before, s.export_project().unwrap());
    assert_eq!(view, s.view().unwrap());
    assert_eq!(
        history,
        format!(
            "{:?}",
            (
                &s.edit_history,
                &s.edit_future,
                &s.compensation_history,
                &s.compensation_future
            )
        )
    );
    message
}

#[test]
fn one_edit_replaces_all_targets_reorders_detectors_and_rebuilds_downstream_values() {
    let mut s = setup();
    let before = samples(&s);
    let previous = s.edit_history.len();
    let other = s.compensation_history.len();
    let view = s.dispatch(REPLACE, request(&s)).unwrap();
    assert_eq!(view, s.view().unwrap());
    assert_eq!(s.edit_history.len(), previous + 1);
    assert_eq!(s.compensation_history.len(), other);
    assert_eq!(view["edit_history"]["undo_label"], REPLACE);
    let after = samples(&s);
    for i in [0, 3] {
        assert_eq!(after[i], before[i]);
    }
    for i in [1, 2] {
        let target = &s.samples[i];
        assert_eq!(after[i]["original"], before[i]["original"]);
        assert_eq!(after[i]["post_gain"], before[i]["post_gain"]);
        assert_eq!(target.gates.len(), 2);
        assert_eq!(target.plots.len(), 2);
        assert_eq!(
            target.plots[1].population_gate_id.as_ref(),
            Some(&target.gates[0].id)
        );
        assert_eq!(
            target.gates[1].parent_id.as_ref(),
            Some(&target.gates[0].id)
        );
        assert_ne!(target.gates[0].id, s.samples[0].gates[0].id);
        assert_eq!(target.gates[0].name, "parent");
    }
    assert_eq!(
        s.samples[1].compensation_state.as_ref().unwrap().channels,
        [1, 0]
    );
    assert_eq!(s.samples[1].plots[0].settings.x, 1);
    assert_eq!(s.samples[1].data().columns[0][20], 5.);
    assert_eq!(s.samples[1].data().columns[1][20], 40.);
    assert_eq!(view["samples"][1]["gates"][0]["count"], 35);
    assert_eq!(view["samples"][2]["gates"][0]["count"], 23);

    // The edit is attached to each target, including after a sample switch.
    s.dispatch("select_sample", json!({"id":s.samples[2].id}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(samples(&s), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(samples(&s), after);
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(samples(&restored), after);
    assert_eq!(
        restored.samples[1].masks().unwrap(),
        s.samples[1].masks().unwrap()
    );
}

#[test]
fn repeat_and_uncompensated_source_clear_old_matrix_and_gates_without_losing_prior_undo() {
    let mut s = setup();
    let old = samples(&s);
    s.dispatch(REPLACE, request(&s)).unwrap();
    let first = samples(&s);
    s.dispatch(REPLACE, request(&s)).unwrap();
    let second = samples(&s);
    assert_ne!(first[1]["plots"][0]["id"], second[1]["plots"][0]["id"]);
    assert_eq!(s.samples[1].gates.len(), 2);
    let mut input = request(&s);
    input["source_id"] = json!(s.samples[3].id);
    s.dispatch(REPLACE, input).unwrap();
    for i in [1, 2] {
        assert!(s.samples[i].compensation_state.is_none());
        assert!(s.samples[i].gates.is_empty());
        assert_eq!(s.samples[i].plots.len(), 1);
    }
    assert_eq!(s.samples[1].data().columns[0][20], 10.);
    assert_eq!(s.samples[1].data().columns[1][20], 40.);
    for expected in [second, first, old] {
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(samples(&s), expected);
    }
}

#[test]
fn compatibility_failure_even_on_last_target_leaves_workspace_and_history_intact() {
    let base = setup();
    let req = request(&base);
    for problem in [
        "label",
        "missing",
        "ambiguous",
        "matrix-only label",
        "matrix-only missing",
        "singular",
        "linked",
        "control",
        "unknown layer",
    ] {
        let mut s = base.clone();
        match problem {
            "label" => s.samples[2].original.channels[1].label = "wrong".into(),
            "missing" => s.samples[2].original.channels[1].name = "missing".into(),
            "ambiguous" => s.samples[2].original.channels[2].name = "FITC-A".into(),
            "matrix-only label" | "matrix-only missing" => {
                s.dispatch("select_sample", json!({"id":s.samples[0].id}))
                    .unwrap();
                matrix(&mut s, 0, 2, 0.25);
                if problem == "matrix-only label" {
                    s.samples[2].original.channels[2].label = "wrong".into();
                }
            }
            "singular" => {
                s.samples[0].compensation_state.as_mut().unwrap().matrix =
                    vec![vec![1., 1.], vec![1., 1.]];
            }
            "linked" => s.samples[2].compensation_source_id = Some(s.samples[0].id.clone()),
            "control" => s.samples[2].compensation_control = true,
            _ => s.samples[2].legacy_working = true,
        }
        let mut input = req.clone();
        if problem == "matrix-only label" {
            input["targets"] = json!([s.samples[3].id, s.samples[2].id]);
        }
        let err = reject(&mut s, REPLACE, input);
        if problem.contains("label") {
            assert!(err.contains("marker"), "{err}");
        }
    }
    let mut s = base;
    for ids in [
        json!([]),
        json!(["missing"]),
        json!([s.samples[0].id]),
        json!([s.samples[1].id, s.samples[1].id]),
    ] {
        let mut input = req.clone();
        input["targets"] = ids;
        reject(&mut s, REPLACE, input);
    }
}

#[test]
fn independent_compensation_changes_cannot_be_erased_by_out_of_order_undo() {
    let mut s = setup();
    let before = samples(&s);
    s.dispatch(REPLACE, request(&s)).unwrap();
    let after = samples(&s);
    reject(&mut s, "undo_compensation", json!({}));
    s.dispatch("select_sample", json!({"id":s.samples[2].id}))
        .unwrap();
    matrix(&mut s, 0, 1, 0.5);
    reject(&mut s, "undo_edit", json!({}));
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(samples(&s), after);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(samples(&s), before);
    reject(&mut s, "redo_compensation", json!({}));
    s.dispatch("redo_edit", json!({})).unwrap();
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(
        s.samples[2].compensation_state.as_ref().unwrap().matrix[1][0],
        0.5
    );
}

#[test]
fn last_gain_overflow_rolls_back_staged_graphs_without_installing_new_events() {
    let mut s = setup();
    s.dispatch("select_sample", json!({"id":s.samples[2].id}))
        .unwrap();
    s.samples[2].original.columns[0][0] = 0.75 * f32::MAX;
    gain(&mut s, &[1., 8., 1.]);
    let input = request(&s);
    let message = reject(&mut s, REPLACE, input);
    assert!(message.contains("precision range"), "{message}");
}

#[test]
fn cannot_undo_a_batch_over_a_newer_edit_in_another_target() {
    let mut s = setup();
    let before = samples(&s);
    s.dispatch(REPLACE, request(&s)).unwrap();
    let first = s.samples[1].id.clone();
    let second = s.samples[2].id.clone();
    s.dispatch("select_sample", json!({"id":second})).unwrap();
    s.dispatch(
        "set_gate",
        json!({"id":s.samples[2].gates[0].id,"name":"later"}),
    )
    .unwrap();
    s.dispatch("select_sample", json!({"id":first})).unwrap();
    assert!(reject(&mut s, "undo_edit", json!({})).contains("newer edits"));
    s.dispatch("select_sample", json!({"id":second})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(samples(&s), before);
}

#[test]
fn ordinary_ncf_working_graph_can_change_without_replacing_acquisition_identity() {
    let mut s = setup();
    for (i, sample) in s.samples.iter_mut().enumerate() {
        sample
            .original
            .metadata
            .insert("FLOWFORGE_NCF_SD".into(), i.to_string());
        sample
            .original
            .metadata
            .insert("FLOWFORGE_NCF_SC".into(), "8".into());
        sample
            .original
            .metadata
            .insert("FLOWFORGE_INPUT".into(), "synthetic".into());
    }
    let before = samples(&s);
    let input = json!({"source_id":s.samples[0].id,"targets":[s.samples[2].id]});
    s.dispatch(REPLACE, input).unwrap();
    let after = samples(&s);
    for i in [0, 1, 3] {
        assert_eq!(before[i], after[i]);
    }
    assert_eq!(before[2]["original"], after[2]["original"]);
    assert_eq!(after[2]["gates"].as_array().unwrap().len(), 2);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(samples(&s), before);
}
