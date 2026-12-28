use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};

fn data(name: &str, second: bool, reorder: bool) -> Dataset {
    let mut channels: Vec<_> = ["FSC-A", "SSC-A", "FL1-A", "FL2-A"]
        .iter()
        .map(|s| Channel {
            name: (*s).into(),
            label: (*s).into(),
            range: 10000.,
        })
        .collect();
    let mut columns = vec![vec![], vec![], vec![], vec![]];
    for i in 0..100 {
        let positive = i >= 50;
        let a = 10. + if positive && !second { 1000. } else { 0. };
        let b = 20. + if positive && second { 1000. } else { 0. };
        for (column, value) in [
            if positive { 1.25 } else { 0.25 },
            1.,
            a + 0.1 * b,
            0.2 * a + b,
        ]
        .into_iter()
        .enumerate()
        {
            columns[column].push(value);
        }
    }
    if reorder {
        channels = [3, 1, 0, 2].iter().map(|i| channels[*i].clone()).collect();
        columns = [3, 1, 0, 2].iter().map(|i| columns[*i].clone()).collect();
    }
    Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels,
        columns,
        metadata: Default::default(),
    }
}
fn gated(s: &mut Session, d: Dataset) -> (String, String, String) {
    s.add_dataset(d).unwrap();
    let id = s.active_id.clone().unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    let x = s
        .active()
        .unwrap()
        .original
        .channels
        .iter()
        .position(|c| c.name == "FSC-A")
        .unwrap();
    s.dispatch("set_plot",json!({"plot_id":p,"kind":"histogram","settings":{"x":x,"y":x,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let mut ids = vec![];
    for (name, min, max) in [("Negative", 0., 1.), ("Positive", 1., 2.)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":p,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
        ids.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    (id, ids[0].clone(), ids[1].clone())
}
fn setup() -> (Session, Value) {
    let mut s = Session::default();
    let (a, an, ap) = gated(&mut s, data("A", false, false));
    let (b, bn, bp) = gated(&mut s, data("B", true, true));
    s.add_dataset(data("Target", false, false)).unwrap();
    let target = s.active_id.clone().unwrap();
    let request = json!({"target_sample_id":target,"controls":[{"parameter":"FL1-A","sample_id":a,"negative_gate_id":an,"positive_gate_id":ap,"statistic":"median"},{"parameter":"FL2-A","sample_id":b,"negative_gate_id":bn,"positive_gate_id":bp,"statistic":"median"}]});
    (s, request)
}
#[test]
fn raw_controls_name_mapping_preview_apply_and_project_roundtrip() {
    let (mut s, request) = setup();
    let before = s.export_project().unwrap();
    let report = s
        .dispatch("calculate_auto_compensation", request.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert!((report["matrix"][1][0].as_f64().unwrap() - 0.2).abs() < 1e-7);
    assert!((report["matrix"][0][1].as_f64().unwrap() - 0.1).abs() < 1e-7);
    assert_eq!(report["populations"][0]["positive_events"], 50);
    assert_eq!(report["populations"][1]["negative_events"], 50);
    let original = s.active().unwrap().original.columns.clone();
    s.dispatch("apply_auto_compensation", request).unwrap();
    let sample = s.active().unwrap();
    assert_eq!(sample.original.columns, original);
    assert!((sample.data().columns[2][99] - 1010.).abs() < 1e-4);
    assert!((sample.data().columns[3][99] - 20.).abs() < 1e-4);
    let mut restored = Session::default();
    restored
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        restored.active().unwrap().data().columns,
        s.active().unwrap().data().columns
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!((s.active().unwrap().data().columns[3][99] - 20.).abs() < 1e-4);
}
#[test]
fn universal_negative_overrides_local_selection_and_mean_is_supported() {
    let (mut s, mut request) = setup();
    request["universal_negative"] = json!({"sample_id":request["controls"][0]["sample_id"],"gate_id":request["controls"][0]["negative_gate_id"]});
    for control in request["controls"].as_array_mut().unwrap() {
        control["negative_gate_id"] = Value::Null;
        control["statistic"] = json!("mean");
    }
    let report = s.dispatch("calculate_auto_compensation", request).unwrap();
    assert_eq!(report["matrix"][1][0], 0.2);
    assert_eq!(report["matrix"][0][1], 0.1);
    assert_eq!(report["pairs"][0]["estimate"]["iterations"], 0);
    assert_eq!(
        report["populations"][0]["negative_sample_id"],
        report["populations"][1]["negative_sample_id"]
    );
}
#[test]
fn malformed_and_empty_controls_reject_without_mutating_any_session_state() {
    let (mut s, request) = setup();
    let before = s.export_project().unwrap();
    for variant in 0..6 {
        let mut bad = request.clone();
        match variant {
            0 => bad["controls"][1]["parameter"] = json!("FL1-A"),
            1 => {
                bad["controls"][0]["positive_gate_id"] =
                    bad["controls"][0]["negative_gate_id"].clone()
            }
            2 => bad["controls"][0]["sample_id"] = json!("missing"),
            3 => {
                bad["controls"][0]["positive_gate_id"] =
                    bad["controls"][1]["positive_gate_id"].clone()
            }
            4 => bad["controls"][1]["parameter"] = json!("missing"),
            _ => bad["controls"][0]["negative_gate_id"] = Value::Null,
        }
        assert!(s.dispatch("apply_auto_compensation", bad).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    let gate = request["controls"][0]["positive_gate_id"].clone();
    s.dispatch(
        "set_gate",
        json!({"id":gate,"shape":{"type":"range","min":100.,"max":200.}}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("apply_auto_compensation", request)
        .unwrap_err()
        .contains("contain events"));
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn compensated_scatter_gate_is_valid_but_compensated_axis_and_logical_dependency_are_rejected() {
    let (mut s, request) = setup();
    let control = request["controls"][0]["sample_id"]
        .as_str()
        .unwrap()
        .to_owned();
    s.dispatch("select_sample", json!({"id":control})).unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[2,3],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    )
    .unwrap();
    assert!(s
        .dispatch("calculate_auto_compensation", request.clone())
        .is_ok());
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":p,"settings":{"x":2,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("calculate_auto_compensation", request.clone())
        .unwrap_err()
        .contains("compensated parameters"));
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("create_logical_gate",json!({"name":"Not positive","logic":{"op":"not","left_id":null,"right_id":request["controls"][0]["positive_gate_id"]}})).unwrap();
    let mut bad = request;
    bad["controls"][0]["positive_gate_id"] = json!(s.active().unwrap().gates.last().unwrap().id);
    assert!(s
        .dispatch("calculate_auto_compensation", bad)
        .unwrap_err()
        .contains("compensated parameters"));
}
#[test]
fn fitted_model_updates_linked_reordered_recipient_in_one_transaction() {
    let (mut s, request) = setup();
    let target = s.active_id.clone().unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[2,3],"matrix":[[1.,0.],[0.,1.]],"method":"compensation"}),
    )
    .unwrap();
    s.dispatch("set_compensation_control", json!({"source_id":target}))
        .unwrap();
    s.add_dataset(data("Recipient", true, true)).unwrap();
    let recipient = s.active_id.clone().unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":target,"target_ids":[recipient],"mode":"link","scope":"all"}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    s.dispatch("calculate_auto_compensation", request.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("apply_auto_compensation", request).unwrap();
    let recipient = &s.samples[3];
    assert_eq!(
        recipient.compensation_source_id.as_deref(),
        Some(target.as_str())
    );
    assert!((recipient.data().columns[0][99] - 1020.).abs() < 1e-4);
    assert!((recipient.data().columns[3][99] - 10.).abs() < 1e-4);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        s.samples[3].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1., 0.], vec![0., 1.]]
    );
    assert_eq!(
        s.samples[2].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1., 0.], vec![0., 1.]]
    );
}

