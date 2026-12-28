use flow_core::{
    model::{Channel, Dataset},
    session::Session,
    smart::{qc, QcInput},
};
use serde_json::{json, Value};
fn dataset() -> Dataset {
    let n = 4000;
    let mut cols = vec![vec![]; 4];
    let mut seed = 12345u64;
    for e in 0..n {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        let x = (seed % 10000) as f32;
        let target = 20.;
        let z = (e % 31) as f32 * 7.;
        cols[0].push(x + 0.15 * target + 0.03 * z);
        cols[1].push(0.2 * x + target + 0.07 * z + ((seed >> 20) % 101) as f32 / 100. - 0.5);
        cols[2].push(0.02 * x + 0.08 * target + z);
        cols[3].push(e as f32 / 1000.);
    }
    Dataset {
        unavailable_channels: Default::default(),
        name: "Known spillover negative-anchor fixture".into(),
        channels: ["A", "B", "C", "Time"]
            .iter()
            .map(|s| Channel {
                name: s.to_string(),
                label: s.to_string(),
                range: 100000.,
            })
            .collect(),
        columns: cols,
        metadata: Default::default(),
    }
}
fn setup() -> (Session, Value) {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1.,0.15,0.03],[0.17,1.,0.07],[0.02,0.08,1.]],"method":"compensation"})).unwrap();
    let v=s.dispatch("add_gate",json!({"name":"Known B-negative","shape":{"type":"rectangle","x_min":-1e10,"x_max":1e10,"y_min":-1e10,"y_max":1e10}})).unwrap();
    let input = json!({"source":0,"target":1,"anchor_gate_id":v["gates"][0]["id"],"confirmed_negative":true,"max_change":0.05,"ridge":0.02});
    (s, input)
}
#[test]
fn smart_comp_recovers_truth_with_reverse_and_nuisance_spillover() {
    let (mut s, input) = setup();
    let raw = s.active().unwrap().original.columns.clone();
    let report = s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .unwrap();
    assert_eq!(report["input_basis"], "original");
    assert!(report["applicable"].as_bool().unwrap(), "{report}");
    assert!((report["suggested"].as_f64().unwrap() - 0.2).abs() < 0.001);
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.17
    );
    s.dispatch("smart_comp_apply", json!({"input":input,"expected":report}))
        .unwrap();
    assert_eq!(s.smart_comp_audit.len(), 1);
    assert_eq!(s.active().unwrap().original.columns, raw);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.17
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(restored.smart_comp_audit.len(), 1);
    assert_eq!(restored.active().unwrap().original.columns, raw);
}
#[test]
fn smart_comp_rejects_stale_unconfirmed_and_low_variance() {
    let (mut s, mut input) = setup();
    input["confirmed_negative"] = json!(false);
    assert!(s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .is_err());
    input["confirmed_negative"] = json!(true);
    let r = s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .unwrap();
    input["ridge"] = json!(0.5);
    assert!(s
        .dispatch("smart_comp_apply", json!({"input":input,"expected":r}))
        .is_err());
    s.samples[0].original.columns[0].fill(10.);
    s.samples[0].original.columns[2].fill(10.);
    assert!(s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .is_err());
}
#[test]
fn smart_comp_refuses_limit_and_no_improvement() {
    let (mut s, mut input) = setup();
    input["max_change"] = json!(0.005);
    let r = s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .unwrap();
    assert_eq!(r["applicable"], false);
    assert!(s
        .dispatch("smart_comp_apply", json!({"input":input,"expected":r}))
        .is_err());
}
fn qc_fixture() -> Dataset {
    let mut d = dataset();
    for i in 0..4000 {
        d.columns[0][i] = 1000. + (i % 37) as f32;
        d.columns[1][i] = 300. + (i % 23) as f32;
        d.columns[2][i] = 600. + (i % 29) as f32;
    }
    for v in &mut d.columns[0][800..1000] {
        *v += 30000.;
    }
    for i in 2000..4000 {
        d.columns[3][i] += if i < 2200 {
            (i - 2000) as f32 * 0.01
        } else {
            2.
        };
    }
    d.columns[1][3001] = 100001.;
    d.columns[2][3501] = f32::NAN;
    d
}
fn qc_input() -> Value {
    json!({"channels":[0,1,2],"time":3,"window":200,"threshold":6.})
}
#[test]
fn qc_detects_truth_preserves_raw_and_integrates_export_undo_project() {
    let mut s = Session::default();
    s.add_dataset(qc_fixture()).unwrap();
    let original = s.export_project().unwrap();
    let input = qc_input();
    let r = s
        .dispatch("smart_qc_preview", json!({"input":input}))
        .unwrap();
    assert_eq!(r["reason_counts"], json!([1, 1, 200, 200]));
    assert_eq!(r["flagged"], 402);
    s.dispatch("smart_qc_apply", json!({"input":input,"expected":r}))
        .unwrap();
    let sample = s.active().unwrap();
    let masks = sample.masks().unwrap();
    assert_eq!(
        masks[0].as_slice().unwrap().iter().filter(|v| **v).count(),
        3598
    );
    assert_eq!(
        masks[1].as_slice().unwrap().iter().filter(|v| **v).count(),
        402
    );
    for i in 0..4000 {
        assert_ne!(
            masks[0].as_slice().unwrap()[i],
            masks[1].as_slice().unwrap()[i]
        );
    }
    let f = flow_core::fcs::parse_fcs(&s.export_events("fcs", true).unwrap(), "good").unwrap();
    assert_eq!(f.events(), 3598);
    let expected: Vec<_> = sample.original.columns[0]
        .iter()
        .zip(masks[0].as_slice().unwrap())
        .filter_map(|(v, k)| k.then_some(v.to_bits()))
        .collect();
    assert_eq!(
        f.columns[0].iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        expected
    );
    let saved = s.export_project().unwrap();
    let mut t = Session::default();
    t.import_project(&saved).unwrap();
    assert_eq!(t.active().unwrap().masks().unwrap(), masks);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates.len(), 0);
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates.len(), 2);
    let o: Value = serde_json::from_str(&original).unwrap();
    let after: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(
        o["session"]["samples"][0]["original"],
        after["session"]["samples"][0]["original"]
    );
    let mut bad: Value = serde_json::from_str(&saved).unwrap();
    bad["session"]["samples"][0]["gates"][0]["quality"]["events"] = json!(1);
    assert!(t.import_project(&bad.to_string()).is_err());
    bad["version"] = json!(7);
    assert!(t.import_project(&bad.to_string()).is_err());
}
#[test]
fn qc_handles_missing_time_small_samples_stable_data_and_reset() {
    let mut d = dataset();
    for c in &mut d.columns[..3] {
        c.fill(100.);
    }
    let mut input: QcInput = serde_json::from_value(qc_input()).unwrap();
    let (_, r) = qc(&d, &input).unwrap();
    assert_eq!(r["flagged"], 0);
    input.time = None;
    let (_, r) = qc(&d, &input).unwrap();
    assert_eq!(r["flagged"], 0);
    assert_eq!(r["warnings"].as_array().unwrap().len(), 2);
    input.window = 1000;
    assert!(qc(&d, &input).is_err());
    input.window = 200;
    input.time = Some(3);
    d.columns[3][2000] = 0.;
    let (_, r) = qc(&d, &input).unwrap();
    assert!(r["reason_counts"][3].as_u64().unwrap() >= 200);
}

