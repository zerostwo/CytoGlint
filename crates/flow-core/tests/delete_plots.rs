//! Plot-node deletion and sample-level Delete Plots have distinct contracts.
use flow_core::{fcs, model::synthetic_demo, session::Session};
use serde_json::{json, Value};

fn axes() -> Value {
    json!({"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}

fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(synthetic_demo(256)).unwrap();
    let p = &s.samples[0].plots[0].id;
    s.dispatch("set_plot", json!({"plot_id":p,"settings":axes()}))
        .unwrap();
    s
}

fn preview(s: &mut Session, i: usize) -> Value {
    s.dispatch("plots_delete_impact", json!({"sample_id":s.samples[i].id}))
        .unwrap()
}

fn confirmed(mut preview: Value) -> Value {
    preview["dependency_policy"] = json!("reset_populations");
    preview
}

fn unchanged_on_error(s: &mut Session, command: &str, payload: Value) {
    let before = s.export_project().unwrap();
    let history = format!(
        "{:?}",
        (
            &s.edit_history,
            &s.edit_future,
            &s.edit_window_history,
            &s.edit_window_future,
            s.edit_sequence
        )
    );
    assert!(s.dispatch(command, payload).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(
        format!(
            "{:?}",
            (
                &s.edit_history,
                &s.edit_future,
                &s.edit_window_history,
                &s.edit_window_future,
                s.edit_sequence
            )
        ),
        history
    );
}

fn range(s: &mut Session, name: &str, lo: f64, hi: f64) -> String {
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":p,"name":name,"shape":{"type":"range","min":lo,"max":hi}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}

fn negate(s: &mut Session, name: &str, id: &str) -> String {
    s.dispatch(
        "create_logical_gate",
        json!({"name":name,"logic":{"op":"not","right_id":id}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}

#[test]
fn minimized_plots_transitive_dependencies_and_independent_gates_are_distinguished() {
    let mut s = setup();
    let top = s.samples[0].plots[0].id.clone();
    let from_plot = range(&mut s, "Owned", 100., 50000.);
    let free = range(&mut s, "Independent", 150., 75000.);
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","settings":axes(),"population_gate_id":from_plot}),
    )
    .unwrap();
    let hist = s.samples[0].plots[1].id.clone();
    let legacy = range(&mut s, "Frozen descendant", 200., 40000.);
    for i in [1, 2] {
        let g = s.samples[0].gates[i].geometry_mut().unwrap();
        g.owner_plot_id = None;
        g.dynamic_axes = false;
    }
    let nested = negate(&mut s, "Not descendant", &legacy);
    let transitive = negate(&mut s, "Nested", &nested);
    let surviving = negate(&mut s, "Independent logic", &free);
    let another = range(&mut s, "Histogram", 400., 55000.);
    s.dispatch("set_plot_visible", json!({"plot_id":hist,"visible":false}))
        .unwrap();
    // Reopen so legacy gate metadata is validated and history starts clean.
    s.import_project(&s.export_project().unwrap()).unwrap();
    let before = s.export_project().unwrap();
    let original = s.export_raw_events("fcs", false).unwrap();
    let masks = s.samples[0].masks().unwrap();
    let impact = preview(&mut s, 0);
    assert_eq!(
        impact,
        json!({"sample_id":s.active_id,"plot_ids":[top,hist],"owned_gate_ids":[from_plot,another],"legacy_descendant_gate_ids":[legacy],"dependent_logical_gate_ids":[nested,transitive],"protected_plot_ids":[]})
    );
    assert_eq!(s.export_project().unwrap(), before);
    assert!(s.edit_history.is_empty());
    let v = s.dispatch("delete_plots", confirmed(impact)).unwrap();
    assert!(s.samples[0].plots.is_empty());
    assert!(v["active_plot_id"].is_null());
    assert_eq!(v["plot_views"], json!([]));
    assert_eq!(v["edit_history"]["undo_label"], "delete_plots");
    assert_eq!(s.edit_history.len(), 1);
    assert_eq!(
        s.samples[0]
            .gates
            .iter()
            .map(|g| g.id.as_str())
            .collect::<Vec<_>>(),
        [free.as_str(), surviving.as_str()]
    );
    assert_eq!(
        s.samples[0].masks().unwrap(),
        vec![masks[1].clone(), masks[5].clone()]
    );
    assert_eq!(s.export_raw_events("fcs", false).unwrap(), original);
    let deleted = s.export_project().unwrap();
    let mut copy = Session::default();
    copy.import_project(&deleted).unwrap();
    assert_eq!(copy.export_project().unwrap(), deleted);
    copy.dispatch("create_plot", json!({"population_gate_id":free}))
        .unwrap();
    assert_eq!(
        copy.samples[0].plots[0].population_gate_id.as_ref(),
        Some(&free)
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert!(s.edit_history.is_empty());
    assert_eq!(preview(&mut s, 0)["plot_ids"], json!([top, hist]));
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), deleted);
}

#[test]
fn inactive_all_hidden_owner_has_an_immediate_single_undo_entry() {
    let mut s = setup();
    let p = s.samples[0].plots[0].id.clone();
    s.dispatch(
        "add_partition",
        json!({"plot_id":p,"kind":"quadrant","point":[100.,500.]}),
    )
    .unwrap();
    s.dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
        .unwrap();
    s.add_dataset(synthetic_demo(160)).unwrap();
    s.import_project(&s.export_project().unwrap()).unwrap();
    let before = serde_json::to_value(&s.samples).unwrap();
    let other = s.active_id.clone().unwrap();
    let id = s.samples[0].id.clone();
    let impact = preview(&mut s, 0);
    assert_eq!(impact["owned_gate_ids"].as_array().unwrap().len(), 4);
    assert_eq!(s.active_id.as_deref(), Some(other.as_str()));
    let v = s.dispatch("delete_plots", confirmed(impact)).unwrap();
    assert_eq!(s.active_id.as_deref(), Some(other.as_str()));
    assert_eq!(v["edit_history"]["undo_sample_id"], id);
    assert_eq!(s.edit_window_history.len(), 1);
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), before[1]);
    let deleted = serde_json::to_value(&s.samples).unwrap();
    let v = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(v["edit_history"]["can_undo"], false);
    assert_eq!(v["edit_history"]["redo_label"], "delete_plots");
    assert_eq!(s.active_id, Some(id));
    assert_eq!(serde_json::to_value(&s.samples).unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(serde_json::to_value(&s.samples).unwrap(), deleted);
}

#[test]
fn stale_omitted_foreign_or_forged_payloads_never_fall_back_to_current_sample() {
    let mut s = setup();
    range(&mut s, "A", 0., 30000.);
    let id = s.samples[0].id.clone();
    let p = s.samples[0].plots[0].id.clone();
    for bad in [
        json!({}),
        json!(null),
        json!({"sample_id":""}),
        json!({"sample_id":"missing"}),
        json!({"sample_id":id,"plot_id":p}),
    ] {
        unchanged_on_error(&mut s, "plots_delete_impact", bad);
    }
    let old = preview(&mut s, 0);
    unchanged_on_error(&mut s, "delete_plots", old.clone());
    let good = confirmed(old);
    for field in good.as_object().unwrap().keys() {
        let mut req = good.clone();
        req.as_object_mut().unwrap().remove(field);
        unchanged_on_error(&mut s, "delete_plots", req);
    }
    for (key, value) in [
        ("dependency_policy", json!("cascade")),
        ("plot_ids", json!([])),
        ("plot_ids", json!([p, p])),
        ("sample_id", json!("missing")),
        ("extra", json!({})),
        ("owned_gate_ids", json!([])),
        ("protected_plot_ids", json!([p])),
        ("legacy_descendant_gate_ids", json!(["fake"])),
        ("dependent_logical_gate_ids", json!(["fake"])),
    ] {
        let mut req = good.clone();
        req[key] = value;
        unchanged_on_error(&mut s, "delete_plots", req);
    }
    range(&mut s, "B", 100., 60000.);
    unchanged_on_error(&mut s, "delete_plots", good);
    let stale = confirmed(preview(&mut s, 0));
    s.dispatch("duplicate_plot", json!({"plot_id":p})).unwrap();
    unchanged_on_error(&mut s, "delete_plots", stale);
    let fresh = confirmed(preview(&mut s, 0));
    s.add_dataset(synthetic_demo(128)).unwrap();
    let mut foreign = fresh.clone();
    foreign["sample_id"] = json!(s.active_id);
    unchanged_on_error(&mut s, "delete_plots", foreign);
    s.dispatch("delete_plots", fresh.clone()).unwrap();
    unchanged_on_error(&mut s, "delete_plots", fresh);
    unchanged_on_error(&mut s, "plots_delete_impact", json!({"sample_id":id}));
}

#[test]
fn failure_after_candidate_install_restores_metadata_and_history() {
    let mut s = setup();
    range(&mut s, "A", 0., 23000.);
    // Simulate an invalid legacy gate that survives as an independent drawing.
    let g = s.samples[0].gates[0].geometry_mut().unwrap();
    g.dynamic_axes = false;
    g.owner_plot_id = None;
    g.x = usize::MAX;
    let confirmed = confirmed(preview(&mut s, 0));
    unchanged_on_error(&mut s, "delete_plots", confirmed);
}

#[test]
fn all_control_groups_block_every_plot_without_mutating_inspections() {
    for purpose in ["ordinary", "spectral_stain", "spectral_unstained"] {
        let mut s = setup();
        let source = if purpose == "spectral_unstained" {
            ""
        } else {
            "FL1-A"
        };
        let inspections = if source.is_empty() {
            vec![]
        } else {
            vec!["FL2-A"]
        };
        s.dispatch("apply_control_gates",json!({"sample_id":s.active_id,"purpose":purpose,"mode":"area","source_parameter":source,"inspection_parameters":inspections})).unwrap();
        let mut req = confirmed(preview(&mut s, 0));
        let protected = req["protected_plot_ids"].as_array().unwrap();
        assert!(!protected.is_empty());
        assert!(protected.len() < s.samples[0].plots.len());
        unchanged_on_error(&mut s, "delete_plots", req.clone());
        req["protected_plot_ids"] = json!([]);
        unchanged_on_error(&mut s, "delete_plots", req);
    }
}

#[test]
fn linked_population_of_another_sample_blocks_the_whole_edit_even_on_redo() {
    let mut s = Session::default();
    let mut controls = vec![];
    for (i, bytes) in [
        include_bytes!("../../../fixtures/mock-live-auto-fl1.fcs").as_slice(),
        include_bytes!("../../../fixtures/mock-live-auto-fl2.fcs").as_slice(),
    ]
    .into_iter()
    .enumerate()
    {
        let data = fcs::parse_fcs(bytes, "Control").unwrap();
        let x = data
            .channels
            .iter()
            .position(|c| c.name == "FSC-A")
            .unwrap();
        s.add_dataset(data).unwrap();
        let mut settings = axes();
        settings["x"] = json!(x);
        settings["y"] = json!(x);
        s.dispatch(
            "set_plot",
            json!({"plot_id":s.samples[i].active_plot_id,"kind":"histogram","settings":settings}),
        )
        .unwrap();
        let negative = range(&mut s, "negative", 0., 1.);
        let positive = range(&mut s, "positive", 1., 2.);
        controls.push(
            json!({"sample_id":s.active_id,"parameter":format!("FL{}-A",i+1),
            "negative_gate_id":negative,"positive_gate_id":positive,"statistic":"median"}),
        );
    }
    s.add_dataset(
        fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-auto-comp-target.fcs"),
            "Target",
        )
        .unwrap(),
    )
    .unwrap();
    let target = s.active_id.clone().unwrap();
    let p = s.samples[0].plots[0].id.clone();
    let reviewed = confirmed(preview(&mut s, 0));
    s.dispatch("delete_plots", reviewed.clone()).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        s.view().unwrap()["edit_history"]["redo_label"],
        "delete_plots"
    );
    s.dispatch(
        "apply_auto_compensation",
        json!({"target_sample_id":target,"controls":controls}),
    )
    .unwrap();
    assert!(s.samples[2].auto_compensation.is_some());
    assert!(s.samples[0].control_gate_groups.is_empty());
    let linked = preview(&mut s, 0);
    assert_eq!(linked["protected_plot_ids"], json!([p]));
    unchanged_on_error(&mut s, "delete_plots", reviewed);
    unchanged_on_error(&mut s, "delete_plots", confirmed(linked));
    s.dispatch("select_sample", json!({"id":s.samples[0].id}))
        .unwrap();
    assert_eq!(
        s.view().unwrap()["edit_history"]["redo_label"],
        "delete_plots"
    );
    unchanged_on_error(&mut s, "redo_edit", json!({}));
}

#[test]
fn two_explicit_targets_remain_separate_history_entries() {
    let mut s = setup();
    s.add_dataset(synthetic_demo(128)).unwrap();
    s.import_project(&s.export_project().unwrap()).unwrap();
    let before = serde_json::to_value(&s.samples).unwrap();
    for i in [0, 1] {
        let request = confirmed(preview(&mut s, i));
        assert_eq!(request["owned_gate_ids"], json!([]));
        s.dispatch("delete_plots", request).unwrap();
    }
    assert_eq!(s.edit_window_history.len(), 2);
    assert!(s.samples.iter().all(|sample| sample.plots.is_empty()));
    let result = s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.samples[0].plots.is_empty());
    assert_eq!(serde_json::to_value(&s.samples[1]).unwrap(), before[1]);
    assert_eq!(result["edit_history"]["undo_sample_id"], s.samples[0].id);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(serde_json::to_value(&s.samples).unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    s.dispatch("redo_edit", json!({})).unwrap();
    assert!(s.samples.iter().all(|sample| sample.plots.is_empty()));
}
