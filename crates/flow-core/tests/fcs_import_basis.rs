//! Independent wire fixtures: no production FCS writer or matrix routine builds the oracle.
use flow_core::{fcs, session::Session, smart::QcInput};
use serde_json::{json, Value};

const NAMED: &str = "2,A,B,1,0.2,0.3,1";
const INDEXED: &str = "2,3,1,1,0.2,0.3,1";
const ROWS: [[f32; 3]; 4] = [
    [40., 0., 200.],
    [80., 1., -40.],
    [-12., 2., 16.],
    [0., 3., 0.],
];

fn wire(extra: &[(&str, &str)], rows: &[[f32; 3]]) -> Vec<u8> {
    let count = rows.len().to_string();
    let mut fields = vec![
        ("$PAR", "3"),
        ("$TOT", count.as_str()),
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
        ("$TIMESTEP", "0.01"),
    ];
    fields.extend_from_slice(extra);
    let mut text = "|".to_owned();
    for (key, value) in fields {
        text.push_str(&format!("{key}|{value}|"));
    }
    let start = 58 + text.len();
    let mut bytes = vec![b' '; 58];
    bytes[..6].copy_from_slice(b"FCS3.1");
    for (offset, value) in [
        (10, 58),
        (18, start - 1),
        (26, start),
        (34, start + rows.len() * 12 - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend_from_slice(text.as_bytes());
    bytes.extend(rows.iter().flatten().flat_map(|v| v.to_le_bytes()));
    bytes
}
fn gained(matrix: Option<&str>) -> Vec<u8> {
    let mut extra = vec![
        ("$NCPostGainP1G", "4"),
        ("$NCPostGainP2G", "2"),
        ("$NCPostGainP3G", "2"),
    ];
    if let Some(matrix) = matrix {
        extra.push(("$NCPostGainSPILLOVER", matrix));
    }
    wire(&extra, &ROWS)
}
fn bits(columns: &[Vec<f32>]) -> Vec<Vec<u32>> {
    columns
        .iter()
        .map(|c| c.iter().map(|x| x.to_bits()).collect())
        .collect()
}
fn close(actual: impl Into<f64>, expected: f64) {
    let actual = actual.into();
    assert!(
        (actual - expected).abs() <= 3e-6 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn check_base(s: &Session, divisors: [f64; 3], remix: bool) {
    let sample = s.active().unwrap();
    for (i, row) in ROWS.iter().enumerate() {
        let b = (f64::from(row[0]) / divisors[0]) as f32;
        let a = (f64::from(row[2]) / divisors[2]) as f32;
        let rb = if remix {
            (0.2 * f64::from(a) + f64::from(b)) as f32
        } else {
            b
        };
        let ra = if remix {
            (f64::from(a) + 0.3 * f64::from(b)) as f32
        } else {
            a
        };
        close(sample.base_data().columns[0][i], f64::from(rb));
        close(sample.base_data().columns[2][i], f64::from(ra));
        close(
            sample.base_data().columns[1][i],
            f64::from((f64::from(row[1]) * 10.) as f32) / divisors[1],
        );
        if sample.compensation_state.is_some() {
            close(
                sample.data().columns[2][i],
                (f64::from(ra) - 0.3 * f64::from(rb)) / 0.94,
            );
            close(
                sample.data().columns[0][i],
                (f64::from(rb) - 0.2 * f64::from(ra)) / 0.94,
            );
        }
    }
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}

#[test]
fn named_postgain_reconstructs_basis_without_double_compensating_or_mutating_source() {
    let bytes = gained(Some(NAMED));
    let original = fcs::parse_fcs(&bytes, "postgain.fcs").unwrap();
    let mut s = Session::default();
    let view = s.import_fcs("postgain.fcs", &bytes).unwrap();
    assert_eq!(view["fcs_compensation_import"]["status"], "applied");
    assert!(s.active().unwrap().fcs_import_basis.is_some());
    assert!(!view["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|warning| warning.as_str().unwrap().contains("TIMESTEP")));
    assert_eq!(
        bits(&s.active().unwrap().original.columns),
        bits(&original.columns)
    );
    assert_eq!(json!(s.active().unwrap().original), json!(original));
    check_base(&s, [4., 2., 2.], true);
    close(s.active().unwrap().data().columns[2][0], 100.);
    close(s.active().unwrap().data().columns[0][0], 10.);
    close(s.active().unwrap().base_data().channels[2].range, 262144.);
}

#[test]
fn scale_and_combined_vectors_use_product_and_scale_ranges() {
    for combined in [false, true] {
        let mut extra = vec![
            ("$SPILLOVER", NAMED),
            ("NCP1Scale", "4"),
            ("#NCP2Scale", "2"),
            ("$NCP3Scale", "2"),
        ];
        if combined {
            extra.extend([
                ("$NCPostGainP1G", "2"),
                ("$NCPostGainP2G", "4"),
                ("$NCPostGainP3G", "8"),
            ]);
        }
        let mut s = Session::default();
        s.import_fcs("scaled", &wire(&extra, &ROWS)).unwrap();
        check_base(
            &s,
            if combined {
                [8., 8., 16.]
            } else {
                [4., 2., 2.]
            },
            true,
        );
        let channels = &s.active().unwrap().base_data().channels;
        close(channels[0].range, 65536.);
        close(channels[1].range, 1310720.);
        close(channels[2].range, 131072.);
    }
}

#[test]
fn indexed_matrix_divides_without_named_remixture_and_absent_matrix_retains_adjusted_values() {
    for matrix in [Some(INDEXED), None] {
        let mut s = Session::default();
        s.import_fcs("indexed", &gained(matrix)).unwrap();
        assert!(s.active().unwrap().fcs_import_basis.is_some());
        assert_eq!(
            s.active().unwrap().compensation_state.is_some(),
            matrix.is_some()
        );
        check_base(&s, [4., 2., 2.], false);
        if matrix.is_none() {
            assert_eq!(
                bits(&s.active().unwrap().data().columns),
                bits(&s.active().unwrap().base_data().columns)
            );
        }
    }
}

#[test]
fn basis_survives_reset_history_and_project_reconstruction() {
    let mut s = Session::default();
    s.import_fcs("basis", &gained(Some(NAMED))).unwrap();
    let applied = s.export_project().unwrap();
    // New imports reorder the matrix into measured fluorescence order; v3
    // records that distinct interpretation without changing legacy recipes.
    assert_eq!(project(&s)["version"], 47);
    let source = bits(&s.active().unwrap().original.columns);
    let base = bits(&s.active().unwrap().base_data().columns);
    s.dispatch("reset_compensation", json!({})).unwrap();
    let reset = s.export_project().unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    assert_eq!(bits(&s.active().unwrap().data().columns), base);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), applied);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), reset);
    for saved in [&applied, &reset] {
        let mut reopened = Session::default();
        reopened.import_project(saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), **saved);
        assert_eq!(bits(&reopened.active().unwrap().original.columns), source);
        assert_eq!(bits(&reopened.active().unwrap().base_data().columns), base);
        check_base(&reopened, [4., 2., 2.], true);
    }
}

#[test]
fn edited_matrix_and_linked_recipient_use_each_samples_own_reconstructed_basis() {
    let mut s = Session::default();
    s.import_fcs("source", &gained(Some(NAMED))).unwrap();
    let source = s.active_id.clone().unwrap();
    let extra = [
        ("$SPILLOVER", NAMED),
        ("$NCPostGainP1G", "8"),
        ("$NCPostGainP2G", "4"),
        ("$NCPostGainP3G", "4"),
    ];
    s.import_fcs("recipient", &wire(&extra, &ROWS)).unwrap();
    let recipient = s.active_id.clone().unwrap();
    let bases: Vec<_> = s
        .samples
        .iter()
        .map(|s| bits(&s.base_data().columns))
        .collect();
    let recipes: Vec<_> = s
        .samples
        .iter()
        .map(|s| json!(s.fcs_import_basis))
        .collect();
    s.dispatch("select_sample", json!({"id":source})).unwrap();
    s.dispatch("set_compensation_control", json!({"source_id":source}))
        .unwrap();
    s.dispatch(
        "share_compensation",
        json!({"source_id":source,"target_ids":[recipient],"mode":"link"}),
    )
    .unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":2,"target":0,"percent":40}),
    )
    .unwrap();
    for (i, sample) in s.samples.iter().enumerate() {
        assert_eq!(bits(&sample.base_data().columns), bases[i]);
        assert_eq!(json!(sample.fcs_import_basis), recipes[i]);
        for e in 0..ROWS.len() {
            let a = f64::from(sample.base_data().columns[2][e]);
            let b = f64::from(sample.base_data().columns[0][e]);
            close(sample.data().columns[2][e], (a - 0.3 * b) / 0.88);
            close(sample.data().columns[0][e], (b - 0.4 * a) / 0.88);
        }
    }
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
    for (a, b) in s.samples.iter().zip(&reopened.samples) {
        assert_eq!(bits(&a.data().columns), bits(&b.data().columns));
    }
}

