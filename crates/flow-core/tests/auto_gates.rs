use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn tube(name: &str, primary: usize, events: usize) -> Dataset {
    let channels = ["FL1-A", "FL2-H", "FSC-A", "SSC-A"]
        .into_iter()
        .map(|name| Channel {
            name: name.into(),
            label: String::new(),
            range: 100_000.,
        })
        .collect();
    let mut columns = vec![Vec::new(); 4];
    for i in 0..events {
        let x = (i * 7919 % 104729) as f32 / 104729.;
        let y = (i * 19417 % 104723) as f32 / 104723.;
        let source = if i % 2 == 0 {
            25_000. + x * 2000.
        } else {
            90. + x * 20.
        };
        columns[0].push(match primary {
            0 => source,
            1 => source * 0.1,
            _ => 100.,
        });
        columns[1].push(match primary {
            0 => source * 0.2,
            1 => source,
            _ => 100.,
        });
        columns[2].push(800. + x * 400.);
        columns[3].push(480. + y * 240.);
    }
    Dataset {
        name: name.into(),
        channels,
        columns,
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    }
}

fn setup(shared: bool, events: usize) -> (Session, Value) {
    let mut s = Session::default();
    for (i, name) in ["Control A", "Control H", "Unstained", "Target"]
        .iter()
        .enumerate()
    {
        s.add_dataset(tube(name, i, events)).unwrap();
    }
    let mut input = json!({"target_sample_id":s.active_id,"controls":[
        {"parameter":"FL1-A","sample_id":s.samples[0].id,"positive_gate_id":"","negative_gate_id":null,"statistic":"median"},
        {"parameter":"FL2-H","sample_id":s.samples[1].id,"positive_gate_id":"","negative_gate_id":null,"statistic":"mean"}]});
    if shared {
        input["universal_negative"] = json!({"sample_id":s.samples[2].id,"gate_id":""});
    }
    (s, input)
}

fn state(s: &Session) -> Value {
    json!({"session":s,"history":s.edit_window_history,"future":s.edit_window_future,
        "edit":s.edit_sequence,"all_edits":s.edit_history.len(),"all_future":s.edit_future.len(),
        "compensation":s.compensation_history.len(),"redo_compensation":s.compensation_future.len()})
}
fn preview(s: &mut Session, input: &Value) -> Value {
    let before = state(s);
    let response = s
        .dispatch("preview_auto_gates", json!({"input":input}))
        .unwrap();
    assert_eq!(state(s), before);
    assert_eq!(response["base"].as_str().unwrap().len(), 64);
    response
}
fn commit(s: &mut Session, input: &Value, review: &Value) {
    let result = s
        .dispatch(
            "apply_auto_gates",
            json!({"input":input,"base":review["base"]}),
        )
        .unwrap();
    assert_eq!(result["auto_gates"], *review);
    assert_eq!(result["active_id"], input["target_sample_id"]);
    assert_eq!(
        s.dispatch("calculate_auto_compensation", review["input"].clone())
            .unwrap(),
        review["report"]
    );
}
fn reject(s: &mut Session, cmd: &str, payload: Value) -> String {
    let opening = state(s);
    let error = s.dispatch(cmd, payload).unwrap_err();
    assert_eq!(state(s), opening);
    error
}

