//! Wire-level ordinary domain tests with analytic oracles independent of production expansion.
use flow_core::{fcs, session::Session};
use serde_json::{json, Value};

const NAMES: [&str; 8] = [
    "FSC-A", "BL2-A", "BL1-H", "Time", "BL1-A", "BL2-H", "BL1-W", "BL2-W",
];
const ROWS: [[f32; 8]; 3] = [
    [1000., 40., 106., 0., 106., 40., 10., 20.],
    [2000., 204., 50., 1., 50., 204., 3., 9.],
    [3000., -7., -14.5, 2., -14.5, -7., 5., 11.],
];
const DOMAIN: [usize; 6] = [1, 2, 4, 5, 6, 7];

fn spill(labels: &[&str], matrix: &[Vec<f64>]) -> String {
    let mut fields = vec![labels.len().to_string()];
    fields.extend(labels.iter().map(|s| s.to_string()));
    // FCS wire lists each source column, detector varying fastest.
    for source in 0..labels.len() {
        for detector in 0..labels.len() {
            fields.push(matrix[detector][source].to_string());
        }
    }
    fields.join(",")
}
fn wire(names: &[&str], rows: &[Vec<f32>], matrix: &str, gain: bool) -> Vec<u8> {
    wire_extra(names, rows, matrix, gain, &[])
}
fn wire_extra(
    names: &[&str],
    rows: &[Vec<f32>],
    matrix: &str,
    gain: bool,
    extra: &[(&str, &str)],
) -> Vec<u8> {
    let mut fields: Vec<(String, String)> = [
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$NEXTDATA", "0"),
        ("$TIMESTEP", "0.01"),
    ]
    .into_iter()
    .map(|(k, v)| (k.into(), v.into()))
    .collect();
    fields.extend([
        ("$PAR".into(), names.len().to_string()),
        ("$TOT".into(), rows.len().to_string()),
        ("$SPILLOVER".into(), matrix.into()),
    ]);
    for (i, name) in names.iter().enumerate() {
        fields.extend([
            (format!("$P{}N", i + 1), name.to_string()),
            (format!("$P{}B", i + 1), "32".into()),
            (format!("$P{}R", i + 1), "262144".into()),
        ]);
        if gain {
            fields.push((format!("$NCPostGainP{}G", i + 1), "2".into()));
        }
    }
    fields.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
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
        (34, start + rows.len() * names.len() * 4 - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend(text.as_bytes());
    bytes.extend(rows.iter().flatten().flat_map(|x| x.to_le_bytes()));
    bytes
}
fn rows() -> Vec<Vec<f32>> {
    ROWS.iter().map(|row| row.to_vec()).collect()
}
fn bits(columns: &[Vec<f32>]) -> Vec<Vec<u32>> {
    columns
        .iter()
        .map(|col| col.iter().map(|x| x.to_bits()).collect())
        .collect()
}
fn close(actual: f32, expected: f64) {
    assert!(
        (f64::from(actual) - expected).abs() < 3e-6 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn project(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}
fn expected_block(source_to_detector: f64, reverse: f64) -> Vec<Vec<f64>> {
    vec![
        vec![1., 0., source_to_detector, 0., 0., 0.],
        vec![0., 1., 0., reverse, 0., 0.],
        vec![reverse, 0., 1., 0., 0., 0.],
        vec![0., source_to_detector, 0., 1., 0., 0.],
        vec![0., 0., 0., 0., 1., 0.],
        vec![0., 0., 0., 0., 0., 1.],
    ]
}
fn assert_domain(s: &Session, expected: &[Vec<f64>]) {
    let model = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, DOMAIN);
    assert_eq!(model.matrix, expected);
}
fn assert_inverse_pairs(s: &Session, forward: f64, reverse: f64, divisor: f64) {
    for (event, row) in ROWS.iter().enumerate() {
        for (a, b) in [(4, 1), (2, 5)] {
            let a_value = f64::from(row[a]) / divisor;
            let b_value = f64::from(row[b]) / divisor;
            close(
                s.active().unwrap().data().columns[a][event],
                (a_value - reverse * b_value) / (1. - forward * reverse),
            );
            close(
                s.active().unwrap().data().columns[b][event],
                (b_value - forward * a_value) / (1. - forward * reverse),
            );
        }
    }
}

#[test]
fn partial_height_and_area_matrices_expand_to_event_order_fluorescence_domain() {
    for labels in [["BL1-H", "BL2-H"], ["BL1-A", "BL2-A"]] {
        let matrix = spill(&labels, &[vec![1., 0.3], vec![0.2, 1.]]);
        let bytes = wire(&NAMES, &rows(), &matrix, false);
        let original = fcs::parse_fcs(&bytes, "partial").unwrap();
        let mut s = Session::default();
        s.import_fcs("partial", &bytes).unwrap();
        assert_domain(&s, &expected_block(0.2, 0.3));
        assert_inverse_pairs(&s, 0.2, 0.3, 1.);
        assert_eq!(json!(s.active().unwrap().original), json!(original));
        for col in [0, 3, 6, 7] {
            assert_eq!(
                bits(&[s.active().unwrap().data().columns[col].clone()]),
                bits(&[original.columns[col].clone()])
            );
        }
        assert!(s.active().unwrap().fcs_import_basis.is_none());
    }
}

#[test]
fn height_coefficients_take_priority_and_only_exact_zero_falls_back_to_area() {
    for height in [0., 1e-12, 0.15] {
        let matrix = spill(
            &["BL1-H", "BL2-H", "BL1-A", "BL2-A"],
            &[
                vec![1., 0.25, 0., 0.],
                vec![height, 1., 0., 0.],
                vec![0., 0., 1., 0.6],
                vec![0., 0., 0.45, 1.],
            ],
        );
        let mut s = Session::default();
        s.import_fcs("priority", &wire(&NAMES, &rows(), &matrix, false))
            .unwrap();
        let forward = if height == 0. { 0.45 } else { height };
        assert_domain(&s, &expected_block(forward, 0.25));
        assert_inverse_pairs(&s, forward, 0.25, 1.);
    }
}

#[test]
fn width_rows_rebuild_to_self_diagonal_and_do_not_copy_width_cross_talk() {
    let matrix = spill(&["BL1-W", "BL2-W"], &[vec![1., 0.4], vec![0.2, 1.]]);
    let mut s = Session::default();
    s.import_fcs("width", &wire(&NAMES, &rows(), &matrix, false))
        .unwrap();
    assert_domain(&s, &expected_block(0., 0.));
    assert_eq!(
        bits(&s.active().unwrap().data().columns),
        bits(&s.active().unwrap().original.columns)
    );
}

#[test]
fn ordinary_long_suffix_domain_does_not_use_control_opposite_family_fallback() {
    let names = ["X_Area", "Y_Area", "X_Height", "Y_Height", "Time"];
    let rows = vec![
        vec![106., 40., 106., 40., 1.],
        vec![50., 204., 50., 204., 2.],
    ];
    let matrix = spill(&["X_Height", "Y_Height"], &[vec![1., 0.3], vec![0.2, 1.]]);
    let mut s = Session::default();
    s.import_fcs("long", &wire(&names, &rows, &matrix, false))
        .unwrap();
    let model = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, [0, 1, 2, 3]);
    assert_eq!(
        model.matrix,
        vec![
            vec![1., 0., 0., 0.],
            vec![0., 1., 0., 0.],
            vec![0., 0., 1., 0.3],
            vec![0., 0., 0.2, 1.]
        ]
    );
    assert_eq!(
        s.active().unwrap().data().columns[..2],
        s.active().unwrap().original.columns[..2]
    );
    for (e, row) in rows.iter().enumerate() {
        close(
            s.active().unwrap().data().columns[2][e],
            (f64::from(row[2]) - 0.3 * f64::from(row[3])) / 0.94,
        );
    }
}

#[test]
fn complete_same_order_domain_retains_cross_family_terms_but_reordered_domain_rebuilds() {
    let names = ["BL1-A", "BL2-H", "BL3-W", "Time"];
    let rows = vec![vec![106., 40., 10., 0.], vec![50., 204., 20., 1.]];
    let dense = vec![vec![1., 0.3, 0.4], vec![0., 1., 0.5], vec![0., 0., 1.]];
    let mut s = Session::default();
    s.import_fcs(
        "same",
        &wire(&names, &rows, &spill(&names[..3], &dense), false),
    )
    .unwrap();
    assert_eq!(
        s.active()
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        dense
    );
    for (e, row) in rows.iter().enumerate() {
        let z = f64::from(row[2]);
        let y = f64::from(row[1]) - 0.5 * z;
        let x = f64::from(row[0]) - 0.3 * y - 0.4 * z;
        close(s.active().unwrap().data().columns[0][e], x);
        close(s.active().unwrap().data().columns[1][e], y);
    }
    s.import_fcs(
        "reordered",
        &wire(
            &names,
            &rows,
            &spill(&["BL2-H", "BL1-A", "BL3-W"], &dense),
            false,
        ),
    )
    .unwrap();
    let model = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, [0, 1, 2]);
    assert_eq!(
        model.matrix,
        vec![vec![1., 0., 0.], vec![0., 1., 0.], vec![0., 0., 1.]]
    );
    assert_eq!(
        bits(&s.active().unwrap().data().columns),
        bits(&s.active().unwrap().original.columns)
    );
}

