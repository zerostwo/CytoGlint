//! Real review import, grid and continuous twins, and a second acquisition
//! with the same named detectors in a different order.
use crate::{fcs, model::synthetic_demo, plots::gate_masks, session::Session};
use serde_json::{json, Value};

// Interior points, exact ties, both refinement bands and the top/left edges.
// The last two fields are independent grid and continuous membership oracles.
const CASES: &[(f32, f32, bool, bool)] = &[
    (80.1, 80.4, false, true),
    (80.1, 80.6, true, true),
    (80.1, 80.5, false, true),
    (8.1, 8.4, true, true),
    (248.1, 248.4, true, true),
    (10.1, 10.4, false, true),
    (245.1, 245.4, false, true),
    (-0.001, 18., false, false),
    (0., 18., true, true),
    (170., 256., false, true),
    (80.25, 80.25, false, true),
    (140., 60., false, false),
];
const N: usize = CASES.len() * 10;

fn settings(x: usize, y: usize) -> Value {
    json!({"x":x,"y":y,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})
}
fn fixture() -> (Session, Value, Value) {
    let mut data = synthetic_demo(N);
    data.metadata.insert("FLOWFORGE_NCF_SD".into(), "7".into());
    data.metadata.insert("FLOWFORGE_NCF_SC".into(), "8".into());
    for i in 0..N {
        let (x, y, _, _) = CASES[i % CASES.len()];
        data.columns[2][i] = x;
        data.columns[3][i] = y;
        data.columns[4][i] = i as f32;
    }
    let spec = json!({
        "sd":"7","sc":"8","well":"B2","plate":"Test","events":N,
        "channels":data.channels.iter().map(|c|&c.name).collect::<Vec<_>>(),
        "compensation":{"method":"compensation","channels":[2,3],"matrix":[[1.,0.],[0.,1.]]},
        "plots":[{"id":"p10","name":"Source","kind":"scatter","ranges":{},"settings":settings(2,3)}],
        "gates":[{"id":"g10","name":"Grid","owner":"p10","polygon_rule":"ncf_grid_v1",
            "shape":{"type":"polygon","vertices":[[0.,0.],[256.,256.],[0.,256.]]}}]
    });
    let bytes = fcs::write_fcs(&data, None).unwrap();
    let mut s = Session::from_ncf_review("source", &bytes, &spec.to_string()).unwrap();
    let mut target = s.samples[0].original.clone();
    target.name = "reordered".into();
    target.metadata.clear();
    target.channels.swap(2, 3);
    target.columns.swap(2, 3);
    s.add_dataset(target).unwrap();
    let settings = settings(3, 2);
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot", json!({"plot_id":p,"settings":settings}))
        .unwrap();
    let view = s.view().unwrap();
    let gate = &view["samples"][0]["gates"][0];
    assert_eq!(gate["polygon_rule"], "ncf_grid_v1");
    let add = json!({"name":"Copy","plot_id":p,"shape":gate["shape"],"polygon_rule":gate["polygon_rule"]});
    let mut native = gate["shape"].clone();
    native["polygon_rule"] = gate["polygon_rule"].clone();
    let query = json!({"base_sample_id":s.samples[0].id,"plot_id":"p10","sample_id":s.samples[1].id,
        "gate_id":null,"preview":false,"shapes":[native,gate["shape"]],"percentiles":[50.]});
    (s, add, query)
}

fn mask(s: &Session, sample: usize, gate: usize) -> Vec<bool> {
    let sample = &s.samples[sample];
    gate_masks(sample.data(), &sample.gates).unwrap()[gate]
        .as_slice()
        .unwrap()
        .to_vec()
}

#[test]
fn copied_grid_keeps_event_identity_through_edit_undo_and_project_reopen() {
    let (mut s, mut add, _) = fixture();
    let source = mask(&s, 0, 0);
    assert_eq!(
        source,
        (0..N).map(|i| CASES[i % CASES.len()].2).collect::<Vec<_>>()
    );
    s.dispatch("add_gate", add.clone()).unwrap();
    let stored = &s.samples[1].gates[0];
    let id = stored.id.clone();
    assert_eq!(
        (stored.geometry().unwrap().x, stored.geometry().unwrap().y),
        (3, 2)
    );
    assert_eq!(mask(&s, 1, 0), source);
    add.as_object_mut().unwrap().remove("polygon_rule");
    add["name"] = json!("Continuous");
    s.dispatch("add_gate", add).unwrap();
    let continuous = mask(&s, 1, 1);
    assert_eq!(
        continuous,
        (0..N).map(|i| CASES[i % CASES.len()].3).collect::<Vec<_>>()
    );
    assert_ne!(source, continuous);
    let before = s.export_project().unwrap();
    let shape = json!({"type":"polygon","vertices":[[0.,0.],[128.,256.],[0.,256.]]});
    s.dispatch("set_gate", json!({"id":id,"shape":shape}))
        .unwrap();
    let edited = mask(&s, 1, 0);
    assert_ne!(edited, source);
    assert_eq!(mask(&s, 1, 1), continuous);
    assert_eq!(mask(&s, 0, 0), source);
    let after = s.export_project().unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    let mut restored = Session::default();
    restored
        .import_project(&s.export_review_project().unwrap())
        .unwrap();
    assert_eq!(mask(&restored, 1, 0), edited);
    assert_eq!(mask(&restored, 1, 1), continuous);
    let gates = &restored.view().unwrap()["samples"][1]["gates"];
    assert_eq!(gates[0]["polygon_rule"], "ncf_grid_v1");
    assert!(gates[1].get("polygon_rule").is_none());
}

