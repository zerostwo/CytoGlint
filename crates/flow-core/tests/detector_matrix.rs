//! Public detector-layout ABI and the layout -> numeric planner -> Apply chain.
//! Expectations use original column identities and independent 2x2 inverses.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn dataset(names: &[&str]) -> Dataset {
    Dataset {
        name: "detector layout fixture".into(),
        channels: names
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: String::new(),
                range: 262144.,
            })
            .collect(),
        columns: names
            .iter()
            .enumerate()
            .map(|(i, _)| vec![7. * (i + 1) as f32, -0.0, 21. * (i + 1) as f32])
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn session(names: &[&str]) -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset(names)).unwrap();
    s
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn pure(s: &mut Session, command: &str, payload: Value) -> Value {
    let before = format!("{s:?}");
    let result = call(s, command, payload);
    assert_eq!(
        format!("{s:?}"),
        before,
        "query changed scientific state, selection, caches, or history"
    );
    result
}
fn layout(s: &mut Session, id: &str) -> Value {
    let result = pure(s, "detector_matrix_layout", json!({"sample_id":id}));
    let rows = result["detectors"].as_array().unwrap();
    let ids: BTreeSet<_> = rows
        .iter()
        .map(|r| r["id"].as_str().expect("stable string identity"))
        .collect();
    assert_eq!(ids.len(), rows.len());
    assert!(ids.iter().all(|id| !id.is_empty()));
    assert!(result["limitations"]
        .as_array()
        .unwrap()
        .iter()
        .all(Value::is_string));
    result
}
fn rows(value: &Value) -> Value {
    json!(value["detectors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| json!([r["name"], r["parameters"]]))
        .collect::<Vec<_>>())
}
fn rejected(s: &mut Session, payload: Value) {
    let before = format!("{s:?}");
    assert!(s.dispatch("detector_matrix_layout", payload).is_err());
    assert_eq!(format!("{s:?}"), before);
}
fn native_dataset() -> Dataset {
    let mut d = dataset(&["Green-H", "Red-H", "Green-A", "Red-A", "Green", "Red"]);
    for i in 0..6 {
        d.metadata.insert(format!("$P{}R", i + 1), "262144".into());
        d.metadata
            .insert(format!("#NCP{i}C"), (i % 2 + 1).to_string());
    }
    d.metadata.insert("$CYT".into(), "NovoCyte".into());
    d.metadata
        .insert("#NCFLConfig".into(), "BL1\nFITC\nHA\nBL2\nPE\nHA".into());
    d
}

#[test]
fn third_party_layout_uses_first_detector_order_original_indices_and_not_labels() {
    let mut s = session(&["Z-A", "A-H", "Z-H", "A-A", "Z", "A", "BareOnly", "Z-W"]);
    let id = s.active_id.clone().unwrap();
    assert!(s.samples[0].compensation_state.is_none());
    let result = layout(&mut s, &id);
    assert_eq!(result["third_party"], true);
    assert_eq!(rows(&result), json!([["Z", [2, 0, 4]], ["A", [1, 3, 5]]]));
    // Display labels do not affect detector identity or returned row identity.
    for (i, c) in s.samples[0].original.channels.iter_mut().enumerate() {
        c.label = format!("marker-{i}");
    }
    let renamed = layout(&mut s, &id);
    for (old, new) in result["detectors"]
        .as_array()
        .unwrap()
        .iter()
        .zip(renamed["detectors"].as_array().unwrap())
    {
        assert_eq!(old["id"], new["id"]);
        assert_eq!(old["parameters"], new["parameters"]);
    }
    assert_eq!(
        rows(&renamed),
        json!([["marker-0", [2, 0, 4]], ["marker-1", [1, 3, 5]]])
    );
}

#[test]
fn unavailable_pulses_do_not_establish_rows_but_available_siblings_preserve_indices() {
    let mut s = session(&[
        "Hidden-H",
        "Hidden-A",
        "Hidden",
        "Visible-H",
        "Visible-A",
        "Visible",
    ]);
    for index in [0, 1, 3] {
        s.samples[0]
            .original
            .unavailable_channels
            .insert(index, "not acquired".into());
        s.samples[0].original.columns[index].clear();
    }
    let id = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let result = layout(&mut s, &id);
    // Available bare alone cannot establish Hidden. Visible's available Area
    // establishes its row; the descriptor retains the original Height index,
    // leaving participant availability validation to the numeric resolver.
    assert_eq!(rows(&result), json!([["Visible", [3, 4, 5]]]));
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn first_nonempty_marker_from_bare_or_width_can_label_distinct_detector_rows() {
    let mut s = session(&["Z", "Z-W", "A-W", "Z-A", "A-H", "A-A"]);
    for (c, label) in s.samples[0].original.channels.iter_mut().zip([
        "   ",
        " Shared-W ",
        " Shared-H ",
        "ignored-A",
        "ignored-H",
        "ignored-A",
    ]) {
        c.label = label.into();
    }
    let id = s.active_id.clone().unwrap();
    let result = layout(&mut s, &id);
    assert_eq!(
        rows(&result),
        json!([["Shared", [null, 3, 0]], ["Shared", [4, 5, null]]])
    );
    assert_eq!(result["detectors"][0]["id"], "Z");
    assert_eq!(result["detectors"][1]["id"], "A");
    s.samples[0].original.channels[0].label = " Bare marker-A ".into();
    let result = layout(&mut s, &id);
    assert_eq!(result["detectors"][0]["name"], "Bare marker");
}

#[test]
fn bare_first_occurrence_orders_eligible_rows_and_long_suffixes_stay_separate() {
    let mut s = session(&[
        "Z",
        "A-H",
        "Z-A",
        "FL-Height",
        "FL-Area",
        "FL-H",
        "FL-A",
        "OnlyBare",
    ]);
    let id = s.active_id.clone().unwrap();
    assert_eq!(
        rows(&layout(&mut s, &id)),
        json!([
            ["Z", [null, 2, 0]],
            ["A", [1, null, null]],
            ["FL-Height", [null, null, 3]],
            ["FL-Area", [null, null, 4]],
            ["FL", [5, 6, null]]
        ])
    );
}

#[test]
fn incomplete_mixed_pulses_remain_rows_while_scatter_and_utilities_do_not() {
    let mut s = session(&[
        "FSC-H",
        "SSC-A",
        "ForSc-H",
        "BSSC-H",
        "VSSC-A",
        "Time",
        "Count",
        "MFI-H",
        "MFI-A",
        "Channels",
        "Width",
        "Ref-L1-H",
        "Pressure-A",
        "Weight-H",
        "EventWidth-H",
        "A-H",
        "B-A",
        "BareOnly",
    ]);
    let id = s.active_id.clone().unwrap();
    let result = layout(&mut s, &id);
    // FSC claimed the scatter identity first; ForSc is a later generic identity.
    assert_eq!(
        rows(&result),
        json!([
            ["ForSc", [2, null, null]],
            ["A", [15, null, null]],
            ["B", [null, 16, null]]
        ])
    );
}

#[test]
fn scatter_alias_assignment_is_ordered_and_missing_pairs_never_remove_rows() {
    let mut s = session(&[
        "ForSc-H", "ForSc-A", "OrthSc-A", "FSC-H", "SSC-H", "B-A", "A-H",
    ]);
    let id = s.active_id.clone().unwrap();
    assert_eq!(
        rows(&layout(&mut s, &id)),
        json!([["B", [null, 5, null]], ["A", [6, null, null]]])
    );
}

#[test]
fn native_ids_expose_virtual_pulse_indices_without_renaming_or_bare_linkage() {
    let mut s = Session::default();
    s.add_dataset(native_dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    let before = s.export_project().unwrap();
    let result = layout(&mut s, &id);
    assert_eq!(result["third_party"], false);
    assert_eq!(
        rows(&result),
        json!([["BL1", [0, 2, 4]], ["BL2", [1, 3, 5]]])
    );
    assert!(!result["limitations"].as_array().unwrap().is_empty());
    assert_eq!(s.export_project().unwrap(), before);
    // The descriptor exposes the bare getter member even for native data;
    // the ordinary setter must still leave native bare coefficients untouched.
    call(&mut s, "compensate", model([0.2, 0.3, 0.4]));
    let accepted = s.samples[0].compensation_state.clone();
    let proposed = pure(
        &mut s,
        "resolve_matrix_cell",
        json!({"sample_id":id,"expected_model":accepted,"model":accepted,"source":result["detectors"][1]["parameters"][0],"target":result["detectors"][0]["parameters"][0],"percent":25.}),
    );
    assert_eq!(proposed["matrix"], model([0.25, 0.25, 0.4])["matrix"]);
    // $PnR gates native channel-ID interpretation; names alone cannot invent IDs.
    let mut d = native_dataset();
    d.metadata.retain(|k, _| !k.starts_with("$P"));
    let mut missing_ranges = Session::default();
    missing_ranges.add_dataset(d).unwrap();
    let id = missing_ranges.active_id.clone().unwrap();
    let result = layout(&mut missing_ranges, &id);
    assert_eq!(result["third_party"], false);
    assert_eq!(result["detectors"], json!([]));
}

#[test]
fn malformed_native_config_falls_back_but_undefined_native_parameter_ids_reject() {
    let mut d = native_dataset();
    d.metadata
        .insert("#NCFLConfig".into(), "UnknownDetector\nFITC\nHA".into());
    let mut s = Session::default();
    s.add_dataset(d).unwrap();
    let id = s.active_id.clone().unwrap();
    let result = layout(&mut s, &id);
    assert_eq!(result["third_party"], true);
    assert_eq!(
        rows(&result),
        json!([["BL1", [0, 2, 4]], ["BL2", [1, 3, 5]]])
    );
    s.samples[0]
        .original
        .metadata
        .insert("#NCP0C".into(), "99999".into());
    rejected(&mut s, json!({"sample_id":id}));
}

#[test]
fn duplicate_effective_identity_and_invalid_requests_are_atomic() {
    let mut s = session(&["A-H", "B-H"]);
    let id = s.active_id.clone().unwrap();
    for payload in [
        json!({}),
        json!({"sample_id":"missing"}),
        json!({"sample_id":id,"extra":true}),
        json!({"sample_id":7}),
        json!({"sample_id":null}),
    ] {
        rejected(&mut s, payload);
    }
    s.samples[0].original.channels[1].name = "A-H".into();
    rejected(&mut s, json!({"sample_id":id}));
    let mut native = Session::default();
    native.add_dataset(native_dataset()).unwrap();
    let id = native.active_id.clone().unwrap();
    native.samples[0]
        .original
        .metadata
        .insert("#NCP1C".into(), "1".into());
    rejected(&mut native, json!({"sample_id":id}));
}

fn model(upper: [f64; 3]) -> Value {
    let mut matrix: Vec<Vec<f64>> = (0..6)
        .map(|r| (0..6).map(|c| if r == c { 1. } else { 0. }).collect())
        .collect();
    for (p, value) in upper.iter().enumerate() {
        matrix[2 * p][2 * p + 1] = *value;
        matrix[2 * p + 1][2 * p] = [0.1, 0.15, 0.2][p];
    }
    json!({"channels":[0,1,2,3,4,5],"matrix":matrix,"method":"compensation"})
}

#[test]
fn layout_indices_drive_same_value_numeric_fanout_and_shared_apply_with_independent_inverse() {
    let names = ["FL1-H", "FL2-H", "FL1-A", "FL2-A", "FL1", "FL2"];
    let mut s = session(&names);
    call(&mut s, "compensate", model([0., 0.2, 0.4]));
    let authority = s.active_id.clone().unwrap();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":authority}),
    );
    s.add_dataset(dataset(&names)).unwrap();
    let recipient = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":authority,"target_ids":[recipient],"mode":"link"}),
    );
    let raw: Vec<_> = s
        .samples
        .iter()
        .map(|sample| sample.original.clone())
        .collect();
    let before = s.export_project().unwrap();
    let result = layout(&mut s, &authority);
    assert_eq!(
        rows(&result),
        json!([["FL1", [0, 2, 4]], ["FL2", [1, 3, 5]]])
    );
    // A displayed fallback of 20% maps to the existing Area pair. Rust is not
    // asked to reproduce the UI getter: the caller explicitly selects that pair.
    let source = result["detectors"][1]["parameters"][1].as_u64().unwrap();
    let target = result["detectors"][0]["parameters"][1].as_u64().unwrap();
    let accepted = s.samples[0].compensation_state.clone();
    let proposed = pure(
        &mut s,
        "resolve_matrix_cell",
        json!({"sample_id":authority,"expected_model":accepted,"model":accepted,"source":source,"target":target,"percent":20.}),
    );
    let mut expected = serde_json::to_value(&s.samples[0].compensation_state).unwrap();
    expected["matrix"] = model([0.2; 3])["matrix"].clone();
    assert_eq!(proposed, expected);
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "select_sample", json!({"id":authority}));
    let before_apply = s.export_project().unwrap();
    let history = s.compensation_history.len();
    call(&mut s, "compensate", proposed);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(
        s.samples[1].compensation_source_id.as_deref(),
        Some(authority.as_str())
    );
    for sample in &s.samples {
        for pair in 0..3 {
            let lower = [0.1, 0.15, 0.2][pair];
            for event in 0..3 {
                let x = sample.original.columns[2 * pair][event] as f64;
                let y = sample.original.columns[2 * pair + 1][event] as f64;
                let expected = [
                    (x - 0.2 * y) / (1. - 0.2 * lower),
                    (y - lower * x) / (1. - 0.2 * lower),
                ];
                for (axis, want) in expected.iter().enumerate() {
                    let got = sample.data().columns[2 * pair + axis][event] as f64;
                    assert!((got - want).abs() <= 2e-6 * want.abs().max(1.));
                }
            }
        }
    }
    for (sample, original) in s.samples.iter().zip(raw) {
        assert_eq!(
            serde_json::to_value(&sample.original).unwrap(),
            serde_json::to_value(&original).unwrap()
        );
        for (actual, expected) in sample
            .original
            .columns
            .iter()
            .flatten()
            .zip(original.columns.iter().flatten())
        {
            assert_eq!(actual.to_bits(), expected.to_bits());
        }
    }
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before_apply);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(layout(&mut reopened, &authority), result);
}