#[test]
fn project_downgrade_recipe_tampering_and_metadata_mismatch_fail_atomically() {
    let mut s = Session::default();
    s.import_fcs("basis", &gained(Some(NAMED))).unwrap();
    let valid = project(&s);
    let before = format!("{s:?}");
    let mut variants = Vec::new();
    let mut changed = valid.clone();
    changed["version"] = json!(44);
    variants.push(changed);
    let mut changed = valid.clone();
    changed["session"]["samples"][0]["fcs_import_basis"]["post_gains"][0] = json!(7.);
    variants.push(changed);
    let mut changed = valid.clone();
    changed["session"]["samples"][0]["fcs_import_basis"]["version"] = json!(999);
    variants.push(changed);
    let mut changed = valid.clone();
    changed["session"]["samples"][0]["original"]["metadata"]["$NCPostGainP1G"] = json!("7");
    variants.push(changed);
    for changed in variants {
        assert!(
            s.import_project(&changed.to_string()).is_err(),
            "accepted {changed}"
        );
        assert_eq!(format!("{s:?}"), before);
    }
}

#[test]
fn raw_export_preserves_import_contract_and_current_export_never_repeats_it() {
    let mut s = Session::default();
    s.import_fcs("basis", &gained(Some(NAMED))).unwrap();
    for reset in [false, true] {
        if reset {
            s.dispatch("reset_compensation", json!({})).unwrap();
        }
        let raw = s.export_raw_events("fcs", false).unwrap();
        let current = s.export_events("fcs", false).unwrap();
        let mut reopened = Session::default();
        reopened.import_fcs("raw", &raw).unwrap();
        check_base(&reopened, [4., 2., 2.], true);
        assert_eq!(
            bits(&reopened.active().unwrap().original.columns),
            bits(&s.active().unwrap().original.columns)
        );
        reopened.import_fcs("current", &current).unwrap();
        assert!(reopened.active().unwrap().fcs_import_basis.is_none());
        assert!(reopened.active().unwrap().compensation_state.is_none());
        assert_eq!(
            bits(&reopened.active().unwrap().data().columns),
            bits(&s.active().unwrap().data().columns)
        );
        assert!(!reopened
            .active()
            .unwrap()
            .original
            .metadata
            .keys()
            .any(|k| k.to_ascii_uppercase().contains("NCPOSTGAIN")
                || k.to_ascii_uppercase().ends_with("SCALE")));
    }
}