#[test]
fn named_postgain_reconstructs_using_expanded_domain_but_indexed_only_divides() {
    for indexed in [false, true] {
        let labels = if indexed {
            ["3", "6"]
        } else {
            ["BL1-H", "BL2-H"]
        };
        let matrix = spill(&labels, &[vec![1., 0.3], vec![0.2, 1.]]);
        let mut s = Session::default();
        s.import_fcs("processed", &wire(&NAMES, &rows(), &matrix, true))
            .unwrap();
        assert_domain(&s, &expected_block(0.2, 0.3));
        assert_eq!(project(&s)["version"], 47);
        assert_eq!(
            project(&s)["session"]["samples"][0]["fcs_import_basis"]["version"],
            3
        );
        if indexed {
            assert_inverse_pairs(&s, 0.2, 0.3, 2.);
        } else {
            for (event, row) in ROWS.iter().enumerate() {
                for col in DOMAIN {
                    close(
                        s.active().unwrap().data().columns[col][event],
                        f64::from(row[col]) / 2.,
                    );
                }
            }
        }
        for (event, row) in ROWS.iter().enumerate() {
            close(
                s.active().unwrap().data().columns[0][event],
                f64::from(row[0]) / 2.,
            );
            close(
                s.active().unwrap().data().columns[3][event],
                f64::from(row[3]) * 5.,
            );
            for (a, b) in [(4, 1), (2, 5)] {
                let x = f64::from(row[a]) / 2.;
                let y = f64::from(row[b]) / 2.;
                close(
                    s.active().unwrap().base_data().columns[a][event],
                    if indexed { x } else { x + 0.3 * y },
                );
                close(
                    s.active().unwrap().base_data().columns[b][event],
                    if indexed { y } else { y + 0.2 * x },
                );
            }
        }
    }
}