#[test]
fn mixed_overlay_uses_full_layer_masks_and_an_independent_recipient_parent() {
    let (mut s, mut add, mut q) = fixture();
    let source = mask(&s, 0, 0);
    let count = source.iter().filter(|&&v| v).count();
    q["preview"] = json!(true);
    let full = s.dispatch("overlay_query", q.clone()).unwrap();
    assert_eq!(full["settings"]["x"], 3);
    assert_eq!(full["settings"]["y"], 2);
    assert_eq!(full["preview"]["shown"], 100);
    assert_eq!(full["parent_count"], N);
    assert_eq!(full["results"][0]["count"], count);
    assert_eq!(full["results"][0]["shape"], q["shapes"][0]);
    assert_eq!(full["results"][1]["shape"], q["shapes"][1]);
    assert_ne!(full["results"][0]["count"], full["results"][1]["count"]);
    let p = s.samples[1].plots[0].id.clone();
    s.dispatch(
        "set_plot",
        json!({"plot_id":p,"settings":settings(4,4),"kind":"histogram"}),
    )
    .unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":p,"name":"Parent","shape":{"type":"range","min":0.,"max":49.}}),
    )
    .unwrap();
    let parent = s.samples[1].gates[0].id.clone();
    s.dispatch(
        "create_plot",
        json!({"kind":"scatter","settings":settings(3,2),"population_gate_id":parent}),
    )
    .unwrap();
    add["plot_id"] = json!(s.samples[1].active_plot_id);
    s.dispatch("add_gate", add).unwrap();
    assert_eq!(s.samples[1].gates[1].parent_id.as_ref(), Some(&parent));
    q["gate_id"] = json!(parent);
    q["preview"] = json!(false);
    // Isolate every event using an independent index channel. Aggregate counts
    // alone would not detect two opposite classification errors.
    for (i, &expected) in source.iter().enumerate() {
        s.dispatch(
            "set_gate",
            json!({"id":parent,"shape":{"type":"range","min":i as f64-0.25,"max":i as f64+0.25}}),
        )
        .unwrap();
        let m = mask(&s, 1, 1);
        assert_eq!(m[i], expected);
        assert_eq!(
            m.iter().filter(|&&keep| keep).count(),
            usize::from(expected)
        );
        let before = s.export_project().unwrap();
        let row = s.dispatch("overlay_query", q.clone()).unwrap();
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(row["parent_count"], 1);
        let (x, y, _, normal) = CASES[i % CASES.len()];
        for (part, inside) in [expected, normal].into_iter().enumerate() {
            let result = &row["results"][part];
            assert_eq!(result["count"], usize::from(inside), "event {i}");
            assert_eq!(result["percent_parent"], if inside { 100. } else { 0. });
            assert_eq!(result["x"]["mean"], json!(inside.then_some(x as f64)));
            assert_eq!(
                result["y"]["percentiles"][0],
                json!(inside.then_some(y as f64))
            );
        }
    }
}

#[test]
fn invalid_or_misplaced_rules_never_fall_back_to_continuous_membership() {
    let (mut s, add, q) = fixture();
    s.dispatch("add_gate", add.clone()).unwrap();
    let id = s.samples[1].gates[0].id.clone();
    let before = s.export_project().unwrap();
    let history = s.edit_history.len();
    for rule in [
        json!("ncf_grid_v2"),
        json!(null),
        json!(2),
        json!(false),
        json!({}),
    ] {
        let mut bad = add.clone();
        bad["polygon_rule"] = rule.clone();
        assert!(s.dispatch("add_gate", bad).is_err());
        let mut bad = q.clone();
        bad["shapes"][0]["polygon_rule"] = rule;
        assert!(s.dispatch("overlay_query", bad).is_err());
    }
    let mut nested = add.clone();
    nested.as_object_mut().unwrap().remove("polygon_rule");
    nested["shape"] = q["shapes"][0].clone();
    assert!(s.dispatch("add_gate", nested).is_err());
    assert!(s
        .dispatch("set_gate", json!({"id":id,"polygon_rule":null}))
        .is_err());
    let rectangle = json!({"type":"rectangle","x_min":0.,"x_max":256.,"y_min":0.,"y_max":256.});
    let mut bad = add.clone();
    bad["shape"] = rectangle.clone();
    assert!(s.dispatch("add_gate", bad).is_err());
    assert!(s
        .dispatch("set_gate", json!({"id":id,"shape":rectangle}))
        .is_err());
    let mut bad = q.clone();
    bad["shapes"][0] = rectangle;
    bad["shapes"][0]["polygon_rule"] = json!("ncf_grid_v1");
    assert!(s.dispatch("overlay_query", bad).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.edit_history.len(), history);
}
