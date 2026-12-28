//! Clipboard overlay and frozen source-row replay through the public ABI.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

const NAMES: [&str; 6] = ["FL1-H", "FL2-H", "FL1-A", "FL2-A", "FL1", "FL2"];
fn dataset() -> Dataset {
    Dataset {
        name: "numeric pulse fixture".into(),
        channels: NAMES
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: "same marker".into(),
                range: 262144.,
            })
            .collect(),
        columns: [14., 21., 28., 42., 7., 10.5]
            .iter()
            .map(|v| vec![*v, *v * 2., *v * 3.])
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn matrix(upper: [f64; 3], lower: [f64; 3]) -> Vec<Vec<f64>> {
    let mut result: Vec<Vec<_>> = (0..6)
        .map(|r| (0..6).map(|c| if r == c { 1. } else { 0. }).collect())
        .collect();
    for i in 0..3 {
        result[i * 2][i * 2 + 1] = upper[i];
        result[i * 2 + 1][i * 2] = lower[i];
    }
    result
}
fn baseline() -> Value {
    json!({"channels":[0,1,2,3,4,5],"matrix":matrix([0.2,0.3,0.4],[0.1,0.15,0.2]),"method":"compensation"})
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn setup() -> Session {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    call(&mut s, "compensate", baseline());
    s
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn pure(s: &mut Session, command: &str, payload: Value) -> Value {
    let before = format!("{s:?}");
    let result = call(s, command, payload);
    assert_eq!(
        format!("{s:?}"),
        before,
        "{command} changed caches/history/accepted state"
    );
    result
}
fn rejects(s: &mut Session, command: &str, payload: Value) {
    let before = format!("{s:?}");
    assert!(
        s.dispatch(command, payload).is_err(),
        "{command} unexpectedly succeeded"
    );
    assert_eq!(format!("{s:?}"), before);
}
fn raw(s: &Session) -> Value {
    json!(s.samples.iter().map(|v| &v.original).collect::<Vec<_>>())
}
fn inverse(x: f64, y: f64, u: f64, l: f64) -> [f64; 2] {
    [(x - u * y) / (1. - u * l), (y - l * x) / (1. - u * l)]
}
fn close(actual: f32, expected: f64) {
    assert!(
        (actual as f64 - expected).abs() <= 2e-6 * expected.abs().max(1.),
        "{actual} != {expected}"
    );
}
fn check(s: &Session, id: &str, upper: [f64; 3], lower: [f64; 3]) {
    let item = sample(s, id);
    for family in 0..3 {
        let [a, b] = [NAMES[2 * family], NAMES[2 * family + 1]].map(|name| {
            item.original
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap()
        });
        for e in 0..3 {
            let expected = inverse(
                item.original.columns[a][e] as f64,
                item.original.columns[b][e] as f64,
                upper[family],
                lower[family],
            );
            close(item.data().columns[a][e], expected[0]);
            close(item.data().columns[b][e], expected[1]);
        }
    }
}
fn open(s: &mut Session, id: &str) -> Value {
    pure(s, "open_bivariate_draft", json!({"sample_id":id}))
}

const MAIN: &str = "resolve_matrix_clipboard";
const BI: &str = "resolve_bivariate_matrix_clipboard";
fn paste(text: &str, row: usize, column: usize) -> Value {
    json!({"grid":{"kind":"detector","ids":["FL1","FL2"]},"row":row,"column":column,"text":text})
}
fn parameter(text: &str, row: usize, column: usize, indices: &[usize]) -> Value {
    json!({"grid":{"kind":"parameter","indices":indices},"row":row,"column":column,"text":text})
}
fn main_request(s: &Session, id: &str, paste: Value) -> Value {
    let model = &sample(s, id).compensation_state;
    json!({"sample_id":id,"expected_model":model,"model":model,"paste":paste})
}
fn bi_request(opened: &Value, paste: Value) -> Value {
    json!({"sample_id":opened["sample_id"],"base":opened["base"],"matrix":opened["matrix"],"paste":paste})
}
fn success(result: &Value, attempted: usize) {
    assert_eq!(result["replayed"], true);
    assert_eq!(result["attempted"], attempted);
    assert_eq!(result["applied"], attempted);
    assert_eq!(result["failures"], json!([]));
}

#[test]
fn detector_overlay_replays_entire_fixed_grid_and_preserves_duplicate_receiver_positions() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let req = main_request(
        &s,
        &id,
        paste("source\tFL1\tFL2\nFL1\t100\t15\nFL2\t25\t100", 0, 0),
    );
    let result = pure(&mut s, MAIN, req);
    success(&result, 12);
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.25; 3], [0.15; 3]))
    );
    assert_eq!(
        result["placed_cells"],
        json!([{"row":0,"column":1},{"row":1,"column":0}])
    );
    assert_eq!(result["placed_receivers"], json!(["FL2", "FL1"]));
    assert_eq!(result["skipped_cells"], 2);
    // LF normalization must be exactly equivalent to CRLF for this transport.
    let req = main_request(
        &s,
        &id,
        paste("source\tFL1\tFL2\r\nFL1\t100\t15\r\nFL2\t25\t100", 0, 0),
    );
    assert_eq!(pure(&mut s, MAIN, req), result);
}