#[test]
fn expanded_import_basis_survives_reset_history_reopen_and_raw_export() {
    let matrix = spill(&["BL1-H", "BL2-H"], &[vec![1., 0.3], vec![0.2, 1.]]);
    let mut s = Session::default();
    s.import_fcs("source", &wire(&NAMES, &rows(), &matrix, true))
        .unwrap();
    let original = bits(&s.active().unwrap().original.columns);
    let basis = bits(&s.active().unwrap().base_data().columns);
    let applied = s.export_project().unwrap();
    s.dispatch("reset_compensation", json!({})).unwrap();
    let reset = s.export_project().unwrap();
    assert_eq!(bits(&s.active().unwrap().data().columns), basis);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), applied);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), reset);
    for saved in [&applied, &reset] {
        let mut reopened = Session::default();
        reopened.import_project(saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), **saved);
        assert_eq!(bits(&reopened.active().unwrap().original.columns), original);
        assert_eq!(bits(&reopened.active().unwrap().base_data().columns), basis);
        let mut raw = Session::default();
        raw.import_fcs("raw", &reopened.export_raw_events("fcs", false).unwrap())
            .unwrap();
        assert_domain(&raw, &expected_block(0.2, 0.3));
        assert_eq!(bits(&raw.active().unwrap().base_data().columns), basis);
        let mut current = Session::default();
        current
            .import_fcs("current", &reopened.export_events("fcs", false).unwrap())
            .unwrap();
        assert!(current.active().unwrap().fcs_import_basis.is_none());
        assert_eq!(
            bits(&current.active().unwrap().data().columns),
            bits(&reopened.active().unwrap().data().columns)
        );
    }
}

