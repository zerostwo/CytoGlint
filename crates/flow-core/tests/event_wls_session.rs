use flow_core::{
    compensation::CompensationState,
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn data(reordered: bool) -> Dataset {
    let channels: Vec<_> = ["Detector-A", "Detector-B", "Detector-C"]
        .iter()
        .map(|n| Channel {
            name: (*n).into(),
            label: (*n).into(),
            range: 10000.,
        })
        .collect();
    let columns = vec![
        vec![4., -4., 400., 0.],
        vec![9., 9., 900., 0.],
        vec![14., 10., 1400., 0.],
    ];
    let order = if reordered {
        vec![2, 0, 1]
    } else {
        vec![0, 1, 2]
    };
    Dataset {
        unavailable_channels: Default::default(),
        name: "Event weight data".into(),
        channels: order.iter().map(|i| channels[*i].clone()).collect(),
        columns: order.iter().map(|i| columns[*i].clone()).collect(),
        metadata: Default::default(),
    }
}
fn model() -> Value {
    json!({"channels":[0,1,2],"matrix":[[1,0],[0,1],[1,1]],"method":"wls_event","weights":null,"source_channels":[{"name":"Dye-A","label":"Dye A","range":10000},{"name":"Dye-B","label":"Dye B","range":10000}],"event_weight_models":null})
}
fn custom() -> Value {
    json!({"mfi0":0,"sd0":2,"cv_limit":0,"alpha":1,"beta":0.5})
}
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(data(false)).unwrap();
    s.dispatch("compensate", model()).unwrap();
    s.dispatch("plot",json!({"x":3,"y":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100})).unwrap();
    s
}
fn near(a: f32, b: f64) {
    assert!((a as f64 - b).abs() < 1e-4, "{a} versus {b}")
}
#[test]
fn public_event_wls_matches_independent_weighted_solution_and_preserves_signed_originals() {
    let s = setup();
    let d = s.active().unwrap().data();
    let original = &s.active().unwrap().original;
    for i in 0..4 {
        let a = original.columns[0][i] as f64;
        let b = original.columns[1][i] as f64;
        let c = original.columns[2][i] as f64;
        let w = [a, b, c].map(|v| 1. / (10. + v.abs().sqrt()).powi(2));
        let delta = c - a - b;
        let x = a + delta / (1. + w[0] / w[1] + w[0] / w[2]);
        let y = b + delta / (1. + w[1] / w[0] + w[1] / w[2]);
        near(d.columns[3][i], x);
        near(d.columns[4][i], y);
    }
    assert_eq!(original.columns, data(false).columns);
    assert_eq!(&d.columns[..3], &original.columns);
    assert!(d.columns[3][1] < 0.);
    let bytes = s.export_events("fcs", false).unwrap();
    let read = flow_core::fcs::parse_fcs(&bytes, "readback").unwrap();
    assert_eq!(read.columns, d.columns);
}
#[test]
fn event_models_participate_in_reference_identity_and_only_reference_change_rebuilds_cache() {
    let mut s = setup();
    let old_model = s.active().unwrap().compensation_state.clone().unwrap();
    let original = s.active().unwrap().original.columns.clone();
    let ptr = s.active().unwrap().unmixed_cache.as_ref().unwrap().columns[3].as_ptr();
    s.dispatch(
        "quick_compensate",
        json!({"source":3,"target":4,"percent":20}),
    )
    .unwrap();
    assert_eq!(
        s.active().unwrap().unmixed_cache.as_ref().unwrap().columns[3].as_ptr(),
        ptr
    );
    assert!(s
        .active()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .reference_matches(&old_model));
    let mut changed =
        serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
    changed["event_weight_models"] = json!([custom(), null, null]);
    let parsed: CompensationState = serde_json::from_value(changed.clone()).unwrap();
    assert!(!parsed.reference_matches(&old_model));
    let expected = parsed
        .apply(&s.active().unwrap().original)
        .unwrap()
        .0
        .columns;
    s.dispatch("compensate", changed).unwrap();
    assert_ne!(
        s.active().unwrap().unmixed_cache.as_ref().unwrap().columns[3].as_ptr(),
        ptr
    );
    assert_eq!(s.active().unwrap().data().columns, expected);
    assert_eq!(s.active().unwrap().original.columns, original);
    s.dispatch("reset_residual", json!({})).unwrap();
    let expected = s
        .active()
        .unwrap()
        .unmixed_cache
        .as_ref()
        .unwrap()
        .columns
        .clone();
    assert_eq!(s.active().unwrap().data().columns, expected);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s
        .active()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .residual_matrix
        .is_some());
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .event_weight_models,
        None
    );
}
#[test]
fn copy_maps_detector_models_by_names_and_residual_only_retains_target_models() {
    let mut s = setup();
    let source = s.active_id.clone().unwrap();
    let mut m = model();
    m["event_weight_models"] = json!([custom(), null, null]);
    s.dispatch("compensate", m).unwrap();
    let source_model = s.active().unwrap().compensation_state.clone().unwrap();
    let expected = s.active().unwrap().data().columns[3..].to_vec();
    s.add_dataset(data(true)).unwrap();
    let target = s.active_id.clone().unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    let copied = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert_eq!(copied.channels, vec![1, 2, 0]);
    assert_eq!(copied.event_weight_models, source_model.event_weight_models);
    assert_eq!(&s.active().unwrap().data().columns[3..], expected);
    let mut target_model = copied.clone();
    target_model.event_weight_models = None;
    s.commit_compensation_model(Some(target_model)).unwrap();
    s.dispatch("select_sample", json!({"id":source})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":3,"target":4,"percent":25}),
    )
    .unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"residual"}),
    )
    .unwrap();
    let target_sample = s.samples.iter().find(|s| s.id == target).unwrap();
    assert!(target_sample
        .compensation_state
        .as_ref()
        .unwrap()
        .event_weight_models
        .is_none());
    assert_eq!(
        target_sample
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[1][0],
        0.25
    );
    s.dispatch("reset_residual", json!({})).unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"reference"}),
    )
    .unwrap();
    let copied = s
        .samples
        .iter()
        .find(|s| s.id == target)
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap();
    assert_eq!(copied.event_weight_models, source_model.event_weight_models);
    assert_eq!(copied.residual_matrix.as_ref().unwrap()[1][0], 0.25);
}
#[test]
fn project_rebuilds_event_cache_and_old_fixed_wls_remains_distinct() {
    let mut s = setup();
    let mut m = model();
    m["event_weight_models"] = json!([custom(), null, null]);
    s.dispatch("compensate", m).unwrap();
    let expected = s.active().unwrap().data().columns.clone();
    let model = s.active().unwrap().compensation_state.clone();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["samples"][0]["working"]["column_bits"][3][0] = json!(999_f32.to_bits());
    let mut loaded = Session::default();
    loaded.import_project(&project.to_string()).unwrap();
    assert_eq!(loaded.active().unwrap().compensation_state, model);
    assert_eq!(loaded.active().unwrap().data().columns, expected);
    let mut fixed = serde_json::to_value(model.unwrap()).unwrap();
    fixed["method"] = json!("wls");
    fixed["weights"] = json!([1, 1, 1]);
    fixed.as_object_mut().unwrap().remove("event_weight_models");
    loaded.dispatch("compensate", fixed).unwrap();
    near(loaded.active().unwrap().data().columns[3][0], 4. + 1. / 3.);
    assert_ne!(loaded.active().unwrap().data().columns[3], expected[3]);
}
#[test]
fn invalid_models_and_mixed_fields_fail_atomically_in_commands_and_projects() {
    let mut s = setup();
    let before = s.export_project().unwrap();
    for case in 0..7 {
        let mut bad = model();
        match case {
            0 => bad["weights"] = json!([1, 1, 1]),
            1 => bad["event_weight_models"] = json!([null]),
            2 => {
                let mut invalid = custom();
                invalid["sd0"] = json!(0);
                bad["event_weight_models"] = json!([invalid, null, null]);
            }
            3 => {
                bad["method"] = json!("ls");
                bad["event_weight_models"] = json!([null, null, null]);
            }
            4 => bad["matrix"] = json!([[-1, 0], [-2, 0], [-3, 0]]),
            5 => bad["matrix"] = json!([[1, 1], [2, 2], [3, 3]]),
            _ => {
                let mut overflow = custom();
                overflow["beta"] = json!(1000);
                bad["event_weight_models"] = json!([overflow, null, null]);
            }
        }
        assert!(s.dispatch("compensate", bad.clone()).is_err());
        assert_eq!(s.export_project().unwrap(), before);
        let mut project: Value = serde_json::from_str(&before).unwrap();
        project["session"]["samples"][0]["compensation_state"] = bad;
        assert!(s.import_project(&project.to_string()).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
}
#[test]
fn reference_nonpositive_clipping_is_event_mode_only_and_input_model_is_unchanged() {
    let mut s = setup();
    let mut m = model();
    m["matrix"] = json!([[1, -0.5], [0, 1], [1, 1]]);
    let supplied: Vec<Vec<f64>> = serde_json::from_value(m["matrix"].clone()).unwrap();
    let view = s.dispatch("compensate", m).unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        supplied
    );
    assert!(view["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s.as_str().unwrap().contains("clipp")));
    let reference = setup();
    let mut plain =
        serde_json::to_value(s.active().unwrap().compensation_state.as_ref().unwrap()).unwrap();
    plain["method"] = json!("ls");
    let plain: CompensationState = serde_json::from_value(plain).unwrap();
    assert_ne!(
        plain
            .apply(&s.active().unwrap().original)
            .unwrap()
            .0
            .columns,
        reference.active().unwrap().data().columns
    );
    assert_eq!(
        s.active().unwrap().data().columns,
        reference.active().unwrap().data().columns
    );
}
#[test]
fn square_event_mode_uses_ls_fallback_and_reports_it() {
    let mut s = Session::default();
    s.add_dataset(data(false)).unwrap();
    let square = json!({"channels":[0,1],"matrix":[[1,0.2],[0.1,1]],"method":"wls_event","event_weight_models":[custom(),null]});
    let mut plain = square.clone();
    plain["method"] = json!("ls");
    plain.as_object_mut().unwrap().remove("event_weight_models");
    let expected: CompensationState = serde_json::from_value(plain).unwrap();
    let expected = expected
        .apply(&s.active().unwrap().original)
        .unwrap()
        .0
        .columns;
    let view = s.dispatch("compensate", square).unwrap();
    assert_eq!(s.active().unwrap().data().columns, expected);
    assert!(view["warnings"].as_array().unwrap().iter().any(|v| v
        .as_str()
        .unwrap()
        .contains("unweighted least-squares fallback")));
}
#[test]
fn copying_to_mixed_valid_and_missing_detector_targets_is_atomic() {
    let mut s = setup();
    let source = s.active_id.clone().unwrap();
    s.add_dataset(data(true)).unwrap();
    let good = s.active_id.clone().unwrap();
    let mut missing = data(false);
    missing.channels.pop();
    missing.columns.pop();
    s.add_dataset(missing).unwrap();
    let bad = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s
        .dispatch(
            "share_compensation",
            json!({"source_id":source,"target_ids":[good,bad],"mode":"copy","scope":"all"})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
    assert!(s.samples[1].compensation_state.is_none());
}
