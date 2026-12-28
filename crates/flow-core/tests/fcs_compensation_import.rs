//! Independent FCS wire fixtures and analytic inverse, not a writer/reader self-test.
use flow_core::{fcs, session::Session};
use serde_json::{json, Value};

fn wire(extra: &[(&str, &str)]) -> Vec<u8> {
    let mut fields = vec![
        ("$PAR", "3"),
        ("$TOT", "4"),
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$NEXTDATA", "0"),
        ("$P1N", "B"),
        ("$P1B", "32"),
        ("$P1R", "262144"),
        ("$P2N", "Time"),
        ("$P2B", "32"),
        ("$P2R", "262144"),
        ("$P3N", "A"),
        ("$P3B", "32"),
        ("$P3R", "262144"),
    ];
    fields.extend_from_slice(extra);
    let mut text = "|".to_owned();
    for (k, v) in fields {
        text.push_str(&format!("{k}|{v}|"));
    }
    let values: [f32; 12] = [40., 0., 106., 204., 1., 50., -7., 2., -14.5, 0., 3., 0.];
    let start = 58 + text.len();
    let mut bytes = vec![b' '; 58];
    bytes[..6].copy_from_slice(b"FCS3.1");
    for (offset, value) in [
        (10, 58),
        (18, start - 1),
        (26, start),
        (34, start + values.len() * 4 - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend_from_slice(text.as_bytes());
    bytes.extend(values.into_iter().flat_map(f32::to_le_bytes));
    bytes
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}
fn assert_inverse(s: &Session) {
    let sample = s.active().unwrap();
    for i in 0..4 {
        let a = sample.original.columns[2][i] as f64;
        let b = sample.original.columns[0][i] as f64;
        for (column, expected) in [(2, (a - 0.3 * b) / 0.94), (0, (b - 0.2 * a) / 0.94)] {
            let actual = sample.data().columns[column][i] as f64;
            assert!(
                (actual - expected).abs() < 2e-6 * expected.abs().max(1.),
                "{actual} != {expected}"
            );
        }
    }
    assert_eq!(sample.data().columns[1], sample.original.columns[1]);
}
#[test]
fn source_major_matrix_maps_reordered_channels_and_retains_original_bits() {
    for (key, matrix) in [
        ("$SPILLOVER", "2,A,B,1,0.2,0.3,1"),
        ("#SPILL", "2,3,1,1,0.2,0.3,1"),
    ] {
        let bytes = wire(&[(key, matrix)]);
        let parsed = fcs::parse_fcs(&bytes, "wire.fcs").unwrap();
        let mut s = Session::default();
        let view = s.import_fcs("wire.fcs", &bytes).unwrap();
        let sample = s.active().unwrap();
        assert_eq!(json!(sample.original), json!(parsed));
        let state = sample.compensation_state.as_ref().unwrap();
        assert_eq!(state.channels, vec![0, 2]);
        assert_eq!(state.matrix, vec![vec![1., 0.2], vec![0.3, 1.]]);
        assert_eq!(view["fcs_compensation_import"]["status"], "applied");
        assert_eq!(
            view["samples"][0]["fcs_compensation_import"],
            view["fcs_compensation_import"]
        );
        assert!(sample.compensation_source_id.is_none() && sample.ordinary_source.is_none());
        assert_inverse(&s);
    }
}
#[test]
fn invalid_or_unsupported_metadata_imports_raw_with_persistent_outcome() {
    for (extra, status) in [
        (vec![("$SPILLOVER", "2,A,B,1,1,1,1")], "invalid"),
        (
            vec![("$SPILLOVER", "broken"), ("$SPILL", "2,A,B,1,0.2,0.3,1")],
            "invalid",
        ),
        (
            vec![("$SPILLOVER", "2,A,B,1,0.2,0.3,1"), ("#NCUnmixed", "true")],
            "unsupported",
        ),
        (
            vec![("$SPILLOVER", "2,A,B,1,0.2,0.3,1"), ("$NCPostGainP1G", "2")],
            "invalid",
        ),
        (
            vec![("$SPILLOVER", "2,A,B,1,0.2,0.3,1"), ("$P1E", "4,1")],
            "unsupported",
        ),
    ] {
        let bytes = wire(&extra);
        let mut s = Session::default();
        let view = s.import_fcs("raw.fcs", &bytes).unwrap();
        assert_eq!(view["fcs_compensation_import"]["status"], status);
        assert!(s.active().unwrap().working.is_none());
        assert!(s.active().unwrap().compensation_state.is_none());
        assert_eq!(
            json!(s.active().unwrap().original),
            json!(fcs::parse_fcs(&bytes, "raw.fcs").unwrap())
        );
        let saved = s.export_project().unwrap();
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
    }
}
#[test]
fn reset_undo_redo_and_reopen_preserve_import_history_without_reapplying() {
    let mut s = Session::default();
    s.import_fcs("wire.fcs", &wire(&[("$SPILLOVER", "2,A,B,1,0.2,0.3,1")]))
        .unwrap();
    let before = s.export_project().unwrap();
    assert_eq!(project(&s)["version"], 44);
    s.dispatch("reset_compensation", json!({})).unwrap();
    let reset = s.export_project().unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    assert_eq!(
        project(&s)["session"]["samples"][0]["fcs_compensation_import"]["status"],
        "applied"
    );
    let mut reopened = Session::default();
    reopened.import_project(&reset).unwrap();
    assert_eq!(reopened.export_project().unwrap(), reset);
    assert!(reopened.active().unwrap().working.is_none());
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_inverse(&s);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), reset);
}
#[test]
fn schema_guards_reject_downgraded_or_invalid_reports_atomically() {
    let mut s = Session::default();
    s.import_fcs("wire.fcs", &wire(&[("$SPILLOVER", "2,A,B,1,0.2,0.3,1")]))
        .unwrap();
    let original = project(&s);
    let before = format!("{s:?}");
    for version in [1, 19, 41, 43] {
        let mut invalid = original.clone();
        invalid["version"] = json!(version);
        assert!(s
            .import_project(&invalid.to_string())
            .unwrap_err()
            .contains("version 44"));
        assert_eq!(format!("{s:?}"), before);
    }
    for value in [json!(""), json!("made_up")] {
        let mut invalid = original.clone();
        invalid["session"]["samples"][0]["fcs_compensation_import"]["status"] = value;
        assert!(s.import_project(&invalid.to_string()).is_err());
        assert_eq!(format!("{s:?}"), before);
    }
    let mut invalid = original.clone();
    invalid["session"]["samples"][0]["fcs_compensation_import"]["keyword"] = json!("");
    assert!(s.import_project(&invalid.to_string()).is_err());
    assert_eq!(format!("{s:?}"), before);
}
#[test]
fn project_and_dataset_loading_do_not_reinterpret_legacy_metadata() {
    let mut s = Session::default();
    s.add_dataset(fcs::parse_fcs(&wire(&[("$SPILLOVER", "2,A,B,1,0.2,0.3,1")]), "old").unwrap())
        .unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    let before = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&before).unwrap();
    assert_eq!(reopened.export_project().unwrap(), before);
    assert!(reopened.active().unwrap().fcs_compensation_import.is_none());
}
#[test]
fn export_processed_does_not_reapply_and_export_raw_restores_incoming_matrix() {
    let mut s = Session::default();
    s.import_fcs("source", &wire(&[("#SPILLOVER", "2,A,B,1,0.2,0.3,1")]))
        .unwrap();
    let raw = s.export_raw_events("fcs", false).unwrap();
    let processed = s.export_events("fcs", false).unwrap();
    let parsed = fcs::parse_fcs(&processed, "processed").unwrap();
    assert!(!parsed.metadata.contains_key("#SPILLOVER"));
    assert!(parsed.metadata.contains_key("FLOWFORGE_PROCESSING"));
    let mut reopened = Session::default();
    reopened.import_fcs("raw", &raw).unwrap();
    assert_inverse(&reopened);
    reopened.import_fcs("processed", &processed).unwrap();
    assert!(reopened.active().unwrap().working.is_none());
    assert_eq!(
        reopened.active().unwrap().original.columns,
        s.active().unwrap().data().columns
    );
    assert_eq!(
        reopened.view().unwrap()["fcs_compensation_import"]["status"],
        "unsupported"
    );
}
#[test]
fn imported_model_stays_independent_of_existing_shared_source_and_history() {
    let mut s = Session::default();
    for name in ["source", "linked", "detached"] {
        s.add_dataset(fcs::parse_fcs(&wire(&[]), name).unwrap())
            .unwrap();
    }
    let ids: Vec<_> = s.samples.iter().map(|s| s.id.clone()).collect();
    s.dispatch("select_sample", json!({"id":ids[0]})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":0,"percent":40}),
    )
    .unwrap();
    s.dispatch("set_compensation_control", json!({"source_id":ids[0]}))
        .unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":ids[0],"target_ids":[ids[1]],"mode":"link"}),
    )
    .unwrap();
    let existing = json!(s.samples);
    s.import_fcs("incoming", &wire(&[("$SPILLOVER", "2,A,B,1,0.2,0.3,1")]))
        .unwrap();
    let incoming = s.active_id.clone().unwrap();
    let imported = json!(s.active().unwrap());
    assert_eq!(json!(s.samples[..3]), existing);
    assert_inverse(&s);
    s.dispatch("select_sample", json!({"id":ids[0]})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":0,"percent":50}),
    )
    .unwrap();
    assert_eq!(json!(s.samples[3]), imported);
    assert!(s.samples[1].compensation_source_id.is_some());
    assert!(s.samples[2].compensation_state.is_none());
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(json!(s.samples[3]), imported);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(json!(s.samples[3]), imported);
    s.dispatch("select_sample", json!({"id":incoming})).unwrap();
    assert_inverse(&s);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(json!(reopened.samples[3]), imported);
}
#[test]
fn malformed_wire_leaves_entire_session_unchanged() {
    let mut s = Session::default();
    s.import_fcs("plain", &wire(&[])).unwrap();
    let before = format!("{s:?}");
    let mut bytes = wire(&[("$SPILLOVER", "2,A,B,1,0.2,0.3,1")]);
    bytes.pop();
    assert!(s.import_fcs("bad", &bytes).is_err());
    assert_eq!(format!("{s:?}"), before);
}

