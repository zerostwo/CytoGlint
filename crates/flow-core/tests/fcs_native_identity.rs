//! Native identities are exercised with independent FCS wire bytes and analytic inverses.
use flow_core::{fcs, session::Session};
use serde_json::{json, Value};

const NAMES: [&str; 3] = ["Red filter-A", "Time", "Blue filter-A"];
const ROWS: [[f32; 3]; 4] = [
    [40., 0., 106.],
    [204., 1., 50.],
    [-7., 2., -14.5],
    [0., 3., 0.],
];
const ALIAS_MATRIX: &str = "2,Blue filter-A,Red filter-A,1,0.2,0.3,1";
const CANONICAL_MATRIX: &str = "2,BL1-A,BL2-A,1,0.2,0.3,1";

fn wire(names: [&str; 3], rows: &[[f32; 3]], extra: &[(&str, &str)]) -> Vec<u8> {
    let mut fields: Vec<(String, String)> = [
        ("$PAR", "3"),
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$NEXTDATA", "0"),
        ("$TIMESTEP", "0.01"),
    ]
    .into_iter()
    .map(|(k, v)| (k.into(), v.into()))
    .collect();
    fields.push(("$TOT".into(), rows.len().to_string()));
    for (i, name) in names.iter().enumerate() {
        fields.extend([
            (format!("$P{}N", i + 1), name.to_string()),
            (format!("$P{}B", i + 1), "32".into()),
            (format!("$P{}R", i + 1), "262144".into()),
        ]);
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
        (34, start + rows.len() * 12 - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend(text.as_bytes());
    bytes.extend(rows.iter().flatten().flat_map(|x| x.to_le_bytes()));
    bytes
}
fn fixture(matrix: Option<&str>, gain: bool) -> Vec<u8> {
    let mut fields = vec![("#NCP0C", "2"), ("#NCP1C", "0"), ("#NCP2C", "1")];
    if let Some(matrix) = matrix {
        fields.push(("$SPILLOVER", matrix));
    }
    if gain {
        fields.extend([
            ("$NCPostGainP1G", "4"),
            ("$NCPostGainP2G", "2"),
            ("$NCPostGainP3G", "2"),
        ]);
    }
    wire(NAMES, &ROWS, &fields)
}
fn names(s: &Session, original: bool) -> Vec<&str> {
    let sample = s.active().unwrap();
    let data = if original {
        &sample.original
    } else {
        sample.base_data()
    };
    data.channels.iter().map(|c| c.name.as_str()).collect()
}
fn bits(columns: &[Vec<f32>]) -> Vec<Vec<u32>> {
    columns
        .iter()
        .map(|c| c.iter().map(|x| x.to_bits()).collect())
        .collect()
}
fn close(actual: f32, expected: f64) {
    assert!(
        (f64::from(actual) - expected).abs() < 3e-6 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn saved(s: &Session) -> Value {
    serde_json::from_str(&s.export_project().unwrap()).unwrap()
}

#[test]
fn zero_based_native_mapping_preserves_source_names_bits_and_port_coefficients() {
    for matrix in [ALIAS_MATRIX, CANONICAL_MATRIX, "2,3,1,1,0.2,0.3,1"] {
        let bytes = fixture(Some(matrix), false);
        let original = fcs::parse_fcs(&bytes, "native").unwrap();
        let mut s = Session::default();
        s.import_fcs("native", &bytes).unwrap();
        assert_eq!(names(&s, true), NAMES);
        assert_eq!(names(&s, false), ["BL2-A", "Time", "BL1-A"]);
        assert_eq!(json!(s.active().unwrap().original), json!(original));
        let model = s.active().unwrap().compensation_state.as_ref().unwrap();
        assert_eq!(model.channels, [0, 2]);
        assert_eq!(model.matrix, vec![vec![1., 0.2], vec![0.3, 1.]]);
        for (e, row) in ROWS.iter().enumerate() {
            close(
                s.active().unwrap().base_data().columns[0][e],
                f64::from(row[0]),
            );
            close(
                s.active().unwrap().base_data().columns[2][e],
                f64::from(row[2]),
            );
            close(
                s.active().unwrap().data().columns[0][e],
                (f64::from(row[0]) - 0.2 * f64::from(row[2])) / 0.94,
            );
            close(
                s.active().unwrap().data().columns[2][e],
                (f64::from(row[2]) - 0.3 * f64::from(row[0])) / 0.94,
            );
            close(
                s.active().unwrap().base_data().columns[1][e],
                f64::from(row[1]) * 10.,
            );
        }
        assert_eq!(saved(&s)["version"], 47);
        assert_eq!(
            saved(&s)["session"]["samples"][0]["fcs_import_basis"]["version"],
            3
        );
        assert_eq!(
            saved(&s)["session"]["samples"][0]["fcs_import_basis"]["channel_names"],
            json!(["BL2-A", "Time", "BL1-A"])
        );
    }
}

#[test]
fn names_only_input_has_no_matrix_and_gain_input_remixes_after_renaming() {
    let mut s = Session::default();
    s.import_fcs("names", &fixture(None, false)).unwrap();
    assert!(s.active().unwrap().compensation_state.is_none());
    assert_eq!(names(&s, false), ["BL2-A", "Time", "BL1-A"]);
    assert_eq!(
        bits(&s.active().unwrap().data().columns),
        bits(&s.active().unwrap().base_data().columns)
    );
    s.import_fcs("gained", &fixture(Some(ALIAS_MATRIX), true))
        .unwrap();
    for (e, row) in ROWS.iter().enumerate() {
        let a = (f64::from(row[2]) / 2.) as f32;
        let b = (f64::from(row[0]) / 4.) as f32;
        close(
            s.active().unwrap().base_data().columns[2][e],
            f64::from(a) + 0.3 * f64::from(b),
        );
        close(
            s.active().unwrap().base_data().columns[0][e],
            0.2 * f64::from(a) + f64::from(b),
        );
        close(s.active().unwrap().data().columns[2][e], f64::from(a));
        close(s.active().unwrap().data().columns[0][e], f64::from(b));
        close(
            s.active().unwrap().data().columns[1][e],
            f64::from(row[1]) * 5.,
        );
    }
}

#[test]
fn port_name_match_precedes_canonical_fallback_when_names_cross() {
    let fields = [
        ("#NCP0C", "1"),
        ("#NCP2C", "2"),
        ("$SPILLOVER", "2,BL2-A,FITC-A,1,0.2,0.3,1"),
    ];
    let mut s = Session::default();
    s.import_fcs(
        "crossed",
        &wire(["BL2-A", "Time", "FITC-A"], &ROWS, &fields),
    )
    .unwrap();
    assert_eq!(names(&s, false), ["BL1-A", "Time", "BL2-A"]);
    let model = s.active().unwrap().compensation_state.as_ref().unwrap();
    assert_eq!(model.channels, [0, 2]);
    for (e, row) in ROWS.iter().enumerate() {
        close(
            s.active().unwrap().data().columns[0][e],
            (f64::from(row[0]) - 0.3 * f64::from(row[2])) / 0.94,
        );
        close(
            s.active().unwrap().data().columns[2][e],
            (f64::from(row[2]) - 0.2 * f64::from(row[0])) / 0.94,
        );
    }
}

#[test]
fn exact_suffix_sparse_maps_and_noncontiguous_enum_ids_are_preserved() {
    for (id, expected) in [
        ("-3", "VSSC"),
        ("-2", "FSC"),
        ("-1", "SSC"),
        ("6", "RL1"),
        ("19", "BL6"),
        ("108", "BL8"),
        ("205", "RL5"),
        ("318", "VL18"),
        ("411", "YL11"),
        ("519", "UV19"),
    ] {
        for (source, suffix) in [
            ("filter-A", "-A"),
            ("filter-H", "-H"),
            ("filter-W", "-W"),
            ("filter-a", ""),
            ("filter_A", ""),
        ] {
            let mut s = Session::default();
            s.import_fcs(
                "sparse",
                &wire([source, "Time", "unchanged"], &ROWS, &[("#NCP0C", id)]),
            )
            .unwrap();
            assert_eq!(
                names(&s, false),
                vec![
                    format!("{expected}{suffix}"),
                    "Time".into(),
                    "unchanged".into()
                ]
            );
        }
    }
}

#[test]
fn unknown_integer_ids_leave_names_while_malformed_ids_and_collisions_fail_closed() {
    for id in ["0", "34", "107", "520", "-4", "2147483647"] {
        let mut s = Session::default();
        s.import_fcs("unknown", &wire(NAMES, &ROWS, &[("#NCP0C", id)]))
            .unwrap();
        assert_eq!(names(&s, false), NAMES);
    }
    for fields in [
        vec![("#NCP0C", "invalid")],
        vec![("#NCP0C", "2147483648")],
        vec![("#NCP0C", "1"), ("#NCP2C", "1")],
    ] {
        let mut s = Session::default();
        let view = s
            .import_fcs("invalid", &wire(NAMES, &ROWS, &fields))
            .unwrap();
        assert_eq!(view["fcs_compensation_import"]["status"], "invalid");
        assert!(s.active().unwrap().fcs_import_basis.is_none());
        assert_eq!(names(&s, false), NAMES);
        assert_eq!(
            bits(&s.active().unwrap().data().columns),
            bits(&s.active().unwrap().original.columns)
        );
    }
}

#[test]
fn nonliteral_native_key_aliases_do_not_rename_parameters() {
    for key in ["$NCP0C", "NCP0C", "#ncp0c", "#NCP00C", "#NCP3C"] {
        let mut s = Session::default();
        s.import_fcs("ignored", &wire(NAMES, &ROWS, &[(key, "1")]))
            .unwrap();
        assert_eq!(names(&s, false), NAMES);
        assert!(s.active().unwrap().fcs_import_basis.is_none());
    }
}

#[test]
fn shared_compensation_maps_canonical_detectors_across_display_names_and_column_order() {
    let mut s = Session::default();
    s.import_fcs("source", &fixture(Some(ALIAS_MATRIX), false))
        .unwrap();
    let source = s.active_id.clone().unwrap();
    let rows: Vec<_> = ROWS.iter().map(|row| [row[2], row[0], row[1]]).collect();
    let fields = [
        ("#NCP0C", "1"),
        ("#NCP1C", "2"),
        ("$SPILLOVER", "2,Green filter-A,Orange filter-A,1,0.2,0.3,1"),
    ];
    s.import_fcs(
        "recipient",
        &wire(
            ["Green filter-A", "Orange filter-A", "Time"],
            &rows,
            &fields,
        ),
    )
    .unwrap();
    let recipient = s.active_id.clone().unwrap();
    let original = s
        .samples
        .iter()
        .map(|s| json!(s.original))
        .collect::<Vec<_>>();
    let basis = s
        .samples
        .iter()
        .map(|s| json!(s.fcs_import_basis))
        .collect::<Vec<_>>();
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
        assert_eq!(json!(sample.original), original[i]);
        assert_eq!(json!(sample.fcs_import_basis), basis[i]);
        let a = sample
            .base_data()
            .channels
            .iter()
            .position(|c| c.name == "BL1-A")
            .unwrap();
        let b = sample
            .base_data()
            .channels
            .iter()
            .position(|c| c.name == "BL2-A")
            .unwrap();
        for e in 0..ROWS.len() {
            let x = f64::from(sample.base_data().columns[a][e]);
            let y = f64::from(sample.base_data().columns[b][e]);
            close(sample.data().columns[a][e], (x - 0.3 * y) / 0.88);
            close(sample.data().columns[b][e], (y - 0.4 * x) / 0.88);
        }
    }
    let project = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&project).unwrap();
    assert_eq!(reopened.export_project().unwrap(), project);
    for (a, b) in s.samples.iter().zip(&reopened.samples) {
        assert_eq!(bits(&a.data().columns), bits(&b.data().columns));
    }
}

#[test]
fn reset_history_reopen_raw_export_and_current_export_keep_identity_contracts() {
    let mut s = Session::default();
    s.import_fcs("source", &fixture(Some(ALIAS_MATRIX), true))
        .unwrap();
    let applied = s.export_project().unwrap();
    s.dispatch("reset_compensation", json!({})).unwrap();
    let reset = s.export_project().unwrap();
    assert_eq!(names(&s, false), ["BL2-A", "Time", "BL1-A"]);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), applied);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), reset);
    for project in [&applied, &reset] {
        let mut reopened = Session::default();
        reopened.import_project(project).unwrap();
        assert_eq!(reopened.export_project().unwrap(), **project);
        let mut raw = Session::default();
        raw.import_fcs("raw", &reopened.export_raw_events("fcs", false).unwrap())
            .unwrap();
        assert_eq!(names(&raw, true), NAMES);
        assert_eq!(names(&raw, false), ["BL2-A", "Time", "BL1-A"]);
        assert_eq!(
            bits(&raw.active().unwrap().original.columns),
            bits(&reopened.active().unwrap().original.columns)
        );
        let mut current = Session::default();
        current
            .import_fcs("current", &reopened.export_events("fcs", false).unwrap())
            .unwrap();
        assert_eq!(names(&current, true), ["BL2-A", "Time", "BL1-A"]);
        assert!(current.active().unwrap().fcs_import_basis.is_none());
        assert_eq!(
            bits(&current.active().unwrap().data().columns),
            bits(&reopened.active().unwrap().data().columns)
        );
        // Detector identities still describe the same columns after export;
        // they are needed for native grids, unlike consumed gain operators.
        for (index, id) in ["2", "0", "1"].iter().enumerate() {
            assert_eq!(
                current.active().unwrap().original.metadata[&format!("#NCP{index}C")],
                *id
            );
        }
    }
}