#[test]
fn robust_fit_tolerates_sparse_vertical_outliers_and_qc_previews_keep_ordinals() {
    let (mut s, input) = setup();
    for e in (0..4000).step_by(20) {
        s.samples[0].original.columns[1][e] += 5000.;
    }
    let r = s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .unwrap();
    assert!(
        (r["suggested"].as_f64().unwrap() - 0.2).abs() < 0.001,
        "{r}"
    );
    let mut q = Session::default();
    let mut d = qc_fixture();
    for c in &mut d.columns {
        let copy = c.clone();
        for _ in 0..9 {
            c.extend_from_slice(&copy);
        }
    }
    q.add_dataset(d).unwrap();
    let input = qc_input();
    let r = q
        .dispatch("smart_qc_preview", json!({"input":input}))
        .unwrap();
    q.dispatch("smart_qc_apply", json!({"input":input,"expected":r}))
        .unwrap();
    q.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"compensation"}),
    )
    .unwrap();
    let p = q
        .dispatch(
            "preview_compensation",
            json!({"source":0,"target":1,"percent":5.}),
        )
        .unwrap();
    let masks = q.active().unwrap().masks().unwrap();
    for e in p["indices"].as_array().unwrap() {
        assert!(masks[0].as_slice().unwrap()[e.as_u64().unwrap() as usize]);
    }
    assert!(p["indices"].as_array().unwrap().len() < 40000);
}