#[test]
fn shared_expanded_operator_uses_recipient_own_measurements_after_source_edit() {
    let matrix = spill(&["BL1-H", "BL2-H"], &[vec![1., 0.3], vec![0.2, 1.]]);
    let mut s = Session::default();
    s.import_fcs("source", &wire(&NAMES, &rows(), &matrix, false))
        .unwrap();
    let source = s.active_id.clone().unwrap();
    let recipient_rows: Vec<_> = rows()
        .into_iter()
        .map(|r| r.into_iter().map(|x| x * 2.).collect())
        .collect();
    s.import_fcs("recipient", &wire(&NAMES, &recipient_rows, &matrix, false))
        .unwrap();
    let recipient = s.active_id.clone().unwrap();
    let originals: Vec<_> = s
        .samples
        .iter()
        .map(|sample| bits(&sample.original.columns))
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
        json!({"source":2,"target":5,"percent":40}),
    )
    .unwrap();
    for (i, sample) in s.samples.iter().enumerate() {
        assert_eq!(bits(&sample.original.columns), originals[i]);
        for (event, row) in ROWS.iter().enumerate() {
            let a = f64::from(row[2]) * (i + 1) as f64;
            let b = f64::from(row[5]) * (i + 1) as f64;
            close(sample.data().columns[2][event], (a - 0.3 * b) / 0.88);
            close(sample.data().columns[5][event], (b - 0.4 * a) / 0.88);
        }
    }
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
}

#[test]
fn version_three_basis_rejects_old_project_schema_without_changing_session() {
    let matrix = spill(&["BL1-H", "BL2-H"], &[vec![1., 0.3], vec![0.2, 1.]]);
    let mut s = Session::default();
    s.import_fcs("basis", &wire(&NAMES, &rows(), &matrix, true))
        .unwrap();
    let before = format!("{s:?}");
    let original = project(&s);
    for version in [45, 46] {
        let mut invalid = original.clone();
        invalid["version"] = json!(version);
        assert!(s.import_project(&invalid.to_string()).is_err());
        assert_eq!(format!("{s:?}"), before);
    }
}

