use flow_core::{fcs, session::Session};
use serde_json::{json, Value};
fn session() -> Session {
    let mut s = Session::default();
    s.import_fcs(
        "grid",
        include_bytes!("../../../fixtures/mock-multiplot.fcs"),
    )
    .unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(0,1)}))
        .unwrap();
    s
}
fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":20000})
}
fn active(s: &Session) -> String {
    s.active().unwrap().active_plot_id.clone().unwrap()
}
fn rect(s: &mut Session, p: &str) -> String {
    s.dispatch("add_gate",json!({"plot_id":p,"name":"parent","shape":{"type":"rectangle","x_min":10.,"x_max":30.,"y_min":20.,"y_max":60.}})).unwrap();
    s.samples[0].gates.last().unwrap().id.clone()
}
fn child(s: &mut Session, pop: &str) -> String {
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","population_gate_id":pop,"settings":settings(0,1)}),
    )
    .unwrap();
    active(s)
}
#[test]
fn population_histogram_owned_range_and_full_statistics_are_exact() {
    let mut s = session();
    let p = active(&s);
    let parent = rect(&mut s, &p);
    let q = child(&mut s, &parent);
    let v = s.dispatch("plot_view", json!({"plot_id":q})).unwrap();
    assert_eq!(v["data"]["sample_total"], 10000);
    assert_eq!(v["data"]["population_total"], 800);
    assert_eq!(v["data"]["histogram"]["included"], 800);
    assert_eq!(
        v["data"]["histogram"]["bins"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["count"].as_u64().unwrap())
            .sum::<u64>(),
        800
    );
    let v=s.dispatch("add_gate",json!({"plot_id":q,"name":"range","parent_id":null,"shape":{"type":"range","min":15.,"max":25.}})).unwrap();
    assert_eq!(v["gates"][1]["parent_id"], parent);
    assert_eq!(v["gates"][1]["count"], 400);
    assert_eq!(v["statistics"][0]["count"], 400);
    s.dispatch("select_gate", json!({"plot_id":q,"id":null}))
        .unwrap();
    assert_eq!(s.view().unwrap()["statistics"][0]["count"], 800);
    // Reparenting recalculates the dynamic range using all original events.
    let v = s
        .dispatch(
            "set_plot_population",
            json!({"plot_id":q,"population_gate_id":null}),
        )
        .unwrap();
    assert_eq!(v["gates"][1]["count"], 1000);
    assert!(s.export_events("fcs", true).is_err());
}
#[test]
fn duplicate_hide_reopen_reorder_delete_have_distinct_effects() {
    let mut s = session();
    let p = active(&s);
    let parent = rect(&mut s, &p);
    let q = child(&mut s, &parent);
    s.dispatch("duplicate_plot", json!({"plot_id":q})).unwrap();
    let r = active(&s);
    assert_ne!(q, r);
    assert_eq!(s.samples[0].gates.len(), 1);
    assert!(s
        .active()
        .unwrap()
        .active_plot()
        .unwrap()
        .selected_gate_id
        .is_none());
    s.dispatch("reorder_plots", json!({"plot_ids":[r,q,p]}))
        .unwrap();
    assert_eq!(s.samples[0].plots[0].id, r);
    for id in [&p, &q, &r] {
        s.dispatch("set_plot_visible", json!({"plot_id":id,"visible":false}))
            .unwrap();
    }
    let v = s.view().unwrap();
    assert!(v["plot"].is_null());
    assert!(v["active_plot_id"].is_null());
    assert_eq!(s.samples[0].plots.len(), 3);
    assert_eq!(
        s.samples[0].masks().unwrap()[0]
            .as_slice()
            .unwrap()
            .iter()
            .filter(|x| **x)
            .count(),
        800
    );
    s.dispatch("activate_plot", json!({"plot_id":q})).unwrap();
    assert_eq!(active(&s), q);
    let impact = s
        .dispatch("plot_delete_impact", json!({"plot_id":p}))
        .unwrap();
    assert_eq!(impact["owned_gate_ids"], json!([parent]));
    assert_eq!(impact["dependent_plot_ids"].as_array().unwrap().len(), 2);
    let before = s.export_project().unwrap();
    assert!(s.dispatch("delete_plot", json!({"plot_id":p})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch(
        "delete_plot",
        json!({"plot_id":p,"dependency_policy":"reset_populations"}),
    )
    .unwrap();
    assert_eq!(s.samples[0].plots.len(), 2);
    assert!(s.samples[0].gates.is_empty());
    assert!(s.samples[0]
        .plots
        .iter()
        .all(|p| p.population_gate_id.is_none()));
}
#[test]
fn indirect_cycle_rejected_atomically_and_storage_order_does_not_matter() {
    let mut s = session();
    let p = active(&s);
    let parent = rect(&mut s, &p);
    let q = child(&mut s, &parent);
    s.dispatch(
        "add_gate",
        json!({"plot_id":q,"name":"child","shape":{"type":"range","min":15.,"max":25.}}),
    )
    .unwrap();
    let g = s.samples[0].gates[1].id.clone();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "set_plot_population",
            json!({"plot_id":p,"population_gate_id":g})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let mut project: Value = serde_json::from_str(&before).unwrap();
    project["session"]["samples"][0]["gates"]
        .as_array_mut()
        .unwrap()
        .reverse();
    s.import_project(&project.to_string()).unwrap();
    assert_eq!(s.view().unwrap()["gates"][0]["count"], 400);
    assert_eq!(s.view().unwrap()["gates"][1]["count"], 800);
}
#[test]
fn display_transform_preserves_raw_rectangle_and_range_but_axes_retarget() {
    let mut s = session();
    let p = active(&s);
    let parent = rect(&mut s, &p);
    let q = child(&mut s, &parent);
    s.dispatch(
        "add_gate",
        json!({"plot_id":q,"name":"range","shape":{"type":"range","min":15.,"max":25.}}),
    )
    .unwrap();
    for transform in [
        json!({"type":"asinh","cofactor":150.}),
        json!({"type":"log10"}),
        json!({"type":"linear"}),
    ] {
        for id in [&p, &q] {
            let mut st = settings(0, 1);
            st["x_transform"] = transform.clone();
            st["y_transform"] = transform.clone();
            s.dispatch("set_plot", json!({"plot_id":id,"settings":st}))
                .unwrap();
        }
        let v = s.view().unwrap();
        assert_eq!(v["gates"][0]["count"], 800);
        assert_eq!(v["gates"][1]["count"], 400);
    }
    s.dispatch("set_plot", json!({"plot_id":q,"settings":settings(1,0)}))
        .unwrap();
    assert_ne!(s.view().unwrap()["gates"][1]["count"], 400);
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(0,1)}))
        .unwrap();
    s.dispatch("add_gate",json!({"plot_id":p,"name":"negative","shape":{"type":"rectangle","x_min":-1.,"x_max":2.,"y_min":1.,"y_max":2.}})).unwrap();
    let before = s.export_project().unwrap();
    let mut st = settings(0, 1);
    st["x_transform"] = json!({"type":"log10"});
    assert!(s
        .dispatch("set_plot", json!({"plot_id":p,"settings":st}))
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn legacy_migration_preserves_frozen_axes_and_v3_roundtrips_hidden_plots() {
    let mut s = session();
    s.dispatch(
        "add_gate",
        json!({"name":"legacy","shape":{"type":"range","min":10.,"max":30.}}),
    )
    .unwrap();
    let before = s.samples[0].masks().unwrap();
    let mut v: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    v["version"] = json!(2);
    v["session"]["samples"][0]
        .as_object_mut()
        .unwrap()
        .remove("plots");
    v["session"]["samples"][0]
        .as_object_mut()
        .unwrap()
        .remove("active_plot_id");
    s.import_project(&v.to_string()).unwrap();
    assert_eq!(s.samples[0].masks().unwrap(), before);
    assert!(s.samples[0].gates[0].owner_plot_id().is_none());
    assert!(!s.samples[0].gates[0].dynamic_axes());
    let p = active(&s);
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(2,3)}))
        .unwrap();
    assert_eq!(s.samples[0].masks().unwrap(), before);
    s.dispatch("set_plot_visible", json!({"plot_id":p,"visible":false}))
        .unwrap();
    let text = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert_eq!(restored.export_project().unwrap(), text);
}
#[test]
fn malicious_v3_references_orders_ids_and_geometry_are_atomic() {
    let mut s = session();
    let p = active(&s);
    rect(&mut s, &p);
    let before = s.export_project().unwrap();
    let base: Value = serde_json::from_str(&before).unwrap();
    for path in [
        "population",
        "owner",
        "active",
        "order",
        "id",
        "dynamic",
        "cycle",
    ] {
        let mut v = base.clone();
        let sample = &mut v["session"]["samples"][0];
        match path {
            "population" => sample["plots"][0]["population_gate_id"] = json!("missing"),
            "owner" => sample["gates"][0]["owner_plot_id"] = json!("missing"),
            "active" => sample["active_plot_id"] = json!("missing"),
            "order" => sample["plots"][0]["order"] = json!(3),
            "id" => sample["plots"][0]["id"] = sample["id"].clone(),
            "dynamic" => sample["gates"][0]["x"] = json!(2),
            "cycle" => sample["gates"][0]["parent_id"] = sample["gates"][0]["id"].clone(),
            _ => unreachable!(),
        }
        assert!(s.import_project(&v.to_string()).is_err(), "{path}");
        assert_eq!(s.export_project().unwrap(), before, "{path}");
    }
    for (cmd, payload) in [
        ("create_plot", json!({"kind":"unknown"})),
        ("set_plot", json!({"plot_id":p,"kind":"histogram"})),
        ("reorder_plots", json!({"plot_ids":[]})),
        (
            "set_plot_population",
            json!({"plot_id":p,"population_gate_id":"missing"}),
        ),
    ] {
        assert!(s.dispatch(cmd, payload).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
}
#[test]
fn multi_sample_wire_budget_indices_and_nonactive_preview_are_stable() {
    let mut s = session();
    let p = active(&s);
    let first = s.active_id.clone();
    s.add_dataset(fcs::synthetic_demo(100000)).unwrap();
    let second = s.active_id.clone();
    for _ in 0..5 {
        s.dispatch("create_plot", json!({})).unwrap();
    }
    let v = s.view().unwrap();
    let wire_points = v["plot_views"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["data"]["shown"].as_u64().unwrap())
        .sum::<u64>()
        + v["plot"]["shown"].as_u64().unwrap();
    assert!(wire_points <= 80000);
    for p in v["plot_views"].as_array().unwrap() {
        assert!(p["data"]["shown"].as_u64().unwrap() <= 20000);
        assert_eq!(
            p["data"]["indices"].as_array().unwrap().len(),
            p["data"]["points"].as_array().unwrap().len()
        );
    }
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "preview_compensation",
            json!({"plot_id":p,"source":2,"target":3,"percent":20.})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    // A valid fluorescence plot on sample one while sample two stays active.
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings(2,3)}))
        .unwrap();
    let before = s.export_project().unwrap();
    let preview = s
        .dispatch(
            "preview_compensation",
            json!({"plot_id":p,"source":2,"target":3,"percent":20.}),
        )
        .unwrap();
    assert_eq!(preview["sample_id"], json!(first));
    assert_eq!(preview["plot_id"], p);
    assert_eq!(s.export_project().unwrap(), before);
    let again = s
        .dispatch(
            "preview_compensation",
            json!({"plot_id":p,"source":2,"target":3,"percent":30.}),
        )
        .unwrap();
    assert_eq!(preview["indices"], again["indices"]);
    s.dispatch(
        "quick_compensate",
        json!({"plot_id":p,"source":2,"target":3,"percent":20.}),
    )
    .unwrap();
    assert_eq!(s.active_id, second);
    assert!(s.samples[0].working.is_some());
    assert!(s.samples[1].working.is_none());
}