#[test]
fn source_contributions_are_independent_named_columns_and_preserve_donor_models() {
    let (mut s, request) = setup();
    let target = s.active_id.clone().unwrap();
    let donor = request["controls"][0]["sample_id"].clone();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[2,3],"matrix":[[1.,0.7],[0.4,1.]],"method":"compensation"}),
    )
    .unwrap();
    let donor_before = s.samples[0].compensation_state.clone();
    let original_bits: Vec<_> = s
        .samples
        .iter()
        .flat_map(|sample| {
            sample
                .original
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits())
        })
        .collect();
    s.dispatch("select_sample", json!({"id":target})).unwrap();
    let report = s
        .dispatch("calculate_auto_compensation", request.clone())
        .unwrap();
    let contributions = report["contributions"].as_array().unwrap();
    assert_eq!(contributions.len(), 2);
    for (index, expected) in [vec![1., 0.2], vec![0.1, 1.]].into_iter().enumerate() {
        let c = &contributions[index];
        let parameter = &request["controls"][index]["parameter"];
        assert_eq!(&c["parameter"], parameter);
        assert_eq!(c["sample_id"], request["controls"][index]["sample_id"]);
        assert_eq!(c["owned_parameters"], json!([parameter]));
        assert_eq!(&c["automatic_column"]["parameter"], parameter);
        assert_eq!(
            c["automatic_column"]["receivers"],
            json!(["FL1-A", "FL2-A"])
        );
        for (receiver, expected) in expected.into_iter().enumerate() {
            assert!(
                (c["automatic_column"]["values"][receiver].as_f64().unwrap() - expected).abs()
                    < 1e-7
            );
        }
        assert!(c.get("automatic_matrix").is_none());
        for receiver in 0..2 {
            assert_eq!(
                c["automatic_column"]["values"][receiver],
                report["matrix"][receiver][index]
            );
        }
    }
    s.dispatch("apply_auto_compensation", request).unwrap();
    assert_eq!(s.samples[0].compensation_state, donor_before);
    assert!(s.samples[1].compensation_state.is_none());
    assert_eq!(
        original_bits,
        s.samples
            .iter()
            .flat_map(|sample| sample
                .original
                .columns
                .iter()
                .flatten()
                .map(|v| v.to_bits()))
            .collect::<Vec<_>>()
    );
    assert_eq!(
        s.active()
            .unwrap()
            .auto_compensation
            .as_ref()
            .unwrap()
            .report,
        report
    );
    let saved = s.export_project().unwrap();
    let mut restored = Session::default();
    restored.import_project(&saved).unwrap();
    assert_eq!(
        restored
            .active()
            .unwrap()
            .auto_compensation
            .as_ref()
            .unwrap()
            .report,
        report
    );
    // Reports are recomputable evidence. Old projects lacking contributions and
    // untrusted cached coefficients both rebuild from the actual control recipe.
    for old in [true, false] {
        let mut project: Value = serde_json::from_str(&saved).unwrap();
        let cached = &mut project["session"]["samples"][2]["auto_compensation"]["report"];
        if old {
            cached.as_object_mut().unwrap().remove("contributions");
        } else {
            cached["contributions"][0]["automatic_column"]["values"][1] = json!(999.);
        }
        restored.import_project(&project.to_string()).unwrap();
        assert_eq!(
            restored
                .active()
                .unwrap()
                .auto_compensation
                .as_ref()
                .unwrap()
                .report,
            report
        );
    }
}

