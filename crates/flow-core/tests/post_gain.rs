use flow_core::{
    fcs,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn setup() -> (Session, Value) {
    let mut s = Session::default();
    let view = s
        .add_dataset(Dataset {
            name: "post_gain".into(),
            channels: ["FITC-A", "PE-A"]
                .into_iter()
                .map(|name| Channel {
                    name: name.into(),
                    label: String::new(),
                    range: 1024.,
                })
                .collect(),
            columns: vec![vec![-5., 0., 1., 10., 100.], vec![0., 1., 5., 20., 60.]],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        })
        .unwrap();
    let request = json!({"sample_id":view["active_id"],"channel":0,"gains":[2.,1.],"gate_id":null});
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    )
    .unwrap();
    (s, request)
}

#[test]
fn final_values_follow_compensation_and_cannot_replay_source_processing() {
    let (mut s, mut request) = setup();
    let snapshot = s.export_project().unwrap();
    let raw = s.export_raw_events("fcs", false).unwrap();
    let current = s.active().unwrap().data().columns.clone();
    let before = s.export_events("csv", false).unwrap();
    let preview = s.dispatch("preview_post_gain", request.clone()).unwrap();
    assert_eq!(preview["before"]["valid_count"], 5);
    assert_eq!(
        preview["after"]["mean"].as_f64().unwrap(),
        2. * preview["before"]["mean"].as_f64().unwrap()
    );
    assert_eq!(
        preview["adjusted"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_u64().unwrap())
            .sum::<u64>(),
        5
    );
    request["format"] = json!("csv");
    let csv = String::from_utf8(s.export_post_gain_events(request.clone()).unwrap()).unwrap();
    assert_eq!(csv.lines().next(), Some("\"FITC-A*\",\"PE-A\""));
    request["format"] = json!("fcs");
    let bytes = s.export_post_gain_events(request).unwrap();
    let exported = fcs::parse_fcs(&bytes, "final.fcs").unwrap();
    assert_eq!(exported.metadata["FLOWFORGE_PROCESSING"], "post_gain");
    assert_eq!(exported.columns[1], current[1]);
    assert_eq!(
        exported.columns[0],
        current[0].iter().map(|x| x * 2.).collect::<Vec<_>>()
    );
    let mut opened = Session::default();
    opened.import_fcs("final.fcs", &bytes).unwrap();
    assert!(opened.active().unwrap().compensation_state.is_none());
    assert_eq!(opened.active().unwrap().data().columns, exported.columns);
    assert_eq!(s.export_raw_events("fcs", false).unwrap(), raw);
    assert_eq!(s.export_events("csv", false).unwrap(), before);
    assert_eq!(s.export_project().unwrap(), snapshot);
}

#[test]
fn rejects_stale_requests_nonpositive_gain_overflow_and_control_owners() {
    let (mut s, mut request) = setup();
    request["format"] = json!("fcs");
    let snapshot = s.export_project().unwrap();
    for (field, value) in [
        ("sample_id", json!("stale")),
        ("channel", json!(9)),
        ("gate_id", json!("missing")),
        ("gains", json!([1.])),
        ("gains", json!([0., 1.])),
        ("gains", json!([-1., 1.])),
        ("gains", json!([1e45, 1.])),
    ] {
        let mut bad = request.clone();
        bad[field] = value;
        assert!(s.dispatch("preview_post_gain", bad.clone()).is_err());
        assert!(s.export_post_gain_events(bad).is_err());
    }
    assert_eq!(s.export_project().unwrap(), snapshot);
    s.samples[0].compensation_control = true;
    assert!(s.dispatch("preview_post_gain", request.clone()).is_err());
    assert!(s.export_post_gain_events(request).is_err());
}

fn apply(s: &mut Session, gains: [f64; 2]) -> Result<Value, String> {
    let sample = s.active().unwrap();
    let r = json!({"sample_id":sample.id,"channels":["FITC-A","PE-A"],"gains":gains,"expected":sample.post_gain});
    s.dispatch("set_post_gain", r)
}