#[test]
fn header_decisions_use_original_first_tokens_and_labels_never_remap_positions() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    // The first original row begins numerically. Removing a later row header
    // must not be inferred from the surviving rows: no first-column stripping.
    let req = main_request(&s, &id, paste("0\tFL2\nFL1\t25", 0, 0));
    let result = pure(&mut s, MAIN, req);
    success(&result, 12);
    assert_eq!(result["placed_cells"], json!([]));
    assert_eq!(result["model"]["matrix"], json!(matrix([0.2; 3], [0.1; 3])));
    // Headers are decorations: intentionally reverse their names without
    // changing source-row coordinates or detector identity.
    let req = main_request(
        &s,
        &id,
        paste("label\tFL2\tFL1\nFL2\t100\t15\nFL1\t25\t100", 0, 0),
    );
    let result = pure(&mut s, MAIN, req);
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.25; 3], [0.15; 3]))
    );
}

#[test]
fn empty_or_removed_header_does_not_replay_but_zero_cell_rows_and_nan_do() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    for text in ["", "words"] {
        let req = main_request(&s, &id, paste(text, 0, 0));
        let result = pure(&mut s, MAIN, req);
        assert_eq!(result["replayed"], false);
        assert_eq!(result["attempted"], 0);
        assert_eq!(result["model"], json!(s.samples[0].compensation_state));
    }
    for text in ["header\nother", "NaN", "NaN\tInfinity\n-1\t801"] {
        let req = main_request(&s, &id, paste(text, 0, 0));
        let result = pure(&mut s, MAIN, req);
        success(&result, 12);
        assert_eq!(result["placed_cells"], json!([]));
        assert_eq!(result["model"]["matrix"], json!(matrix([0.2; 3], [0.1; 3])));
    }
}

#[test]
fn ragged_clip_and_invalid_tokens_skip_individually_without_accepting_locale_numbers() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let req = main_request(&s, &id, paste("25\t100\t99\n77", 1, 0));
    let result = pure(&mut s, MAIN, req);
    success(&result, 12);
    assert_eq!(result["placed_cells"], json!([{"row":1,"column":0}]));
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.25; 3], [0.1; 3]))
    );
    for text in ["NaN\t2,5\n1,000\t100", "NaN\t801\n-1\t100"] {
        let req = main_request(&s, &id, paste(text, 0, 0));
        let result = pure(&mut s, MAIN, req);
        success(&result, 12);
        assert_eq!(result["placed_cells"], json!([]));
    }
}

#[test]
fn invalid_only_replay_uses_tiny_display_zero_and_real_percent_roundtrip() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([5e-11, 0.3, 0.4], [0.1, 0.15, 0.2]));
    call(&mut s, "compensate", initial);
    let req = main_request(&s, &id, paste("NaN", 0, 0));
    let result = pure(&mut s, MAIN, req);
    success(&result, 12);
    assert_eq!(result["model"]["matrix"], json!(matrix([0.; 3], [0.1; 3])));
    // This value is above the tiny threshold and loses a bit in percentage
    // transport. Replay is the actual display ratio, not exact-ratio reuse.
    let found = f64::from_bits(0x3f7f305dde27660b);
    assert_ne!(found.to_bits(), (found * 100. / 100.).to_bits());
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([found, 0.3, 0.4], [0.1, 0.15, 0.2]));
    call(&mut s, "compensate", initial);
    let req = main_request(&s, &id, parameter("NaN", 0, 0, &[0, 1]));
    let result = pure(&mut s, MAIN, req);
    success(&result, 4);
    assert_eq!(
        result["model"]["matrix"][0][1].as_f64().unwrap().to_bits(),
        (found * 100. / 100.).to_bits()
    );
}

