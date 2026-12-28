use flow_core::{fcs, session::Session};
use serde_json::{json, Value};
fn settings() -> Value {
    json!({"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn setup() -> Session {
    let mut s = Session::default();
    s.import_fcs(
        "grid",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let p = plot(&s);
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings()}))
        .unwrap();
    s
}
fn plot(s: &Session) -> String {
    s.active().unwrap().active_plot_id.clone().unwrap()
}
fn rect(s: &mut Session, p: &str, name: &str, x0: f64, x1: f64, y0: f64, y1: f64) -> String {
    s.dispatch("add_gate",json!({"plot_id":p,"name":name,"shape":{"type":"rectangle","x_min":x0,"x_max":x1,"y_min":y0,"y_max":y1}})).unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn logical(s: &mut Session, name: &str, op: &str, left: Option<&str>, right: &str) -> String {
    s.dispatch(
        "create_logical_gate",
        json!({"name":name,"logic":{"op":op,"left_id":left,"right_id":right}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn count(s: &Session, id: &str) -> u64 {
    s.view().unwrap()["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == id)
        .unwrap()["count"]
        .as_u64()
        .unwrap()
}
fn gate<'a>(s: &'a Session, id: &str) -> &'a flow_core::session::Gate {
    s.active()
        .unwrap()
        .gates
        .iter()
        .find(|g| g.id == id)
        .unwrap()
}
fn children() -> (Session, String, String, String, String) {
    let mut s = setup();
    let p = plot(&s);
    let a = rect(&mut s, &p, "A", 10., 30., 20., 60.);
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","population_gate_id":a,"settings":settings()}),
    )
    .unwrap();
    let q = plot(&s);
    for (name, min, max) in [("C", 15., 25.), ("D", 20., 30.)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":q,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
    }
    let c = s.active().unwrap().gates[1].id.clone();
    let d = s.active().unwrap().gates[2].id.clone();
    (s, a, q, c, d)
}
#[test]
fn root_boolean_masks_full_statistics_and_exports_are_exact() {
    let mut s = setup();
    let p = plot(&s);
    let a = rect(&mut s, &p, "A", 10., 30., 20., 60.);
    let b = rect(&mut s, &p, "B", 20., 40., 40., 80.);
    let and = logical(&mut s, "Intersection", "and", Some(&a), &b);
    let or = logical(&mut s, "Union", "or", Some(&a), &b);
    let not = logical(&mut s, "Not A", "not", None, &a);
    assert_eq!(count(&s, &and), 200);
    assert_eq!(count(&s, &or), 1400);
    assert_eq!(count(&s, &not), 9200);
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 9200);
    s.dispatch("select_gate", json!({"id":and,"plot_id":p}))
        .unwrap();
    let exported = fcs::parse_fcs(&s.export_events("fcs", true).unwrap(), "and").unwrap();
    assert_eq!(exported.events(), 200);
    assert!(exported.columns[0].iter().all(|x| *x >= 20. && *x < 30.));
    assert!(exported.columns[1].iter().all(|y| *y >= 40. && *y < 60.));
    assert!(s.view().unwrap()["plot_views"][0]["gates"]
        .as_array()
        .unwrap()
        .iter()
        .all(|g| g.get("logic").is_none()));
}
#[test]
fn strict_parent_not_universe_and_reparenting_follow_population_pipeline() {
    let (mut s, a, q, c, d) = children();
    let and = logical(&mut s, "CD", "and", Some(&c), &d);
    let or = logical(&mut s, "C or D", "or", Some(&c), &d);
    let not = logical(&mut s, "Not C", "not", None, &c);
    let nested = logical(&mut s, "Not not C", "not", None, &not);
    let parent_or = logical(&mut s, "C or A", "or", Some(&c), &a);
    assert_eq!(gate(&s, &and).parent_id.as_ref(), Some(&a));
    assert_eq!(gate(&s, &not).parent_id.as_ref(), Some(&a));
    assert_eq!(gate(&s, &nested).parent_id.as_ref(), Some(&a));
    assert!(gate(&s, &parent_or).parent_id.is_none());
    assert_eq!(count(&s, &and), 200);
    assert_eq!(count(&s, &or), 600);
    assert_eq!(count(&s, &not), 400);
    assert_eq!(count(&s, &nested), 400);
    assert_eq!(count(&s, &parent_or), 800);
    s.dispatch(
        "set_plot_population",
        json!({"plot_id":q,"population_gate_id":null}),
    )
    .unwrap();
    assert_eq!(count(&s, &not), 9000);
    assert!(gate(&s, &not).parent_id.is_none());
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &not), 400);
    assert_eq!(gate(&s, &not).parent_id.as_ref(), Some(&a));
}
#[test]
fn transitive_operand_cascade_preserves_derived_parent_only_dependents() {
    let (mut s, a, q, c, d) = children();
    let not = logical(&mut s, "Not C", "not", None, &c);
    let dependent = logical(&mut s, "C or A", "or", Some(&c), &a);
    let transitive = logical(&mut s, "Not union", "not", None, &dependent);
    s.dispatch("create_plot", json!({"population_gate_id":transitive}))
        .unwrap();
    let r = plot(&s);
    let before = s.export_project().unwrap();
    let impact = s.dispatch("gate_delete_impact", json!({"id":a})).unwrap();
    assert_eq!(
        impact["dependent_logical_gate_ids"],
        json!([dependent, transitive])
    );
    assert!(impact["dependent_plot_ids"]
        .as_array()
        .unwrap()
        .contains(&json!(q)));
    assert!(impact["dependent_plot_ids"]
        .as_array()
        .unwrap()
        .contains(&json!(r)));
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("delete_gate", json!({"id":a})).unwrap();
    assert_eq!(count(&s, &not), 9000);
    assert_eq!(count(&s, &c), 1000);
    assert_eq!(count(&s, &d), 1000);
    assert!(s
        .active()
        .unwrap()
        .gates
        .iter()
        .all(|g| g.id != dependent && g.id != transitive));
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &not), 400);
    assert_eq!(count(&s, &dependent), 800);
    assert_eq!(count(&s, &transitive), 9200);
}
#[test]
fn logical_and_plot_cycles_invalid_operands_and_duplicate_names_reject_atomically() {
    let (mut s, a, q, c, d) = children();
    let logic = logical(&mut s, "Combined", "and", Some(&c), &d);
    let p = s.active().unwrap().plots[0].id.clone();
    for (command, payload) in [
        (
            "set_logical_gate",
            json!({"id":logic,"logic":{"op":"not","left_id":null,"right_id":logic}}),
        ),
        (
            "set_plot_population",
            json!({"plot_id":p,"population_gate_id":logic}),
        ),
        (
            "set_plot_population",
            json!({"plot_id":q,"population_gate_id":logic}),
        ),
        (
            "create_logical_gate",
            json!({"name":"A","logic":{"op":"not","left_id":null,"right_id":a}}),
        ),
        (
            "create_logical_gate",
            json!({"name":"Same","logic":{"op":"and","left_id":c,"right_id":c}}),
        ),
        (
            "create_logical_gate",
            json!({"name":"Bad not","logic":{"op":"not","left_id":c,"right_id":d}}),
        ),
        (
            "set_logical_gate",
            json!({"id":logic,"logic":{"op":"or","left_id":c,"right_id":"missing"}}),
        ),
    ] {
        let before = s.export_project().unwrap();
        let history = s.edit_history.len();
        let next = s.next_id;
        assert!(s.dispatch(command, payload).is_err(), "{command}");
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.edit_history.len(), history);
        assert_eq!(s.next_id, next);
    }
}
#[test]
fn v4_logical_schema_roundtrips_without_geometry_and_rejects_mixed_or_stale_data() {
    let (mut s, a, _, c, d) = children();
    let logic = logical(&mut s, "Combined", "or", Some(&c), &d);
    let text = s.export_project().unwrap();
    let project: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(project["version"], 14);
    let lg = project["session"]["samples"][0]["gates"]
        .as_array()
        .unwrap()
        .last()
        .unwrap();
    for field in [
        "shape",
        "x",
        "y",
        "x_transform",
        "y_transform",
        "owner_plot_id",
        "dynamic_axes",
    ] {
        assert!(lg.get(field).is_none(), "{field}");
    }
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert_eq!(count(&restored, &logic), 600);
    assert_eq!(gate(&restored, &logic).parent_id.as_ref(), Some(&a));
    for variant in 0..3 {
        let mut bad = project.clone();
        if variant == 0 {
            bad["version"] = json!(3);
        } else {
            let gate = bad["session"]["samples"][0]["gates"]
                .as_array_mut()
                .unwrap()
                .last_mut()
                .unwrap();
            if variant == 1 {
                gate["parent_id"] = Value::Null;
            } else {
                gate["shape"] = json!({"type":"range","min":0,"max":1});
            }
        }
        let before = restored.export_project().unwrap();
        assert!(restored.import_project(&bad.to_string()).is_err());
        assert_eq!(restored.export_project().unwrap(), before);
    }
}
#[test]
fn all_hidden_logical_selection_still_drives_statistics_export_and_history() {
    let (mut s, _, _, c, d) = children();
    let logic = logical(&mut s, "Combined", "and", Some(&c), &d);
    let plots: Vec<_> = s
        .active()
        .unwrap()
        .plots
        .iter()
        .map(|p| p.id.clone())
        .collect();
    for p in plots {
        s.dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
            .unwrap();
    }
    s.dispatch("select_gate", json!({"id":logic})).unwrap();
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 200);
    assert_eq!(
        fcs::parse_fcs(&s.export_events("fcs", true).unwrap(), "out")
            .unwrap()
            .events(),
        200
    );
    s.dispatch(
        "set_logical_gate",
        json!({"id":logic,"name":" Renamed ","logic":{"op":"or","left_id":c,"right_id":d}}),
    )
    .unwrap();
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 600);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(count(&s, &logic), 200);
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 200);
    assert_eq!(gate(&s, &logic).name, "Combined");
}
#[test]
fn logical_names_use_utf16_limits_and_cross_sample_operands_are_rejected() {
    let mut s = setup();
    let p = plot(&s);
    let a = rect(&mut s, &p, "A", 10., 30., 20., 60.);
    logical(&mut s, &"🧬".repeat(16), "not", None, &a);
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "create_logical_gate",
            json!({"name":"🧬".repeat(17),"logic":{"op":"not","left_id":null,"right_id":a}})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.import_fcs(
        "second",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    assert!(s
        .dispatch(
            "create_logical_gate",
            json!({"name":"Cross sample","logic":{"op":"not","left_id":null,"right_id":a}})
        )
        .is_err());
}
#[test]
fn hidden_selected_population_import_rejects_missing_or_foreign_gate_atomically() {
    let (mut s, _, _, c, d) = children();
    let logic = logical(&mut s, "Combined", "and", Some(&c), &d);
    let owner = s.active_id.clone().unwrap();
    let plots: Vec<_> = s
        .active()
        .unwrap()
        .plots
        .iter()
        .map(|p| p.id.clone())
        .collect();
    for p in plots {
        s.dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
            .unwrap();
    }
    s.dispatch("select_gate", json!({"id":logic})).unwrap();
    s.import_fcs(
        "second",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let other_plot = plot(&s);
    let foreign = rect(&mut s, &other_plot, "Foreign", 10., 30., 20., 60.);
    s.dispatch("select_gate", json!({"sample_id":owner,"id":logic}))
        .unwrap();
    let before = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&before).unwrap();
    assert_eq!(restored.view().unwrap()["statistics"][0]["count"], 200);
    for id in ["nonexistent", foreign.as_str()] {
        let mut bad: Value = serde_json::from_str(&before).unwrap();
        bad["session"]["samples"][0]["selected_gate"] = json!(id);
        assert_eq!(
            s.import_project(&bad.to_string()).unwrap_err(),
            "Sample references a missing selected gate"
        );
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(s.view().unwrap()["statistics"][0]["count"], 200);
    }
}
#[test]
fn no_op_logical_edit_keeps_redo_after_selection_change() {
    let (mut s, _, q, c, d) = children();
    let logic = logical(&mut s, "Combined", "or", Some(&c), &d);
    s.dispatch("set_logical_gate", json!({"id":logic,"name":"Renamed"}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    s.dispatch("select_gate", json!({"plot_id":q,"id":c}))
        .unwrap();
    s.dispatch(
        "set_logical_gate",
        json!({"id":logic,"name":"Combined","logic":{"op":"or","left_id":c,"right_id":d}}),
    )
    .unwrap();
    assert_eq!(s.view().unwrap()["edit_history"]["can_redo"], true);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(gate(&s, &logic).name, "Renamed");
}
#[test]
fn top_level_not_includes_events_excluded_by_nonfinite_geometry() {
    let mut s = setup();
    s.samples[0].original.columns[0][0] = f32::NAN;
    let p = plot(&s);
    let a = rect(&mut s, &p, "Finite", -1., 101., -1., 101.);
    let complement = logical(&mut s, "Nonfinite", "not", None, &a);
    assert_eq!(count(&s, &a), 9999);
    assert_eq!(count(&s, &complement), 1);
    let masks = s.active().unwrap().masks().unwrap();
    assert!(masks.last().unwrap().as_slice().unwrap()[0]);
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 1);
}
#[test]
fn logical_selection_addresses_owner_with_open_plots_on_other_sample() {
    let (mut s, _, _, c, d) = children();
    let owner = s.active_id.clone().unwrap();
    let logic = logical(&mut s, "Combined", "and", Some(&c), &d);
    s.import_fcs(
        "second",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let other = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("select_gate", json!({"sample_id":other,"id":logic}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("select_gate", json!({"sample_id":owner,"id":logic}))
        .unwrap();
    assert_eq!(s.active_id, Some(owner));
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 200);
}
#[test]
fn logical_masks_recompute_after_compensation_and_metadata_undo_preserves_model() {
    let mut s = setup();
    let p = plot(&s);
    let mut axes = settings();
    axes["x"] = json!(2);
    axes["y"] = json!(3);
    s.dispatch("set_plot", json!({"plot_id":p,"settings":axes}))
        .unwrap();
    let a = rect(&mut s, &p, "Fluorescence", 1000., 3000., 2200., 6600.);
    let not = logical(&mut s, "Complement", "not", None, &a);
    let expected_raw = (0..100)
        .flat_map(|x| (0..100).map(move |y| (x, y)))
        .filter(|(x, y)| {
            let fx = 100. * (*x as f64 + 0.25);
            let fy = 100. * (*y as f64 + 0.25) + 0.2 * fx;
            (1000.0..=3000.).contains(&fx) && (2200.0..=6600.).contains(&fy)
        })
        .count() as u64;
    assert_eq!(count(&s, &a), expected_raw);
    assert_eq!(count(&s, &not), 10000 - expected_raw);
    let original = s.samples[0].original.columns.clone();
    s.dispatch(
        "quick_compensate",
        json!({"plot_id":p,"source":2,"target":3,"percent":20.}),
    )
    .unwrap();
    assert_eq!(count(&s, &a), 880);
    assert_eq!(count(&s, &not), 9120);
    let model = s.samples[0].compensation_state.clone();
    s.dispatch("set_logical_gate", json!({"id":not,"name":"Renamed"}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.samples[0].compensation_state, model);
    assert_eq!(count(&s, &not), 9120);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(count(&s, &not), 10000 - expected_raw);
    assert_eq!(s.samples[0].original.columns, original);
}

#[test]
fn multi_delete_tracks_surviving_dynamic_children_and_transitive_panels() {
    let (mut s, a, q, c, d) = children();
    let p = s.active().unwrap().plots[0].id.clone();
    s.dispatch("create_plot", json!({"kind":"scatter","population_gate_id":d,"settings":settings()})).unwrap();
    let r = plot(&s);
    let before = s.view().unwrap();
    let request = json!({"sample_id":s.active_id,"ids":[a,c]});
    let preview = s.dispatch("gate_delete_impact", request.clone()).unwrap();
    assert_eq!(preview["affected_plot_ids"], json!([p,q,r]));
    assert_eq!(preview["dependent_plot_ids"], json!([q]));
    assert_eq!(preview["removed_gate_ids"], json!([a,c]));
    let deleted = s.dispatch("delete_gate", request).unwrap();
    assert_eq!(deleted["gates"].as_array().unwrap().len(), 1);
    assert_eq!(deleted["gates"][0]["id"], d);
    assert!(deleted["gates"][0]["parent_id"].is_null());
    assert_eq!(deleted["plots"][2]["population_gate_id"], d);
    let undo = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(undo["gates"], before["gates"]);
    assert_eq!(undo["plots"], before["plots"]);
    assert_eq!(s.dispatch("redo_edit", json!({})).unwrap()["gates"], deleted["gates"]);
}