#[test]
fn edit_replaces_after_compensation_and_roundtrips_without_multiplying_twice() {
    let (mut s, mut request) = setup();
    let base = s.active().unwrap().data().clone();
    let source = s.export_raw_events("fcs", false).unwrap();
    let unscaled = s.export_events("csv", false).unwrap();
    request["format"] = json!("csv");
    let projected = s.dispatch("preview_post_gain", request.clone()).unwrap();
    let preview_csv = s.export_post_gain_events(request.clone()).unwrap();
    let gained = apply(&mut s, [2., 1.]).unwrap();
    assert_eq!(gained["samples"][0]["post_gain"], json!([2., 1.]));
    assert_eq!(gained["edit_history"]["undo_label"], "set_post_gain");
    assert_eq!(
        s.dispatch("preview_post_gain", request.clone()).unwrap(),
        projected
    );
    assert_eq!(
        s.export_post_gain_events(request.clone()).unwrap(),
        preview_csv
    );
    assert_eq!(s.export_raw_events("fcs", false).unwrap(), source);
    assert_eq!(s.export_events("csv", false).unwrap(), unscaled);
    let sample = s.active().unwrap();
    assert_eq!(sample.data().columns[1], base.columns[1]);
    let project = s.export_project().unwrap();
    let mut j: Value = serde_json::from_str(&project).unwrap();
    assert_eq!(j["version"], 75);
    assert!(j["session"]["samples"][0].get("gained").is_none());
    let mut reopened = Session::default();
    reopened.import_project(&project).unwrap();
    assert_eq!(
        reopened.active().unwrap().data().columns,
        sample.data().columns
    );
    assert_eq!(
        reopened.active().unwrap().ungained_data().columns,
        base.columns
    );
    j["version"] = json!(74);
    assert!(reopened.import_project(&j.to_string()).is_err());
    j["version"] = json!(75);
    for bad in [json!([2.]), json!([2., -1.]), json!([1e300, 2.])] {
        j["session"]["samples"][0]["post_gain"] = bad;
        assert!(reopened.import_project(&j.to_string()).is_err());
        assert_eq!(reopened.export_project().unwrap(), project);
    }
    request["gains"] = json!([3., 1.]);
    apply(&mut s, [3., 1.]).unwrap();
    assert_eq!(
        s.active().unwrap().data().columns[0],
        base.columns[0].iter().map(|&v| 3. * v).collect::<Vec<_>>()
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        s.active().unwrap().data().columns,
        reopened.active().unwrap().data().columns
    );
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().post_gain, Some(vec![3., 1.]));
    apply(&mut s, [1., 1.]).unwrap();
    assert_eq!(s.active().unwrap().data().columns, base.columns);
    assert!(s.active().unwrap().post_gain.is_none());
    assert_eq!(
        serde_json::from_str::<Value>(&s.export_project().unwrap()).unwrap()["session"]["samples"]
            [0]
        .get("post_gain"),
        None
    );
}

#[test]
fn masks_recompute_at_fixed_coordinates_and_control_export_membership() {
    let (mut s, _) = setup();
    s.dispatch("undo_compensation", json!({})).unwrap();
    let id = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":id,"settings":{"x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100},"axis_ranges":{"x":[-20.,800.],"y":[0.,500.]}})).unwrap();
    let before = s
        .dispatch(
            "add_gate",
            json!({"plot_id":id,"shape":{"type":"range","min":7,"max":15},"name":"fixed"}),
        )
        .unwrap();
    assert_eq!(before["gates"][0]["count"], 1);
    let after = apply(&mut s, [2., 1.]).unwrap();
    assert_eq!(after["gates"][0]["count"], 0);
    assert_ne!(after["plot"], before["plot"]);
    let applied = apply(&mut s, [10., 1.]).unwrap();
    assert_eq!(applied["gates"][0]["count"], 1);
    let sample = s.active().unwrap();
    let mut req = json!({"sample_id":sample.id,"gate_id":sample.gates[0].id,"expected_count":1,"format":"fcs31","range":"default","aliases":false,"raw":false});
    for factor in [None, Some(10.)] {
        if let Some(g) = factor {
            req["gains"] = json!([g, 1.]);
        }
        let bytes = s.export_event_selection(req.clone()).unwrap();
        let out = fcs::parse_fcs(&bytes, "result").unwrap();
        assert_eq!(out.columns[0], vec![factor.unwrap_or(1.) as f32]);
        assert_eq!(out.columns[1], vec![5.]);
    }
    let v = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(v["gates"][0]["count"], 0);
    let v = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(v["gates"][0]["count"], 1);
    assert!(v["samples"][0].get("post_gain").is_none());
}