#[test]
fn singular_intermediate_retains_prior_coefficient_then_later_overlay_succeeds() {
    let mut s = setup();
    let mut initial = baseline();
    initial["matrix"] = json!(matrix([0.2, 0.3, 0.4], [4., 0.15, 0.2]));
    call(&mut s, "compensate", initial);
    let id = s.active_id.clone().unwrap();
    let req = main_request(&s, &id, parameter("100\t500\n30\t100", 0, 0, &[0, 1]));
    let result = pure(&mut s, MAIN, req);
    assert_eq!(result["attempted"], 4);
    assert_eq!(result["applied"], 3);
    assert_eq!(result["failures"].as_array().unwrap().len(), 1);
    assert_eq!(result["failures"][0]["source"], 0);
    assert_eq!(result["failures"][0]["target"], 1);
    assert_eq!(result["failures"][0]["percent"], 500.);
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.3, 0.3, 0.4], [4., 0.15, 0.2]))
    );
    // Both accepted overlay coordinates remain reported, even when a replay
    // solve failed. Placed coordinates do not assert successful inversion.
    assert_eq!(result["placed_cells"].as_array().unwrap().len(), 2);
    call(&mut s, "compensate", result["model"].clone());
    check(&s, &id, [0.3, 0.3, 0.4], [4., 0.15, 0.2]);
}

#[test]
fn detector_height_failure_does_not_stop_area_bare_or_later_fixed_grid_cell() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let req = main_request(&s, &id, paste("100\t500\n30\t100", 0, 0));
    let result = pure(&mut s, MAIN, req);
    assert_eq!(result["attempted"], 12);
    assert_eq!(result["applied"], 11);
    assert_eq!(result["failures"].as_array().unwrap().len(), 1);
    assert_eq!(result["failures"][0]["source"], 0);
    assert_eq!(result["failures"][0]["target"], 1);
    assert_eq!(result["failures"][0]["percent"], 500.);
    assert_eq!(
        result["model"]["matrix"],
        json!(matrix([0.3; 3], [0.1, 5., 5.]))
    );
    call(&mut s, "compensate", result["model"].clone());
    check(&s, &id, [0.3; 3], [0.1, 5., 5.]);
}

#[test]
fn full_detector_identity_is_required_and_preflight_stale_unavailable_fail_atomically() {
    let mut s = setup();
    let id = s.active_id.clone().unwrap();
    let valid = main_request(&s, &id, paste("25", 1, 0));
    for grid in [
        json!({"kind":"parameter","indices":[]}),
        json!({"kind":"detector","ids":["FL2","FL1"]}),
        json!({"kind":"detector","ids":["FL1"]}),
        json!({"kind":"detector","ids":["FL1","FL1"]}),
        json!({"kind":"parameter","indices":[0,0]}),
        json!({"kind":"parameter","indices":[99]}),
    ] {
        let mut req = valid.clone();
        req["paste"]["grid"] = grid;
        rejects(&mut s, MAIN, req);
    }
    for extra in [
        json!({"expected_model":null}),
        json!({"sample_id":"missing"}),
        json!({"extra":true}),
    ] {
        let mut req = valid.clone();
        req.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        rejects(&mut s, MAIN, req);
    }
    let mut req = valid.clone();
    req.as_object_mut().unwrap().remove("expected_model");
    rejects(&mut s, MAIN, req);
    for field in ["row", "column"] {
        let mut req = valid.clone();
        req["paste"][field] = json!(2);
        rejects(&mut s, MAIN, req);
    }
    s.samples[0]
        .original
        .unavailable_channels
        .insert(3, "unavailable".into());
    rejects(&mut s, MAIN, valid);
}

#[test]
fn raw_expected_null_and_duplicate_placed_receivers_preserve_positional_semantics() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    let id = s.active_id.clone().unwrap();
    let mut req = main_request(&s, &id, parameter("25\n35", 1, 0, &[0, 1, 2]));
    req["model"] = baseline();
    let result = pure(&mut s, MAIN, req.clone());
    success(&result, 9);
    assert_eq!(
        result["placed_cells"],
        json!([{"row":1,"column":0},{"row":2,"column":0}])
    );
    assert_eq!(result["placed_receivers"], json!(["0", "0"]));
    assert_eq!(result["model"]["matrix"][0][1], 0.25);
    assert_eq!(result["model"]["matrix"][0][2], 0.35);
    req.as_object_mut().unwrap().remove("expected_model");
    rejects(&mut s, MAIN, req);
}

