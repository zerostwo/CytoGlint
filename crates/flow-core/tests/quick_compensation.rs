use flow_core::{
    model::{Channel, Dataset},
    numerics::Transform,
    session::{preview_indices, PlotSettings, Session},
};
use serde_json::{json, Value};

fn session(events: usize) -> Session {
    let d = Dataset {
        unavailable_channels: Default::default(),
        name: "independent mixing fixture".into(),
        channels: ["FL1-A", "FL2-A", "CD3-A"]
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: String::new(),
                range: 10000.0,
            })
            .collect(),
        columns: vec![
            (0..events).map(|i| (10 + i % 7) as f32).collect(),
            (0..events).map(|i| (30 + i % 5) as f32).collect(),
            vec![9.0; events],
        ],
        metadata: Default::default(),
    };
    let mut s = Session::default();
    s.add_dataset(d).unwrap();
    s.samples[0].plots[0].settings = PlotSettings {
        x: 0,
        y: 1,
        x_transform: Transform::Linear,
        y_transform: Transform::Linear,
        max_points: 20000,
    };
    s.samples[0].sync_active_plot_aliases();
    s
}
fn quick(source: usize, target: usize, percent: f64) -> Value {
    json!({"source":source,"target":target,"percent":percent})
}
fn close(a: f32, b: f64) {
    assert!((a as f64 - b).abs() < 2e-5, "{a} != {b}");
}

#[test]
fn direction_asymmetric_matrix_and_nonaccumulating_updates() {
    let mut s = session(200);
    let original = s.samples[0].original.columns.clone();
    // Independent inverse of [[1,.1],[.2,1]]: x0=(y0-.1*y1)/.98.
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.0,0.1],[0.2,1.0]],"method":"compensation"}),
    )
    .unwrap();
    close(s.samples[0].data().columns[0][0], (10.0 - 3.0) / 0.98);
    close(s.samples[0].data().columns[1][0], (30.0 - 2.0) / 0.98);
    let v = s.dispatch("quick_compensate", quick(0, 1, 40.0)).unwrap();
    close(s.samples[0].data().columns[0][0], 7.0 / 0.96);
    close(s.samples[0].data().columns[1][0], 26.0 / 0.96);
    assert_eq!(
        v["samples"][0]["compensation_state"]["matrix"],
        json!([[1.0, 0.1], [0.4, 1.0]])
    );
    let once = s.samples[0].data().columns.clone();
    s.dispatch("quick_compensate", quick(0, 1, 40.0)).unwrap();
    assert_eq!(s.samples[0].data().columns, once);
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    close(s.samples[0].data().columns[0][0], 7.0 / 0.98);
    assert_eq!(s.samples[0].original.columns, original);
}

#[test]
fn new_axis_extends_identity_without_losing_existing_coefficients() {
    let mut s = session(100);
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    s.dispatch("quick_compensate", quick(1, 2, 10.0)).unwrap();
    let state = s.samples[0].compensation_state.as_ref().unwrap();
    assert_eq!(state.channels, vec![0, 1, 2]);
    assert_eq!(
        state.matrix,
        vec![
            vec![1.0, 0.0, 0.0],
            vec![0.2, 1.0, 0.0],
            vec![0.0, 0.1, 1.0]
        ]
    );
    close(s.samples[0].data().columns[1][0], 28.0);
    close(s.samples[0].data().columns[2][0], 6.2);
}

#[test]
fn undo_redo_reset_and_new_commit_clear_redo() {
    let mut s = session(100);
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    s.dispatch("quick_compensate", quick(0, 1, 40.0)).unwrap();
    s.dispatch("undo_compensation", json!({})).unwrap();
    close(s.samples[0].data().columns[1][0], 28.0);
    s.dispatch("redo_compensation", json!({})).unwrap();
    close(s.samples[0].data().columns[1][0], 26.0);
    s.dispatch("reset_compensation", json!({})).unwrap();
    assert!(s.samples[0].working.is_none());
    assert!(s.samples[0].compensation_state.is_none());
    s.dispatch("undo_compensation", json!({})).unwrap();
    close(s.samples[0].data().columns[1][0], 26.0);
    s.dispatch("quick_compensate", quick(0, 1, 10.0)).unwrap();
    assert!(s.dispatch("redo_compensation", json!({})).is_err());
    for i in 0..60 {
        s.dispatch("quick_compensate", quick(0, 1, i as f64))
            .unwrap();
    }
    assert_eq!(s.samples[0].compensation_undo.len(), 50);
}