#[test]
fn qc_reparents_existing_dynamic_gates_and_undo_restores_the_graph() {
    let mut s = Session::default();
    let v = s.add_dataset(qc_fixture()).unwrap();
    let v=s.dispatch("add_gate",json!({"plot_id":v["active_plot_id"],"name":"Existing owned gate","shape":{"type":"rectangle","x_min":-1e10,"x_max":1e10,"y_min":-1e10,"y_max":1e10}})).unwrap();
    let owned = v["gates"][0]["id"].clone();
    assert_eq!(v["gates"][0]["count"], 4000);
    let input = qc_input();
    let report = s
        .dispatch("smart_qc_preview", json!({"input":input}))
        .unwrap();
    let v = s
        .dispatch("smart_qc_apply", json!({"input":input,"expected":report}))
        .unwrap();
    let gate = v["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == owned)
        .unwrap();
    assert_eq!(gate["count"], 3598);
    assert!(gate["parent_id"].is_string());
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    let v = s.view().unwrap();
    assert_eq!(v["gates"][0]["count"], 4000);
    assert!(v["gates"][0]["parent_id"].is_null());
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.view().unwrap()["gates"][0]["count"], 3598);
}

#[test]
fn correct_baseline_is_not_adjusted_for_sampling_noise() {
    let (mut s, input) = setup();
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1.,0.15,0.03],[0.2,1.,0.07],[0.02,0.08,1.]],"method":"compensation"})).unwrap();
    let report = s
        .dispatch("smart_comp_preview", json!({"input":input}))
        .unwrap();
    assert_eq!(report["applicable"], false, "{report}");
    assert!(s
        .dispatch("smart_comp_apply", json!({"input":input,"expected":report}))
        .is_err());
}

#[test]
fn qc_sample_preview_is_targeted_read_only_and_cannot_apply_to_active_sample() {
    let mut s = Session::default();
    s.add_dataset(qc_fixture()).unwrap();
    let first = s.active().unwrap().id.clone();
    let input = qc_input();
    let expected = s.dispatch("smart_qc_preview", json!({"input":input})).unwrap();
    s.add_dataset(dataset()).unwrap();
    assert_ne!(s.active().unwrap().id, first);
    let before = s.export_project().unwrap();
    let result = s.dispatch("smart_qc_sample_preview", json!({
        "sample_id":first, "input":input
    })).unwrap();
    assert_eq!(result, expected);
    for id in [Value::Null, json!(7), json!("unknown")] {
        assert!(s.dispatch("smart_qc_sample_preview", json!({
            "input":input, "sample_id":id
        })).is_err());
    }
    assert!(s.dispatch("smart_qc_sample_preview", json!({"input":input})).is_err());
    assert!(s.dispatch("smart_qc_apply", json!({
        "input":input, "sample_id":first, "expected":result
    })).is_err());
    assert!(s.dispatch("smart_qc_apply", json!({"input":input,"expected":result})).is_err());
    assert_eq!(before, s.export_project().unwrap());
}