#[test]
fn batch_matches_single_tube_fits_without_applying_the_matrix() {
    let (mut s, input) = setup(false, 4000);
    let opening = s.clone();
    let p = preview(&mut s, &input);
    assert_eq!(p["rows"].as_array().unwrap().len(), 2);
    for (i, mode) in ["area", "height"].iter().enumerate() {
        let row = &p["rows"][i];
        assert_eq!(row["sample_id"], s.samples[i].id);
        let single = s
            .dispatch(
                "propose_control_gates",
                json!({
                    "sample_id":s.samples[i].id,"source_parameter":row["parameter"],"mode":mode,
                    "inspection_parameters":[p["rows"][1-i]["parameter"]]
                }),
            )
            .unwrap();
        assert_eq!(row["proposal"], single);
        assert_eq!(single["stain"]["status"], "fitted");
        for key in ["positive_events", "negative_events"] {
            assert_eq!(p["report"]["populations"][i][key], single[key]);
        }
    }
    let m = &p["report"]["matrix"];
    assert!((m[1][0].as_f64().unwrap() - 0.2).abs() < 1e-6);
    assert!((m[0][1].as_f64().unwrap() - 0.1).abs() < 1e-6);
    commit(&mut s, &input, &p);
    assert_eq!(s.edit_history.len(), 1);
    assert_eq!(s.edit_window_history.len(), 1);
    assert!(s.compensation_history.is_empty());
    for (i, sample) in s.samples.iter().enumerate() {
        assert_eq!(sample.original.columns, opening.samples[i].original.columns);
        assert!(sample.compensation_state.is_none() && sample.auto_compensation.is_none());
        assert_eq!(sample.control_gate_groups.len(), usize::from(i < 2));
    }
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(
        reopened
            .dispatch("calculate_auto_compensation", p["input"].clone())
            .unwrap(),
        p["report"]
    );
    let again = preview(&mut s, &input);
    assert!(again["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["proposal"].is_null()));
    assert_eq!(again["input"], p["input"]);
    let before = state(&s);
    commit(&mut s, &input, &again);
    assert_eq!(state(&s), before);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s
        .samples
        .iter()
        .all(|x| x.gates.is_empty() && x.plots.len() == 1 && x.control_gate_groups.is_empty()));
    s.dispatch("redo_edit", json!({})).unwrap();
    s.dispatch("select_sample", json!({"id":input["target_sample_id"]}))
        .unwrap();
    assert_eq!(s.export_project().unwrap(), saved);
}

#[test]
fn universal_negative_uses_one_editable_ordinary_main_and_no_spectral_plots() {
    let (mut s, input) = setup(true, 10);
    let p = preview(&mut s, &input);
    assert_eq!(p["rows"].as_array().unwrap().len(), 3);
    let unstained = &p["rows"][2];
    assert_eq!(unstained["parameter"], Value::Null);
    assert_eq!(unstained["proposal"]["stain"]["status"], "not_applicable");
    commit(&mut s, &input, &p);
    let negative = &s.samples[2];
    assert_eq!(negative.gates.len(), 1);
    assert_eq!(negative.gates[0].name, "Main");
    assert_eq!(negative.plots.len(), 2);
    assert_eq!(negative.plots[1].kind, "density");
    assert!(negative.control_gate_groups.is_empty());
    assert_eq!(
        p["input"]["universal_negative"]["gate_id"],
        negative.gates[0].id
    );
    for i in 0..2 {
        assert!(p["input"]["controls"][i]["negative_gate_id"].is_null());
        assert_eq!(
            p["report"]["populations"][i]["negative_gate_id"],
            negative.gates[0].id
        );
        assert_eq!(p["report"]["populations"][i]["negative_events"], 10);
    }
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    let reused = preview(&mut restored, &p["input"]);
    assert!(reused["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["proposal"].is_null()));
    assert_eq!(reused["report"], p["report"]);
    s.dispatch("select_sample", json!({"id":negative.id}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.samples.iter().all(|x| x.gates.is_empty()));
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.samples[2].gates.len(), 1);
}

#[test]
fn explicit_manual_sides_win_and_unknown_roles_are_not_inferred_from_names() {
    let (mut s, mut input) = setup(false, 10);
    let mut selected = vec![];
    for i in 0..2 {
        let id = s.samples[i].plots[0].id.clone();
        s.dispatch("set_plot",json!({"plot_id":id,"kind":"histogram","settings":{
            "x":i,"y":i,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100
        }})).unwrap();
        let (min, max) = if i == 0 { (20000, 30000) } else { (0, 120) };
        s.dispatch(
            "add_gate",
            json!({"plot_id":id,"name":"Positive",
            "shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
        selected.push(s.samples[i].gates[0].clone());
    }
    s.dispatch("select_sample", json!({"id":input["target_sample_id"]}))
        .unwrap();
    assert!(reject(&mut s, "preview_auto_gates", json!({"input":input}))
        .contains("existing control populations"));
    input["controls"][0]["positive_gate_id"] = json!(selected[0].id);
    input["controls"][1]["negative_gate_id"] = json!(selected[1].id);
    let p = preview(&mut s, &input);
    commit(&mut s, &input, &p);
    for i in 0..2 {
        assert_eq!(s.samples[i].gates[0], selected[i]);
        assert_eq!(s.samples[i].control_gate_groups.len(), 1);
    }
    assert_eq!(
        p["input"]["controls"][0]["positive_gate_id"],
        selected[0].id
    );
    assert_eq!(
        p["input"]["controls"][1]["negative_gate_id"],
        selected[1].id
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    for i in 0..2 {
        assert_eq!(s.samples[i].gates, [selected[i].clone()]);
    }
}

#[test]
fn late_failure_stale_input_and_replayed_or_forged_outputs_are_atomic() {
    let (mut s, input) = setup(false, 10);
    let p = preview(&mut s, &input);
    let req = json!({"input":input,"base":p["base"]});
    let mut wrong = req.clone();
    wrong["input"]["controls"][0]["statistic"] = json!("mean");
    for payload in [
        json!({"input":input}),
        json!({"base":"forged","input":input}),
        wrong,
        json!({"input":input,"base":p["base"],"rows":p["rows"]}),
        json!({"input":p["input"],"base":p["base"]}),
    ] {
        reject(&mut s, "apply_auto_gates", payload);
    }
    reject(&mut s, "preview_auto_gates", req.clone());
    let mut changed = s.clone();
    let pid = &changed.samples[3].plots[0].id;
    changed
        .dispatch(
            "add_gate",
            json!({"plot_id":pid,"name":"Changed","shape":{"type":"range","min":1,"max":20}}),
        )
        .unwrap();
    assert!(reject(&mut changed, "apply_auto_gates", req.clone()).contains("Preview again"));
    let mut failing = s.clone();
    failing.samples[1].original.columns[1].fill(50.);
    for (cmd, payload) in [
        ("preview_auto_gates", json!({"input":input})),
        ("apply_auto_gates", req.clone()),
    ] {
        assert!(reject(&mut failing, cmd, payload).contains("contain events"));
    }
    commit(&mut s, &input, &p);
    reject(&mut s, "apply_auto_gates", req);
}

#[test]
fn a_newer_peer_edit_blocks_batch_undo_and_a_branched_peer_discards_batch_redo() {
    let (mut s, input) = setup(false, 10);
    let p = preview(&mut s, &input);
    commit(&mut s, &input, &p);
    let extra = json!({"plot_id":s.samples[1].plots[0].id,"name":"Later","shape":{"type":"range","min":20,"max":120}});
    s.dispatch("add_gate", extra.clone()).unwrap();
    s.dispatch("select_sample", json!({"id":s.samples[0].id}))
        .unwrap();
    assert!(reject(&mut s, "undo_edit", json!({})).contains("newer edits"));
    s.dispatch("select_sample", json!({"id":s.samples[1].id}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.edit_future.len(), 2);
    s.dispatch("add_gate", extra).unwrap();
    assert!(s.edit_future.is_empty());
    s.dispatch("select_sample", json!({"id":s.samples[0].id}))
        .unwrap();
    reject(&mut s, "redo_edit", json!({}));
    assert!(s.samples[0].gates.is_empty());
    assert_eq!(s.samples[1].gates.len(), 1);
}

#[test]
fn one_role_pair_is_reused_ambiguous_pairs_need_an_explicit_selection() {
    let (mut s, mut input) = setup(false, 10);
    let first = json!({"sample_id":s.samples[0].id,"source_parameter":"FL1-A","mode":"area"});
    let one = s.dispatch("apply_control_gates", first.clone()).unwrap();
    let set = &one["generated_control_gates"];
    let target = input["target_sample_id"].clone();
    s.dispatch("select_sample", json!({"id":target})).unwrap();
    let review = preview(&mut s, &input);
    assert!(review["rows"][0]["proposal"].is_null());
    assert!(review["rows"][1]["proposal"].is_object());
    for side in ["negative_gate_id", "positive_gate_id"] {
        assert_eq!(review["input"]["controls"][0][side], set[side]);
    }
    let existing = serde_json::to_value(&s.samples[0]).unwrap();
    commit(&mut s, &input, &review);
    assert_eq!(serde_json::to_value(&s.samples[0]).unwrap(), existing);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(serde_json::to_value(&s.samples[0]).unwrap(), existing);
    assert!(s.samples[1].gates.is_empty());

    s.dispatch("apply_control_gates", first).unwrap();
    s.dispatch("select_sample", json!({"id":target})).unwrap();
    assert!(reject(&mut s, "preview_auto_gates", json!({"input":input}))
        .contains("existing control populations"));
    input["controls"][0] = review["input"]["controls"][0].clone();
    let explicit = preview(&mut s, &input);
    assert!(explicit["rows"][0]["proposal"].is_null());
    assert_eq!(explicit["input"]["controls"][0], input["controls"][0]);
    commit(&mut s, &input, &explicit);
    assert_eq!(s.samples[0].control_gate_groups.len(), 2);
}

#[test]
fn missing_scatter_on_shared_negative_and_duplicate_new_donors_are_atomic() {
    let (mut s, mut input) = setup(true, 10);
    let p = preview(&mut s, &input);
    let req = json!({"base":p["base"],"input":input});
    s.samples[2].original.channels[3].name = "Other".into();
    assert!(reject(&mut s, "apply_auto_gates", req).contains("raw FSC and SSC"));
    assert!(
        reject(&mut s, "preview_auto_gates", json!({"input":input})).contains("raw FSC and SSC")
    );
    input["universal_negative"]["sample_id"] = json!(s.samples[0].id);
    assert!(
        reject(&mut s, "preview_auto_gates", json!({"input":input})).contains("different sample")
    );
    input["universal_negative"] = Value::Null;
    input["controls"][1]["sample_id"] = json!(s.samples[0].id);
    assert!(
        reject(&mut s, "preview_auto_gates", json!({"input":input})).contains("different sample")
    );
}

#[test]
fn only_explicit_zero_policy_accepts_empty_control_gates() {
    let (mut s, mut input) = setup(false, 10);
    s.samples[1].original.columns[1].fill(50.);
    assert!(reject(&mut s, "preview_auto_gates", json!({"input":input})).contains("contain events"));
    input["empty_population_policy"] = json!("zero_statistics");
    let p = preview(&mut s, &input);
    assert_eq!(p["report"]["populations"][1]["positive_events"], 0);
    assert!(p["report"]["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s.as_str().unwrap().contains("empty positive")));
    commit(&mut s, &input, &p);
    assert!(s.compensation_history.is_empty());
}

#[test]
fn aging_out_one_tube_does_not_leave_a_partial_batch_or_discard_an_unrelated_undo() {
    let (mut s, input) = setup(false, 10);
    let earlier = json!({"plot_id":s.samples[3].plots[0].id,"name":"Unrelated","shape":{"type":"range","min":0,"max":1}});
    s.dispatch("add_gate", earlier).unwrap();
    let p = preview(&mut s, &input);
    commit(&mut s, &input, &p);
    let extra = json!({"plot_id":s.samples[1].plots[0].id,"name":"Later","shape":{"type":"range","min":20,"max":120}});
    s.dispatch("add_gate", extra).unwrap();
    let id = s.samples[1].gates.last().unwrap().id.clone();
    for i in 1..100 {
        s.dispatch("set_gate", json!({"id":id,"name":format!("Later {i}")}))
            .unwrap();
    }
    s.dispatch("select_sample", json!({"id":s.samples[0].id}))
        .unwrap();
    assert!(s.edit_window_history.is_empty());
    s.dispatch("select_sample", json!({"id":input["target_sample_id"]}))
        .unwrap();
    assert_eq!(s.edit_window_history.len(), 1);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.samples[3].gates.is_empty());
    assert!(s.samples[..2]
        .iter()
        .all(|x| x.control_gate_groups.len() == 1));
}