#[test]
fn project_roundtrip_validates_state_but_drops_history() {
    let mut s = session(100);
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    let text = s.export_project().unwrap();
    assert!(!text.contains("compensation_undo"));
    let mut restored = Session::default();
    restored.import_project(&text).unwrap();
    assert_eq!(
        restored.samples[0].compensation_state,
        s.samples[0].compensation_state
    );
    assert!(restored.samples[0].compensation_undo.is_empty());
    restored
        .dispatch("quick_compensate", quick(0, 1, 40.0))
        .unwrap();
    close(restored.samples[0].data().columns[1][0], 26.0);
    for bad in [
        json!({"channels":[0,0],"matrix":[[1,0],[0,1]],"method":"compensation"}),
        json!({"channels":[0,1],"matrix":[[1,1],[1,1]],"method":"compensation"}),
        json!({"channels":[0,1],"matrix":[[1,0],[0,1]],"method":"other"}),
    ] {
        let mut project: Value = serde_json::from_str(&text).unwrap();
        project["session"]["samples"][0]["compensation_state"] = bad;
        let before = restored.export_project().unwrap();
        assert!(restored.import_project(&project.to_string()).is_err());
        assert_eq!(restored.export_project().unwrap(), before);
    }
}

#[test]
fn legacy_quick_rejected_until_model_is_applied_and_spectral_uses_residual() {
    let mut s = session(100);
    s.samples[0].working = Some(s.samples[0].original.clone());
    let before = s.export_project().unwrap();
    assert!(s.dispatch("quick_compensate", quick(0, 1, 20.0)).is_err());
    assert!(s.dispatch("undo_compensation", json!({})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1,0],[0,1]],"method":"ls"}),
    )
    .unwrap();
    s.dispatch("quick_compensate", quick(0, 1, -20.0)).unwrap();
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().method,
        "ls"
    );
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().matrix,
        vec![vec![1.0, 0.0], vec![0.0, 1.0]]
    );
    close(s.samples[0].data().columns[1][0], 32.0);
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1,0],[0,1]],"method":"compensation"}),
    )
    .unwrap();
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
}

#[test]
fn preview_is_bounded_pure_and_uses_compensated_child_gate_membership() {
    let mut s = session(50000);
    let gate = s.dispatch("add_gate", json!({"name":"parent","parent_id":null,"shape":{"type":"rectangle","x_min":9.0,"x_max":14.0,"y_min":20.0,"y_max":40.0}})).unwrap();
    let parent = gate["gates"][0]["id"].clone();
    s.dispatch("add_gate",json!({"name":"child","parent_id":parent,"shape":{"type":"rectangle","x_min":10.0,"x_max":12.0,"y_min":27.0,"y_max":29.0}})).unwrap();
    let before = s.export_project().unwrap();
    let preview = s
        .dispatch("preview_compensation", quick(0, 1, 20.0))
        .unwrap();
    assert_eq!(preview["total"], 50000);
    assert_eq!(preview["shown"], 20000);
    assert_eq!(s.export_project().unwrap(), before);
    assert!(s.samples[0].compensation_undo.is_empty());
    for p in preview["points"].as_array().unwrap() {
        let x = p[0].as_f64().unwrap();
        let y = p[1].as_f64().unwrap();
        assert_eq!(
            p[2].as_bool().unwrap(),
            (10.0..=12.0).contains(&x) && (27.0..=29.0).contains(&y)
        );
    }
    let committed = s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    for key in ["points", "indices", "shown"] {
        assert_eq!(committed["plot"][key], preview[key], "{key}");
    }
    assert_eq!(preview["bounds_is_preview"], true);
    for axis in [0, 2] {
        assert!(
            committed["plot"]["bounds"][axis].as_f64().unwrap()
                <= preview["bounds"][axis].as_f64().unwrap()
        );
        assert!(
            committed["plot"]["bounds"][axis + 1].as_f64().unwrap()
                >= preview["bounds"][axis + 1].as_f64().unwrap()
        );
    }
    assert_eq!(preview["preview"], true);
    assert_eq!(preview["population_total_is_preview"], true);
    assert!(preview.get("scale_counts").is_none());
    assert_eq!(committed["plot"]["scale_counts"]["total"], 50_000);
    let count = s.samples[0].masks().unwrap()[1]
        .as_slice()
        .unwrap()
        .iter()
        .filter(|v| **v)
        .count();
    assert_eq!(committed["gates"][1]["count"], count);
}