#[test]
fn reopening_legacy_basis_versions_does_not_reinterpret_their_partial_domains() {
    let matrix = spill(&["BL1-H", "BL2-H"], &[vec![1., 0.3], vec![0.2, 1.]]);
    let mut current = Session::default();
    current
        .import_fcs("historical", &wire(&NAMES, &rows(), &matrix, true))
        .unwrap();
    for recipe_version in [1, 2] {
        // Build the historical persisted contract explicitly: its basis applied
        // forward remix only to the original two-channel matrix, not the full domain.
        let mut legacy = project(&current);
        legacy["version"] = json!(if recipe_version == 1 { 45 } else { 46 });
        let sample = &mut legacy["session"]["samples"][0];
        sample["compensation_state"]["channels"] = json!([2, 5]);
        sample["compensation_state"]["matrix"] = json!([[1., 0.3], [0.2, 1.]]);
        sample["fcs_import_basis"]["version"] = json!(recipe_version);
        sample["fcs_import_basis"]["channels"] = json!([2, 5]);
        sample["fcs_import_basis"]["remix_matrix"] = json!([[1., 0.3], [0.2, 1.]]);
        if recipe_version == 2 {
            sample["fcs_import_basis"]["channel_names"] = json!(NAMES);
            for (index, id) in [-2, 2, 1, 0, 1, 2, 1, 2].iter().enumerate() {
                sample["original"]["metadata"][format!("#NCP{index}C")] = json!(id.to_string());
            }
        }
        let mut reopened = Session::default();
        reopened.import_project(&legacy.to_string()).unwrap();
        assert_eq!(
            reopened
                .active()
                .unwrap()
                .compensation_state
                .as_ref()
                .unwrap()
                .channels,
            [2, 5]
        );
        assert_eq!(project(&reopened)["version"], legacy["version"]);
        assert_eq!(
            project(&reopened)["session"]["samples"][0]["fcs_import_basis"],
            legacy["session"]["samples"][0]["fcs_import_basis"]
        );
        for (event, row) in ROWS.iter().enumerate() {
            for column in [1, 4] {
                close(
                    reopened.active().unwrap().base_data().columns[column][event],
                    f64::from(row[column]) / 2.,
                );
                close(
                    reopened.active().unwrap().data().columns[column][event],
                    f64::from(row[column]) / 2.,
                );
            }
            close(
                reopened.active().unwrap().base_data().columns[2][event],
                (f64::from(row[2]) + 0.3 * f64::from(row[5])) / 2.,
            );
            close(
                reopened.active().unwrap().base_data().columns[5][event],
                (f64::from(row[5]) + 0.2 * f64::from(row[2])) / 2.,
            );
            for column in [2, 5] {
                close(
                    reopened.active().unwrap().data().columns[column][event],
                    f64::from(row[column]) / 2.,
                );
            }
        }
    }
}

#[test]
fn width_inherits_height_diagonal_and_present_positive_identity_does_not_fall_back() {
    for height in [1.5, 1., -1.] {
        let matrix = spill(
            &["BL1-H", "BL2-H", "BL1-A", "BL2-A"],
            &[
                vec![height, 0.3, 0., 0.],
                vec![0.2, 1., 0., 0.],
                vec![0., 0., 2., 0.6],
                vec![0., 0., 0.45, 1.],
            ],
        );
        let mut s = Session::default();
        s.import_fcs("diagonal", &wire(&NAMES, &rows(), &matrix, false))
            .unwrap();
        let diagonal = if height == -1. { 2. } else { height };
        let mut expected = expected_block(0.2, 0.3);
        for index in [1, 2, 4] {
            expected[index][index] = diagonal;
        }
        assert_domain(&s, &expected);
        for (event, row) in ROWS.iter().enumerate() {
            close(
                s.active().unwrap().data().columns[6][event],
                f64::from(row[6]) / diagonal,
            );
            for (a, b) in [(2, 5), (4, 1)] {
                close(
                    s.active().unwrap().data().columns[a][event],
                    (f64::from(row[a]) - 0.3 * f64::from(row[b])) / (diagonal - 0.06),
                );
                close(
                    s.active().unwrap().data().columns[b][event],
                    (diagonal * f64::from(row[b]) - 0.2 * f64::from(row[a])) / (diagonal - 0.06),
                );
            }
        }
    }
}