#[test]
fn version_two_recipes_reject_schema_downgrades_and_name_tampering_atomically() {
    let mut s = Session::default();
    s.import_fcs("source", &fixture(Some(ALIAS_MATRIX), false))
        .unwrap();
    let project = saved(&s);
    let before = format!("{s:?}");
    for mutation in 0..4 {
        let mut changed = project.clone();
        match mutation {
            0 => changed["version"] = json!(45),
            1 => {
                changed["session"]["samples"][0]["fcs_import_basis"]["channel_names"][0] =
                    json!("BL9-A")
            }
            2 => changed["session"]["samples"][0]["fcs_import_basis"]["version"] = json!(1),
            _ => changed["session"]["samples"][0]["original"]["metadata"]["#NCP0C"] = json!("6"),
        }
        assert!(s.import_project(&changed.to_string()).is_err());
        assert_eq!(format!("{s:?}"), before);
    }
}

#[test]
fn linear_integer_identity_only_import_and_lowercase_time_do_not_require_postgain() {
    let rows = [
        [40., 0., 106.],
        [204., 1., 50.],
        [7., 2., 14.],
        [0., 3., 0.],
    ];
    let fields = [
        ("#NCP0C", "2"),
        ("#NCP2C", "1"),
        ("$SPILLOVER", ALIAS_MATRIX),
    ];
    let mut bytes = wire([NAMES[0], "time", NAMES[2]], &rows, &fields);
    // Change the independent fixture's DATA encoding without calling a writer.
    let datatype = bytes
        .windows(b"|$DATATYPE|F|".len())
        .position(|w| w == b"|$DATATYPE|F|")
        .unwrap();
    bytes[datatype + b"|$DATATYPE|".len()] = b'I';
    let start: usize = std::str::from_utf8(&bytes[26..34])
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    bytes.truncate(start);
    bytes.extend(
        rows.iter()
            .flatten()
            .flat_map(|v| (*v as u32).to_le_bytes()),
    );
    let mut s = Session::default();
    s.import_fcs("integer-native", &bytes).unwrap();
    assert_eq!(names(&s, true), [NAMES[0], "time", NAMES[2]]);
    assert_eq!(names(&s, false), ["BL2-A", "Time", "BL1-A"]);
    for (event, row) in rows.iter().enumerate() {
        close(
            s.active().unwrap().base_data().columns[0][event],
            f64::from(row[0]),
        );
        close(
            s.active().unwrap().base_data().columns[1][event],
            f64::from(row[1]) * 10.,
        );
        close(
            s.active().unwrap().data().columns[0][event],
            (f64::from(row[0]) - 0.2 * f64::from(row[2])) / 0.94,
        );
        close(
            s.active().unwrap().data().columns[2][event],
            (f64::from(row[2]) - 0.3 * f64::from(row[0])) / 0.94,
        );
    }
    assert_eq!(saved(&s)["version"], 47);
}