#[test]
fn main_apply_propagates_once_with_exact_undo_reopen_and_independent_inverse() {
    let mut s = setup();
    let authority = s.active_id.clone().unwrap();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":authority}),
    );
    s.add_dataset(dataset()).unwrap();
    let recipient = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":authority,"target_ids":[recipient],"mode":"link"}),
    );
    let original = raw(&s);
    let bits: Vec<_> = s
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect();
    let req = main_request(&s, &authority, paste("25", 1, 0));
    let result = pure(&mut s, MAIN, req);
    call(&mut s, "select_sample", json!({"id":authority}));
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    call(&mut s, "compensate", result["model"].clone());
    assert_eq!(s.compensation_history.len(), history + 1);
    for id in [&authority, &recipient] {
        check(&s, id, [0.25; 3], [0.1; 3]);
    }
    assert_eq!(
        sample(&s, &recipient).compensation_source_id.as_deref(),
        Some(authority.as_str())
    );
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(raw(&reopened), original);
    assert_eq!(
        reopened
            .samples
            .iter()
            .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
            .collect::<Vec<_>>(),
        bits
    );
}

#[test]
fn bivariate_uses_frozen_grid_and_global_parameter_domain_with_nonunit_diagonal_replay() {
    let mut s = setup();
    let mut initial = baseline();
    let mut m = matrix([0.2, 0.3, 0.4], [0.1, 0.15, 0.2]);
    m[0][0] = 2.;
    m[2][2] = 3.;
    m[4][4] = 4.;
    initial["matrix"] = json!(m);
    call(&mut s, "compensate", initial);
    let id = s.active_id.clone().unwrap();
    let opened = open(&mut s, &id);
    let protected = pure(
        &mut s,
        BI,
        bi_request(&opened, parameter("25", 1, 0, &[0, 2])),
    );
    success(&protected, 4);
    assert_eq!(protected["placed_cells"], json!([]));
    assert_eq!(protected["skipped_cells"], 1);
    assert_eq!(protected["matrix"], opened["matrix"]);
    let result = pure(&mut s, BI, bi_request(&opened, paste("25", 1, 0)));
    success(&result, 12);
    let mut expected = matrix([0.25; 3], [0.1; 3]);
    for i in [0, 2, 4] {
        expected[i][i] = 2.;
    }
    assert_eq!(result["matrix"], json!(expected));
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"]}),
    );
    rejects(&mut s, BI, bi_request(&opened, paste("25", 1, 0)));
    // A replayed diagonal may differ by one bit from its opening exact value;
    // this narrow display-roundtrip allowance must reach Apply as well.
    let mut initial = baseline();
    initial["matrix"][0][0] = json!(f64::from_bits(0x3f7f305dde27660b));
    call(&mut s, "compensate", initial);
    let opened = open(&mut s, &id);
    let result = pure(
        &mut s,
        BI,
        bi_request(&opened, parameter("NaN", 0, 0, &[0, 1])),
    );
    success(&result, 4);
    let diagonal = opened["matrix"][0][0].as_f64().unwrap();
    assert_ne!(diagonal.to_bits(), (diagonal * 100. / 100.).to_bits());
    assert_eq!(
        result["matrix"][0][0].as_f64().unwrap().to_bits(),
        (diagonal * 100. / 100.).to_bits()
    );
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"]}),
    );
}