#[test]
fn malformed_gain_vectors_retain_original_without_partial_conversion() {
    for bad in [
        vec![("$NCPostGainP1G", "2")],
        vec![
            ("$NCPostGainP1G", "0"),
            ("$NCPostGainP2G", "2"),
            ("$NCPostGainP3G", "2"),
        ],
        vec![
            ("$NCPostGainP1G", "NaN"),
            ("$NCPostGainP2G", "2"),
            ("$NCPostGainP3G", "2"),
        ],
    ] {
        let mut fields = bad;
        fields.push(("$SPILLOVER", NAMED));
        let bytes = wire(&fields, &ROWS);
        let mut s = Session::default();
        let view = s.import_fcs("invalid", &bytes).unwrap();
        assert_eq!(view["fcs_compensation_import"]["status"], "invalid");
        let sample = s.active().unwrap();
        assert!(sample.fcs_import_basis.is_none() && sample.compensation_state.is_none());
        assert_eq!(bits(&sample.data().columns), bits(&sample.original.columns));
    }
}

#[test]
fn smartqc_remains_explicitly_bound_to_original_acquisition_values() {
    let rows: Vec<_> = (0..400)
        .map(|i| [40. + (i % 7) as f32, i as f32, 200. + (i % 11) as f32])
        .collect();
    let fields = [
        ("$SPILLOVER", NAMED),
        ("$NCPostGainP1G", "4"),
        ("$NCPostGainP2G", "2"),
        ("$NCPostGainP3G", "2"),
    ];
    let mut s = Session::default();
    s.import_fcs("qc", &wire(&fields, &rows)).unwrap();
    let input = QcInput {
        channels: vec![0, 2],
        time: Some(1),
        window: 50,
        threshold: 6.,
    };
    let (_, expected) = flow_core::smart::qc(&s.active().unwrap().original, &input).unwrap();
    let (_, basis_report) = flow_core::smart::qc(s.active().unwrap().base_data(), &input).unwrap();
    assert_ne!(expected["windows"], basis_report["windows"]);
    let mut actual = s
        .dispatch("smart_qc_preview", json!({"input":input}))
        .unwrap();
    actual.as_object_mut().unwrap().remove("sample_id");
    actual.as_object_mut().unwrap().remove("preview_token");
    assert_eq!(actual, expected);
    assert_eq!(actual["basis"], "original");
}