#[test]
fn explicit_limits_match_bounded_preview_and_full_committed_compensation() {
    let mut s = session(50000);
    let p = s.active().unwrap().active_plot().unwrap().clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":p.id,"settings":p.settings,"axis_ranges":{"x":[0.,50.],"y":[0.,100.]}}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let preview = s
        .dispatch("preview_compensation", quick(0, 1, 20.))
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(preview["bounds_is_preview"], false);
    assert_eq!(preview["bounds"], json!([0., 50., 0., 100.]));
    let committed = s.dispatch("quick_compensate", quick(0, 1, 20.)).unwrap();
    assert_eq!(committed["plot"]["bounds"], preview["bounds"]);
    assert_eq!(preview["shown"], 20000);
}

#[test]
fn invalid_updates_are_atomic_and_zero_percent_is_valid() {
    let mut s = session(100);
    for request in [
        quick(0, 0, 20.0),
        quick(0, 1, -1.0),
        quick(0, 1, 801.0),
        quick(0, 7, 20.0),
    ] {
        let before = s.export_project().unwrap();
        assert!(s.dispatch("quick_compensate", request).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    s.dispatch("quick_compensate", quick(0, 1, 0.0)).unwrap();
    assert_eq!(s.samples[0].data().columns, s.samples[0].original.columns);
    s.dispatch("quick_compensate", quick(0, 1, 800.0)).unwrap();
    close(s.samples[0].data().columns[1][0], -50.0);
}

#[test]
fn stratified_preview_is_stable_ordered_and_covers_periodic_populations() {
    let indices = preview_indices(10_000_000, 20_000);
    assert_eq!(indices, preview_indices(10_000_000, 20_000));
    assert_eq!(indices.len(), 20_000);
    assert!(indices.windows(2).all(|p| p[0] < p[1]));
    assert!(indices.iter().all(|i| *i < 10_000_000));
    let mut populations = [0usize; 4];
    for i in indices {
        populations[i % 4] += 1;
    }
    assert!(
        populations.iter().all(|n| (4000..6000).contains(n)),
        "{populations:?}"
    );
    assert_eq!(preview_indices(5, 20), vec![0, 1, 2, 3, 4]);
    assert!(preview_indices(0, 20).is_empty());
    assert!(preview_indices(100, 0).is_empty());
}

#[test]
fn project_rebuilds_tampered_cached_working_from_model_and_original() {
    let mut s = session(100);
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["samples"][0]["working"]["column_bits"][1][0] = json!(9999.0_f32.to_bits());
    project["session"]["samples"][0]["warnings"] = json!(["untrusted cached warning"]);
    let mut restored = Session::default();
    restored.import_project(&project.to_string()).unwrap();
    close(restored.samples[0].data().columns[1][0], 28.0);
    assert!(restored.samples[0].warnings.is_empty());
    project["session"]["samples"][0]["compensation_state"]["matrix"][1][0] = json!(0.4);
    restored.import_project(&project.to_string()).unwrap();
    close(restored.samples[0].data().columns[1][0], 26.0);
    let before = restored.export_project().unwrap();
    project["session"]["samples"][0]["original"]["column_bits"][0][0] =
        json!(f32::INFINITY.to_bits());
    assert!(restored.import_project(&project.to_string()).is_err());
    assert_eq!(restored.export_project().unwrap(), before);
}

#[test]
fn public_apply_rejects_ragged_original_without_panicking() {
    let mut s = session(100);
    s.dispatch("quick_compensate", quick(0, 1, 20.0)).unwrap();
    let state = s.samples[0].compensation_state.as_ref().unwrap();
    let mut invalid = s.samples[0].original.clone();
    invalid.columns[0].pop();
    assert!(state.apply(&invalid).is_err());
}