#[test]
fn native_complete_configuration_excludes_nonfl_while_missing_configuration_uses_third_party() {
    let names = ["BL1-H", "BL2-H", "Mystery", "Time"];
    let rows = [vec![106., 40., 17., 1.], vec![50., 204., 33., 2.]];
    let matrix = spill(&names[..2], &[vec![1., 0.3], vec![0.2, 1.]]);
    for complete in [false, true] {
        let mut extra = vec![
            ("$CYT", "NovoCyte"),
            ("#NCP0C", "1"),
            ("#NCP1C", "2"),
            ("#NCP2C", "0"),
            ("#NCP3C", "0"),
        ];
        if complete {
            extra.push(("#NCFLConfig", "BL1\nmarker\nH\nBL2\nmarker\nA"));
        }
        let mut s = Session::default();
        s.import_fcs("native", &wire_extra(&names, &rows, &matrix, false, &extra))
            .unwrap();
        let model = s.active().unwrap().compensation_state.as_ref().unwrap();
        assert_eq!(
            model.channels,
            if complete { vec![0, 1] } else { vec![0, 1, 2] }
        );
        assert_eq!(model.matrix[0][1], 0.3);
        assert_eq!(model.matrix[1][0], 0.2);
        assert_eq!(
            s.active().unwrap().data().columns[2],
            s.active().unwrap().original.columns[2]
        );
    }
}

#[test]
fn scatter_and_utility_input_matrix_entries_are_removed_from_expanded_operator() {
    let mut input: Vec<Vec<f64>> = (0..NAMES.len())
        .map(|r| {
            (0..NAMES.len())
                .map(|c| if r == c { 1. } else { 0. })
                .collect()
        })
        .collect();
    input[2][5] = 0.3;
    input[5][2] = 0.2;
    input[2][0] = 0.8;
    input[5][3] = 0.7;
    input[0][3] = 0.9;
    let mut s = Session::default();
    s.import_fcs(
        "mixed domain",
        &wire(&NAMES, &rows(), &spill(&NAMES, &input), false),
    )
    .unwrap();
    assert_domain(&s, &expected_block(0.2, 0.3));
    assert_inverse_pairs(&s, 0.2, 0.3, 1.);
    for index in [0, 3] {
        assert_eq!(
            s.active().unwrap().data().columns[index],
            s.active().unwrap().original.columns[index]
        );
    }
}

#[test]
fn no_eligible_fluorescence_domain_leaves_no_model_and_retains_raw_events() {
    let names = ["FSC-A", "Time", "Count"];
    let rows = [vec![1000., 1., 13.], vec![2000., 2., 19.]];
    let matrix = spill(
        &names,
        &[vec![1., 0.2, 0.3], vec![0., 1., 0.4], vec![0., 0., 1.]],
    );
    let mut s = Session::default();
    s.import_fcs("no fluorescence", &wire(&names, &rows, &matrix, false))
        .unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    assert_eq!(
        bits(&s.active().unwrap().data().columns),
        bits(&s.active().unwrap().original.columns)
    );
}

#[test]
fn invertible_input_that_becomes_singular_after_pulse_fallback_is_not_partially_applied() {
    // Each incoming pulse block is triangular and invertible, but the getter
    // combines Height's upper coefficient with Area's lower coefficient.
    // The resulting [[1,1],[1,1]] block is singular.
    let matrix = spill(
        &["BL1-H", "BL2-H", "BL1-A", "BL2-A"],
        &[
            vec![1., 1., 0., 0.],
            vec![0., 1., 0., 0.],
            vec![0., 0., 1., 0.],
            vec![0., 0., 1., 1.],
        ],
    );
    let bytes = wire(&NAMES, &rows(), &matrix, true);
    let original = fcs::parse_fcs(&bytes, "singular expansion").unwrap();
    let mut session = Session::default();
    session.import_fcs("singular expansion", &bytes).unwrap();
    let sample = session.active().unwrap();
    assert!(sample.compensation_state.is_none() && sample.fcs_import_basis.is_none());
    assert_eq!(json!(sample.original), json!(original));
    assert_eq!(bits(&sample.data().columns), bits(&original.columns));
    assert_ne!(
        json!(sample.fcs_compensation_import.as_ref().unwrap().status),
        "applied"
    );
}