#[test]
fn spectral_parameter_subset_retains_reference_and_hidden_outputs() {
    let mut s = Session::default();
    s.add_dataset(dataset()).unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3,4,5],"matrix":matrix([0.1,0.2,0.3],[0.05,0.1,0.15]),"method":"ls","source_channels":NAMES.iter().map(|n|json!({"name":format!("Dye {n}"),"label":n,"range":262144})).collect::<Vec<_>>(),"residual_matrix":matrix([0.2,0.3,0.4],[0.1,0.15,0.2])}),
    );
    let id = s.active_id.clone().unwrap();
    let accepted = s.samples[0].compensation_state.clone();
    let opened = open(&mut s, &id);
    for (row, column, value) in [(0, 1, 1.5), (0, 1, -1.5), (2, 3, 1.5)] {
        let mut req = main_request(&s, &id, parameter("NaN", 0, 0, &[6, 7]));
        req["model"]["residual_matrix"][row][column] = json!(value);
        rejects(&mut s, MAIN, req);
    }
    let result = pure(
        &mut s,
        BI,
        bi_request(&opened, parameter("-100", 1, 0, &[6, 7])),
    );
    success(&result, 4);
    assert_eq!(
        result["matrix"],
        json!(matrix([-1., 0.3, 0.4], [0.1, 0.15, 0.2]))
    );
    rejects(&mut s, BI, bi_request(&opened, paste("25", 1, 0)));
    let req = main_request(&s, &id, parameter("-100", 1, 0, &[6, 7]));
    let result_main = pure(&mut s, MAIN, req);
    assert_eq!(
        result_main["model"]["matrix"],
        json!(accepted.as_ref().unwrap().matrix)
    );
    assert_eq!(result_main["model"]["residual_matrix"], result["matrix"]);
    call(
        &mut s,
        "apply_bivariate_draft",
        json!({"sample_id":id,"base":opened["base"],"matrix":result["matrix"]}),
    );
    assert_eq!(
        s.samples[0].compensation_state.as_ref().unwrap().matrix,
        accepted.unwrap().matrix
    );
    for family in 0..3 {
        for event in 0..3 {
            let source = &s.samples[0].original.columns;
            let [x, y] = inverse(
                source[2 * family][event] as f64,
                source[2 * family + 1][event] as f64,
                [0.1, 0.2, 0.3][family],
                [0.05, 0.1, 0.15][family],
            )
            .map(|v| v as f32 as f64);
            let expected = inverse(x, y, [-1., 0.3, 0.4][family], [0.1, 0.15, 0.2][family]);
            close(
                s.samples[0].data().columns[6 + 2 * family][event],
                expected[0],
            );
            close(
                s.samples[0].data().columns[7 + 2 * family][event],
                expected[1],
            );
        }
    }
    // Existing imported out-of-range values are not new typed draft edits.
    let mut imported = json!(s.samples[0].compensation_state);
    imported["residual_matrix"][0][1] = json!(1.5);
    call(&mut s, "compensate", imported);
    let req = main_request(&s, &id, parameter("NaN", 0, 0, &[6, 7]));
    let retained = pure(&mut s, MAIN, req);
    success(&retained, 4);
    assert_eq!(retained["model"], json!(s.samples[0].compensation_state));
    assert_eq!(retained["model"]["residual_matrix"][0][1], 1.5);
    let mut req = main_request(&s, &id, parameter("NaN", 0, 0, &[6, 7]));
    req["model"]["residual_matrix"][0][1] = json!(1.6);
    rejects(&mut s, MAIN, req);
}

fn frozen_spectral_fixture() -> (Session, String, String) {
    let mut d = dataset();
    d.channels = d.channels[..4].to_vec();
    d.columns = d.columns[..4].to_vec();
    let detectors: Vec<_> = d.channels.iter().map(|c| c.name.clone()).collect();
    let channel = |name: &str| json!({"name":name,"label":name,"range":262144.});
    let mut s = Session::default();
    s.add_dataset(d.clone()).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[0.2,1.],[0.,0.],[0.,0.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.11],[0.19,1.]]}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Clipboard references","detectors":detectors,"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}}],"members":[{"sample_id":donor,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]},"local_library":[{"setup_id":"cells","entry":{"id":"cells","revision":1,"title":"Cells","role":"unstained","material":"cells","detectors":detectors,"spectra":[{"source":channel("AF-cells"),"values":[0.,0.,1.,0.],"normalization":"peak"}],"background":[0.,0.,0.,0.]}}]}),
    );
    d.name = "frozen clipboard recipient".into();
    s.add_dataset(d).unwrap();
    let id = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[id],"mode":"copy","scope":"all"}),
    );
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let target = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == id)
        .unwrap();
    let a = target["compensation_palette"]["frozen"]["sources"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|v| v["name"] == "A")
        .unwrap();
    a["options"].as_array_mut().unwrap().push(json!({"id":"clipboard-alt-A","title":"Alternative A","origin":{"kind":"library","setup_id":"clipboard-alternative"},"source":channel("A"),"values":[1.,0.5,0.,0.],"normalization_index":0,"unavailable_reason":null,"provenance":{}}));
    let mut rebuilt = Session::default();
    rebuilt.import_project(&project.to_string()).unwrap();
    (rebuilt, id, donor)
}