#[test]
fn oversized_import_report_is_rejected_before_changing_the_session() {
    let mut s = Session::default();
    s.import_fcs("plain", &wire(&[])).unwrap();
    let before = format!("{s:?}");
    let keyword = format!("$NCPostGainP{}G", "1".repeat(4096));
    let bytes = wire(&[(&keyword, "2")]);
    assert!(s
        .import_fcs("oversized", &bytes)
        .unwrap_err()
        .contains("import report"));
    assert_eq!(format!("{s:?}"), before);
}

#[test]
fn processed_export_removes_displaced_matrix_carriers_for_other_readers() {
    let mut extra = vec![("$SPILLOVER", "2,A,B,1,0.2,0.3,1")];
    let aliases = [
        "#SPILLOVER",
        "SPILLOVER",
        "$SPILL",
        "#SPILL",
        "SPILL",
        "$NCPostGainSPILLOVER",
        "#NCPostGainSPILLOVER",
        "NCPostGainSPILLOVER",
        "$COMP",
        "#COMP",
        "COMP",
        "$DFC",
        "#DFC",
        "DFC",
        "$DFC1TO2",
        "#DFC2TO1",
        "DFC1TO3",
    ];
    for key in aliases {
        extra.push((key, "lower-priority source metadata"));
    }
    extra.push(("COMMENT", "retain descriptive metadata"));
    let mut s = Session::default();
    s.import_fcs("source", &wire(&extra)).unwrap();
    assert_inverse(&s);
    let processed = fcs::parse_fcs(&s.export_events("fcs", false).unwrap(), "processed").unwrap();
    let raw = fcs::parse_fcs(&s.export_raw_events("fcs", false).unwrap(), "raw").unwrap();
    for (key, value) in extra {
        assert_eq!(raw.metadata[key], value);
        if key == "COMMENT" {
            assert_eq!(processed.metadata[key], value);
        } else {
            assert!(
                !processed.metadata.contains_key(key),
                "retained stale {key}"
            );
        }
    }
}