#[test]
fn reordered_selected_sources_keep_contribution_direction_and_target_coordinates() {
    let (mut s, mut request) = setup();
    request["controls"].as_array_mut().unwrap().reverse();
    let report = s
        .dispatch("calculate_auto_compensation", request.clone())
        .unwrap();
    assert_eq!(report["channels"], json!(["FL2-A", "FL1-A"]));
    assert_eq!(report["model"]["channels"], json!([3, 2]));
    for (source, expected) in [vec![1., 0.1], vec![0.2, 1.]].into_iter().enumerate() {
        for (receiver, expected) in expected.into_iter().enumerate() {
            assert!((report["matrix"][receiver][source].as_f64().unwrap() - expected).abs() < 1e-7);
            assert_eq!(
                report["contributions"][source]["automatic_column"]["values"][receiver],
                report["matrix"][receiver][source]
            );
        }
    }
    s.dispatch("apply_auto_compensation", request).unwrap();
    let sample = s.active().unwrap();
    for event in 0..100 {
        let x = f64::from(sample.original.columns[2][event]);
        let y = f64::from(sample.original.columns[3][event]);
        for (index, expected) in [(2, (x - 0.1 * y) / 0.98), (3, (y - 0.2 * x) / 0.98)] {
            assert!((f64::from(sample.data().columns[index][event]) - expected).abs() < 1e-4);
        }
    }
}