#[test]
fn model_updates_rebuild_gain_using_ungained_original_and_compensation_history() {
    let (mut s, _) = setup();
    let (mut parallel, _) = setup();
    apply(&mut s, [2., 0.5]).unwrap();
    for (cmd, payload) in [
        (
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.,0.02],[0.08,1.]],"method":"compensation"}),
        ),
        ("undo_compensation", json!({})),
        ("redo_compensation", json!({})),
    ] {
        s.dispatch(cmd, payload.clone()).unwrap();
        parallel.dispatch(cmd, payload).unwrap();
        let a = s.active().unwrap();
        let b = parallel.active().unwrap();
        assert_eq!(a.ungained_data().columns, b.data().columns);
        assert_eq!(a.original.columns, b.original.columns);
        for (i, g) in [2., 0.5].iter().enumerate() {
            assert_eq!(
                a.data().columns[i],
                b.data().columns[i]
                    .iter()
                    .map(|v| g * v)
                    .collect::<Vec<f32>>()
            );
        }
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        s.active().unwrap().data().columns,
        parallel.active().unwrap().data().columns
    );
}

#[test]
fn invalid_and_stale_edits_are_atomic_and_overlays_target_exact_owner() {
    let (mut s, _) = setup();
    let saved = s.export_project().unwrap();
    for invalid in [[-1., 1.], [1., 0.], [1., 1e300]] {
        assert!(apply(&mut s, invalid).is_err());
        assert_eq!(s.export_project().unwrap(), saved);
    }
    let sid = s.active().unwrap().id.clone();
    let r = json!({"sample_id":sid,"channels":["FITC-A","PE-A"],"expected":null,"gains":[2.,1.]});
    let additional = s.active().unwrap().original.clone();
    s.add_dataset(additional).unwrap();
    let view = s.dispatch("set_post_gain", r.clone()).unwrap();
    assert_ne!(view["active_id"], sid);
    assert!(s.active().unwrap().post_gain.is_none());
    assert!(s.samples[0].post_gain.is_some());
    assert!(s.dispatch("set_post_gain", r).is_err());
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.samples[0].post_gain.is_none());
    s.samples[0].compensation_control = true;
    assert!(apply(&mut s, [2., 1.]).is_err());
    assert!(s.samples[0].post_gain.is_none());
}

#[test]
fn zoomed_preview_does_not_clamp_outliers_or_change_the_statistics() {
    let (mut s, mut request) = setup();
    s.dispatch("undo_compensation", json!({})).unwrap();
    let all = s.dispatch("preview_post_gain", request.clone()).unwrap();
    request["domain"] = json!([0., 10.]);
    let zoom = s.dispatch("preview_post_gain", request.clone()).unwrap();
    assert_eq!(zoom["before"], all["before"]);
    assert_eq!(zoom["after"], all["after"]);
    assert_eq!(zoom["domain"], request["domain"]);
    for (name, n) in [("reference", 3), ("adjusted", 2)] {
        assert_eq!(
            zoom[name]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(Value::as_u64)
                .sum::<u64>(),
            n
        );
    }
    request["domain"] = json!([10., 10.]);
    assert!(s.dispatch("preview_post_gain", request).is_err());
}