#[test]
fn frozen_reference_preview_authorizes_current_paste_and_applies_with_references_once() {
    let (mut s, id, donor) = frozen_spectral_fixture();
    let original = raw(&s);
    let raw_bits: Vec<_> = s
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect();
    let accepted = sample(&s, &id).compensation_state.clone().unwrap();
    assert_eq!(accepted.source_channels.as_ref().unwrap().len(), 3);
    let before = s.export_project().unwrap();
    let draft = json!({"sample_id":id,"base":{"model":accepted,"palette":sample(&s,&id).compensation_palette,"acquisition_calibration":sample(&s,&id).acquisition_calibration},"operations":[{"kind":"references","active_owner":"Cells","disabled_sources":["AF-cells"],"selections":[{"source_name":"A","option_id":"clipboard-alt-A"}]}]});
    let preview = pure(&mut s, "preview_spectral_draft", draft.clone());
    assert_eq!(
        preview["model"]["source_channels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["name"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["A", "B"]
    );
    assert_eq!(
        preview["model"]["matrix"],
        json!([[1., 0.1], [0.5, 1.], [0., 0.], [0., 0.]])
    );
    let req = json!({"sample_id":id,"expected_model":accepted,"model":preview["model"],"spectral_draft":draft,"paste":parameter("100\t15\n25\t100",0,0,&[4,5])});
    let pasted = pure(&mut s, MAIN, req.clone());
    success(&pasted, 4);
    let mut out_of_range = req.clone();
    out_of_range["model"]["residual_matrix"][0][1] = json!(1.5);
    rejects(&mut s, MAIN, out_of_range);
    assert_eq!(pasted["model"]["matrix"], preview["model"]["matrix"]);
    assert_eq!(
        pasted["model"]["residual_matrix"],
        json!([[1., 0.25], [0.15, 1.]])
    );
    assert_eq!(pasted["placed_receivers"], json!(["5", "4"]));
    let mut without = req.clone();
    without.as_object_mut().unwrap().remove("spectral_draft");
    rejects(&mut s, MAIN, without);
    let mut stale_palette = req.clone();
    stale_palette["spectral_draft"]["base"]["palette"]["frozen"]["selected"]["A"] =
        json!("unknown-option");
    rejects(&mut s, MAIN, stale_palette);
    let mut stale_model = req.clone();
    stale_model["spectral_draft"]["base"]["model"]["matrix"][0][0] = json!(1.1);
    rejects(&mut s, MAIN, stale_model);
    let mut wrong_sample = req.clone();
    wrong_sample["spectral_draft"]["sample_id"] = json!(donor);
    rejects(&mut s, MAIN, wrong_sample);
    assert_eq!(s.export_project().unwrap(), before);
    let mut apply = draft.clone();
    apply["operations"].as_array_mut().unwrap().push(json!({"kind":"residual","source_names":["A","B"],"matrix":pasted["model"]["residual_matrix"]}));
    let history = s.compensation_history.len();
    call(&mut s, "apply_spectral_draft", apply);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(json!(sample(&s, &id).compensation_state), pasted["model"]);
    let palette = json!(sample(&s, &id).compensation_palette);
    assert_eq!(palette["frozen"]["selected"]["A"], "clipboard-alt-A");
    assert!(palette["disabled_sources"]
        .as_array()
        .unwrap()
        .contains(&json!("AF-cells")));
    for event in 0..3 {
        let item = sample(&s, &id);
        let [x, y] = inverse(
            item.original.columns[0][event] as f64,
            item.original.columns[1][event] as f64,
            0.1,
            0.5,
        )
        .map(|v| v as f32 as f64);
        let expected = inverse(x, y, 0.25, 0.15);
        close(item.data().columns[4][event], expected[0]);
        close(item.data().columns[5][event], expected[1]);
    }
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
    assert_eq!(raw(&reopened), original);
    assert_eq!(
        reopened
            .samples
            .iter()
            .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
            .collect::<Vec<_>>(),
        raw_bits
    );
}
