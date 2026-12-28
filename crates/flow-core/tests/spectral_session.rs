use flow_core::{fcs, session::Session};
use serde_json::{json, Value};

fn truth() -> Value {
    serde_json::from_str(include_str!("../../../fixtures/spectral-truth.json")).unwrap()
}
fn mean_sd(values: &[f32]) -> (f64, f64) {
    let mean = values.iter().map(|x| *x as f64).sum::<f64>() / values.len() as f64;
    (
        mean,
        (values
            .iter()
            .map(|x| (*x as f64 - mean).powi(2))
            .sum::<f64>()
            / (values.len() - 1) as f64)
            .sqrt(),
    )
}
fn import(s: &mut Session) {
    s.import_fcs(
        "spectral fixture",
        include_bytes!("../../../fixtures/mock-spectral.fcs"),
    )
    .unwrap();
    s.dispatch("compensate", truth()["reference_model"].clone())
        .unwrap();
    s.dispatch("plot",json!({"x":3,"y":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":20000})).unwrap();
}

#[test]
fn spectral_session_preview_commit_cache_reset_project_and_fcs_export() {
    let spec = truth();
    let mut s = Session::default();
    import(&mut s);
    let original = s.active().unwrap().original.columns.clone();
    let reference = s.active().unwrap().compensation_state.clone().unwrap();
    let cache = s
        .active()
        .unwrap()
        .unmixed_cache
        .as_ref()
        .unwrap()
        .columns
        .clone();
    let cache_address = s.active().unwrap().unmixed_cache.as_ref().unwrap().columns[3].as_ptr();
    assert_eq!(s.active().unwrap().data().channels.len(), 5);
    assert!(s.active().unwrap().data().columns[3][20000..30000]
        .iter()
        .any(|x| *x < 0.0));

    for request in spec["quick_requests"].as_array().unwrap() {
        let before = s.export_project().unwrap();
        let preview = s.dispatch("preview_compensation", request.clone()).unwrap();
        assert_eq!(preview["shown"], 20000);
        assert_eq!(preview["total"], 40000);
        assert_eq!(s.export_project().unwrap(), before);
        let view = s.dispatch("quick_compensate", request.clone()).unwrap();
        for key in ["points", "indices", "shown"] {
            assert!(view["plot"][key] == preview[key], "preview field {key}");
        }
        assert_eq!(preview["bounds_is_preview"], true);
        for axis in [0, 2] {
            assert!(
                view["plot"]["bounds"][axis].as_f64().unwrap()
                    <= preview["bounds"][axis].as_f64().unwrap()
            );
            assert!(
                view["plot"]["bounds"][axis + 1].as_f64().unwrap()
                    >= preview["bounds"][axis + 1].as_f64().unwrap()
            );
        }
        assert_eq!(preview["preview"], true);
        assert!(s
            .active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .reference_matches(&reference));
        assert_eq!(
            s.active().unwrap().unmixed_cache.as_ref().unwrap().columns,
            cache
        );
        assert_eq!(
            s.active().unwrap().unmixed_cache.as_ref().unwrap().columns[3].as_ptr(),
            cache_address
        );
    }
    let adjusted = s.active().unwrap().data().columns.clone();
    assert_eq!(&adjusted[..3], &original);
    let known_truth = fcs::parse_fcs(
        include_bytes!("../../../fixtures/mock-spectral-truth.fcs"),
        "truth",
    )
    .unwrap();
    for group in spec["groups"].as_array().unwrap() {
        let start = group["start_event"].as_u64().unwrap() as usize;
        let end = group["end_event_exclusive"].as_u64().unwrap() as usize;
        for source in 0..2 {
            let (mean, sd) = mean_sd(&adjusted[3 + source][start..end]);
            let target = &group["truth"][source];
            assert!((mean - target["mean"].as_f64().unwrap()).abs() < 0.4);
            assert!((sd - target["sample_sd"].as_f64().unwrap()).abs() < 2.0);
        }
    }
    for source in 0..2 {
        let rms = (adjusted[3 + source]
            .iter()
            .zip(&known_truth.columns[source])
            .map(|(a, b)| (*a as f64 - *b as f64).powi(2))
            .sum::<f64>()
            / 40000.0)
            .sqrt();
        assert!(rms < 12.0, "detector noise amplified unexpectedly: {rms}");
    }

    let project = s.export_project().unwrap();
    let mut json_project: Value = serde_json::from_str(&project).unwrap();
    assert_eq!(json_project["version"], 14);
    assert!(!project.contains("unmixed_cache"));
    // A modified derived cache on disk cannot silently override the persisted reference/residual model.
    json_project["session"]["samples"][0]["working"]["column_bits"][3][0] =
        json!(999999.0_f32.to_bits());
    let mut restored = Session::default();
    restored.import_project(&json_project.to_string()).unwrap();
    assert_eq!(restored.active().unwrap().data().columns, adjusted);
    assert_eq!(
        restored
            .active()
            .unwrap()
            .unmixed_cache
            .as_ref()
            .unwrap()
            .columns,
        cache
    );
    let exported = restored.export_events("fcs", false).unwrap();
    let readback = fcs::parse_fcs(&exported, "exported spectral").unwrap();
    assert_eq!(readback.columns, adjusted);
    assert_eq!(readback.channels[3].name, "Dye-A");
    assert_eq!(readback.channels[4].name, "Dye-B");
    restored.dispatch("reset_residual", json!({})).unwrap();
    assert_eq!(restored.active().unwrap().data().columns, cache);
    assert!(restored
        .active()
        .unwrap()
        .compensation_state
        .as_ref()
        .unwrap()
        .reference_matches(&reference));
    assert_eq!(restored.active().unwrap().original.columns, original);
}

#[test]
fn copied_spectral_model_maps_reordered_detectors_by_name() {
    let mut s = Session::default();
    import(&mut s);
    for request in truth()["quick_requests"].as_array().unwrap() {
        s.dispatch("quick_compensate", request.clone()).unwrap();
    }
    let source = s.active().unwrap().id.clone();
    let expected = s.active().unwrap().data().columns[3..].to_vec();
    s.import_fcs(
        "reordered",
        include_bytes!("../../../fixtures/mock-spectral-reordered.fcs"),
    )
    .unwrap();
    let target = s.active().unwrap().id.clone();
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    )
    .unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![1, 2, 0]
    );
    assert_eq!(&s.active().unwrap().data().columns[3..], &expected);
    assert_eq!(s.active().unwrap().original.channels[0].name, "V3-A");
}
