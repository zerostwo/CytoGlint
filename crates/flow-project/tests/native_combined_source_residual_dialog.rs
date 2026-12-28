//! Independent synthetic checks of the bounded combined native source/residual
//! dialog. No vendor runtime or production solver is used as a numerical oracle.
use flow_core::{
    compensation::CompensationState,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::path::Path;

fn imported(name: &str, dir: &Path) -> Session {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral")
        .join(name);
    let path = dir.join("initial.flowforge");
    ncf_workspace::import_live_spectral(&source, &path).unwrap();
    Project::open(&path, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn sample(s: &Session, sc: i64) -> &Sample {
    s.samples
        .iter()
        .find(|x| {
            serde_json::from_str::<Value>(&x.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == sc
        })
        .unwrap()
}
fn raw(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|x| x.to_bits()))
        .collect()
}
fn control(s: &Session, sc: i64) -> Value {
    json!({"kind":"control","sample_id":sample(s,sc).id})
}
fn library(dye: &str) -> Value {
    json!({"kind":"library","setup_id":format!("ncf-library-101-0-{dye}-H")})
}
fn self_choice(s: &Session, sc: i64, selection: Value) -> Value {
    json!({"kind":"self","sample_id":sample(s,sc).id,"selection":selection})
}
fn main_choice(selection: Value, checked: bool) -> Value {
    json!({"kind":"main","selection":selection,"checked":checked})
}
fn cell(source: &str, receiver: &str, coefficient: f64) -> Value {
    json!({"kind":"cell","source":source,"receiver":receiver,"coefficient":coefficient})
}
fn clear(family: &str) -> Value {
    json!({"kind":"clear","family":family})
}
fn restore(family: &str) -> Value {
    json!({"kind":"restore","family":family})
}
fn request(s: &Session, target: Option<i64>, actions: Vec<Value>) -> Value {
    let scope = target.map_or(
        json!({"kind":"specimen"}),
        |sc| json!({"kind":"control","sample_id":sample(s,sc).id}),
    );
    json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,"scope":scope,"actions":actions})
}
fn preview(s: &mut Session, target: Option<i64>, actions: Vec<Value>) -> (Value, Value) {
    let before = s.export_project().unwrap();
    let bits = raw(s);
    let req = request(s, target, actions);
    let result = s
        .dispatch("preview_native_source_dialog", req.clone())
        .unwrap();
    assert!(
        s.export_project().unwrap() == before,
        "Preview mutated scientific state"
    );
    assert_eq!(raw(s), bits);
    for field in [
        "source_names",
        "matrix",
        "comparison_source_names",
        "comparison_matrix",
        "editable_sources",
        "library_readonly_sources",
        "self_owned",
        "source_changed",
        "main_changed",
        "residual_changed",
        "can_clear",
        "can_restore",
        "diagnostics",
    ] {
        assert!(
            !result["residual"][field].is_null(),
            "Missing residual diagnostic {field}"
        );
    }
    let mut apply = req;
    apply["base"] = result["base"].clone();
    (result, apply)
}
fn apply(s: &mut Session, target: Option<i64>, actions: Vec<Value>) -> Value {
    let (p, a) = preview(s, target, actions);
    s.dispatch("apply_native_source_dialog", a).unwrap();
    p
}
fn close(a: f64, b: f64) {
    assert!(a.is_finite() && (a - b).abs() < 1e-10, "{a} != {b}");
}
fn draft(p: &Value, source: &str, receiver: &str) -> f64 {
    draft_matrix(p, "matrix", "source_names", source, receiver)
}
fn comparison(p: &Value, source: &str, receiver: &str) -> f64 {
    draft_matrix(
        p,
        "comparison_matrix",
        "comparison_source_names",
        source,
        receiver,
    )
}
fn draft_matrix(p: &Value, matrix: &str, axes: &str, source: &str, receiver: &str) -> f64 {
    let r = &p["residual"];
    let names = r[axes].as_array().unwrap();
    let j = names.iter().position(|n| n == source).unwrap();
    let i = names.iter().position(|n| n == receiver).unwrap();
    r[matrix][i][j].as_f64().unwrap()
}
fn contains(p: &Value, field: &str, source: &str) -> bool {
    p["residual"][field]
        .as_array()
        .unwrap()
        .contains(&json!(source))
}
fn residual(model: &CompensationState, source: &str, receiver: &str) -> f64 {
    let names = model.source_channels.as_ref().unwrap();
    let j = names.iter().position(|n| n.name == source).unwrap();
    let i = names.iter().position(|n| n.name == receiver).unwrap();
    model.residual_matrix.as_ref().unwrap()[i][j]
}
fn accepted(s: &Session, sc: i64, source: &str, receiver: &str) -> f64 {
    residual(
        sample(s, sc).compensation_state.as_ref().unwrap(),
        source,
        receiver,
    )
}
fn local(s: &Session, sc: i64, source: &str, receiver: &str) -> f64 {
    residual(
        sample(s, sc)
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap(),
        source,
        receiver,
    )
}
fn coefficient(s: &Session, sc: i64, source: &str, detector: &str) -> f64 {
    let sample = sample(s, sc);
    let m = sample.compensation_state.as_ref().unwrap();
    let j = m
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|n| n.name == source)
        .unwrap();
    let i = m
        .channels
        .iter()
        .position(|&i| sample.original.channels[i].name == detector)
        .unwrap();
    m.matrix[i][j]
}
fn native_metadata(s: &Session) -> Value {
    let mut v = serde_json::to_value(
        s.spectral_specimens[0]
            .config
            .native_projection
            .as_ref()
            .unwrap(),
    )
    .unwrap();
    v.as_object_mut().unwrap().remove("owner_residual");
    v
}
fn local_states(s: &Session) -> Vec<Value> {
    s.samples.iter().map(|x|json!({"model":x.spectral_control.as_ref().and_then(|c|c.source_model.as_ref()),"columns":x.spectral_control.as_ref().map(|c|&c.residual_columns)})).collect()
}
fn history_file(s: &mut Session, before: &str, dir: &Path) {
    let after = s.export_project().unwrap();
    let bits = raw(s);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(
        s.export_project().unwrap() == before,
        "Undo changed the baseline"
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(
        s.export_project().unwrap() == after,
        "Redo changed applied state"
    );
    let path = dir.join("combined.flowforge");
    WorkspaceFiles::default().save(s, &path).unwrap();
    let mut read = Session::default();
    WorkspaceFiles::default().open(&mut read, &path).unwrap();
    assert!(
        read.export_project().unwrap() == after,
        "Native reopen changed scientific state"
    );
    assert_eq!(raw(&read), bits);
    *s = read;
}
fn manual(s: &mut Session) {
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(s.spectral_specimens[0].id);
    for m in cfg["members"].as_array_mut().unwrap() {
        m["auto_update"] = json!(false);
    }
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
}
fn own(s: &mut Session, selected: bool) {
    let mut actions = vec![self_choice(s, 8, control(s, 8))];
    if selected {
        actions.push(main_choice(control(s, 8), true));
    }
    apply(s, Some(8), actions);
}

// Independent elimination deliberately uses explicit indices. This calculates
// expected values from authored constants, never from the returned model.
#[allow(clippy::needless_range_loop)]
fn solve(mut matrix: Vec<Vec<f64>>, mut rhs: Vec<f64>) -> Vec<f64> {
    let n = rhs.len();
    for k in 0..n {
        let p = (k..n)
            .max_by(|&i, &j| matrix[i][k].abs().total_cmp(&matrix[j][k].abs()))
            .unwrap();
        matrix.swap(k, p);
        rhs.swap(k, p);
        let divisor = matrix[k][k];
        assert!(divisor.abs() > 1e-12);
        for j in k..n {
            matrix[k][j] /= divisor;
        }
        rhs[k] /= divisor;
        for i in 0..n {
            if i != k {
                let v = matrix[i][k];
                for j in k..n {
                    matrix[i][j] -= v * matrix[k][j];
                }
                rhs[i] -= v * rhs[k];
            }
        }
    }
    rhs
}
fn full_residual() -> Vec<Vec<f64>> {
    vec![
        vec![1., 0.12, 0.02, 0., 0., 0.],
        vec![0.1, 1., 0.03, 0., 0.03, 0.],
        vec![0.02, 9. / 110., 1., 0.04, 0.05, 0.05],
        vec![0.03, 0.04, 0.04, 1., 0.06, 0.06],
        vec![0., 0., 0., 0.1, 1., 0.07],
        vec![0., 0., 0., 0.02, 0.02, 1.],
    ]
}
fn events6(s: &Session, sc: i64, r: Vec<Vec<f64>>) {
    let sample = sample(s, sc);
    let outputs = ["X-H", "Y-H", "Z-H", "X-A", "Y-A", "Z-A"];
    for event in 0..sample.original.events() {
        let mut unmixed = vec![];
        for (suffix, x, y) in [("-H", 0.2, 0.3), ("-A", 0.25, 0.35)] {
            let rhs = ["BL1", "BL2", "BL3"]
                .into_iter()
                .map(|name| {
                    let i = sample
                        .original
                        .channels
                        .iter()
                        .position(|c| c.name == format!("{name}{suffix}"))
                        .unwrap();
                    sample.original.columns[i][event] as f64
                })
                .collect();
            let m = vec![vec![1., 0., 0.05], vec![0., 1., 0.025], vec![x, y, 1.]];
            unmixed.extend(solve(m, rhs).into_iter().map(|v| v as f32 as f64));
        }
        let expected = solve(r.clone(), unmixed);
        for (i, name) in outputs.iter().enumerate() {
            let column = sample
                .data()
                .channels
                .iter()
                .position(|c| &c.name == name)
                .unwrap();
            sample.data().require_channels(&[column]).unwrap();
            let actual = sample.data().columns[column][event] as f64;
            assert!(
                (actual - expected[i]).abs() < 3e-5 * (1. + expected[i].abs()),
                "{name} event {event}: {actual} != {}",
                expected[i]
            );
        }
    }
}

#[test]
fn residual_only_keeps_qc_refs_ids_frozen_library_and_publishes_whole_owner() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-qc-complete.ncf", dir.path());
    let metadata = native_metadata(&s);
    let config = s.spectral_specimens[0].config.clone();
    let bits = raw(&s);
    let before = s.export_project().unwrap();
    let unselected = local_states(&s)[s
        .samples
        .iter()
        .position(|x| x.id == sample(&s, 8).id)
        .unwrap()]
    .clone();
    assert_eq!(
        metadata["saved_library_sources"]["Z-H"],
        "ncf-library-101-0-Z-H"
    );
    let p = apply(&mut s, None, vec![cell("X-H", "Y-H", 0.27)]);
    assert_eq!(p["residual"]["source_changed"], false);
    assert_eq!(p["residual"]["main_changed"], false);
    assert_eq!(p["residual"]["residual_changed"], true);
    assert_eq!(native_metadata(&s), metadata);
    assert_eq!(s.spectral_specimens[0].config.sources, config.sources);
    close(local(&s, 7, "X-H", "Y-H"), 0.27);
    close(local(&s, 9, "Y-H", "X-H"), 0.12);
    assert_eq!(
        local_states(&s)[s
            .samples
            .iter()
            .position(|x| x.id == sample(&s, 8).id)
            .unwrap()],
        unselected
    );
    close(accepted(&s, 9, "X-H", "Y-H"), 0.27);
    close(accepted(&s, 9, "Z-H", "X-H"), 0.02);
    close(accepted(&s, 9, "Z-A", "Y-A"), 0.07);
    close(coefficient(&s, 9, "Z-H", "BL1-H"), 0.05);
    close(coefficient(&s, 9, "Z-A", "BL2-A"), 0.025);
    let mut expected = full_residual();
    expected[1][0] = 0.27;
    events6(&s, 9, expected.clone());
    assert_eq!(raw(&s), bits);
    history_file(&mut s, &before, dir.path());
    assert_eq!(native_metadata(&s), metadata);
    events6(&s, 9, expected);
}

#[test]
fn group_main_control_rebases_both_drafts_and_order_changes_result() {
    let dir = tempfile::tempdir().unwrap();
    let original = imported("all-dyes-publish.ncf", dir.path());
    for (which, wanted) in [(0, 0.27), (1, 8. / 70.), (2, 8. / 70.)] {
        let mut s = original.clone();
        let source = main_choice(control(&s, 8), true);
        let actions = match which {
            0 => vec![source, cell("X-H", "Y-H", 0.27)],
            1 => vec![cell("X-H", "Y-H", 0.27), source],
            _ => vec![source, cell("X-H", "Y-H", 0.27), restore("height")],
        };
        let before = s.export_project().unwrap();
        let p = apply(&mut s, None, actions);
        close(draft(&p, "X-H", "Y-H"), wanted);
        close(comparison(&p, "X-H", "Y-H"), 8. / 70.);
        close(accepted(&s, 9, "X-H", "Y-H"), wanted);
        close(local(&s, 8, "X-H", "Y-H"), wanted);
        close(coefficient(&s, 9, "X-H", "BL3-H"), 0.4);
        history_file(&mut s, &before, dir.path());
    }
}

#[test]
fn group_library_uncheck_mask_is_ordered_and_clear_can_reset_its_columns() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let unchecked = main_choice(library("X"), false);
    let (p, _) = preview(&mut s, None, vec![unchecked.clone()]);
    assert!(contains(&p, "library_readonly_sources", "X-H"));
    assert!(!contains(&p, "editable_sources", "X-H"));
    close(draft(&p, "X-H", "Y-H"), 0.);
    close(comparison(&p, "X-H", "Y-H"), 0.1);
    let (restored, _) = preview(&mut s, None, vec![unchecked.clone(), restore("height")]);
    close(draft(&restored, "X-H", "Y-H"), 0.);
    close(comparison(&restored, "X-H", "Y-H"), 0.1);
    let before = s.export_project().unwrap();
    let req = request(&s, None, vec![unchecked.clone(), cell("X-H", "Y-H", 0.3)]);
    assert!(s.dispatch("preview_native_source_dialog", req).is_err());
    assert!(s.export_project().unwrap() == before);
    let source = main_choice(control(&s, 8), true);
    let (p, _) = preview(
        &mut s,
        None,
        vec![
            unchecked,
            source,
            cell("X-H", "Y-H", 0.3),
            restore("height"),
        ],
    );
    assert!(contains(&p, "editable_sources", "X-H"));
    assert!(!contains(&p, "library_readonly_sources", "X-H"));
    close(draft(&p, "X-H", "Y-H"), 8. / 70.);
    let (p, _) = preview(
        &mut s,
        None,
        vec![main_choice(library("X"), true), clear("height")],
    );
    close(draft(&p, "X-H", "Y-H"), 0.);
    assert!(contains(&p, "library_readonly_sources", "X-H"));
}

#[test]
fn group_clear_height_resets_all_receiver_rows_including_library_but_preserves_area_columns() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-qc-complete.ncf", dir.path());
    let bits = raw(&s);
    let metadata = native_metadata(&s);
    let (opened, _) = preview(&mut s, None, vec![]);
    assert!(contains(&opened, "library_readonly_sources", "Z-H"));
    close(draft(&opened, "X-H", "X-A"), 0.03);
    close(draft(&opened, "Z-H", "X-A"), 0.04);
    let before = s.export_project().unwrap();
    let p = apply(&mut s, None, vec![clear("height")]);
    let names = p["residual"]["source_names"].as_array().unwrap();
    for source in names {
        let source = source.as_str().unwrap();
        for receiver in names {
            let receiver = receiver.as_str().unwrap();
            if source.ends_with("-H") {
                close(draft(&p, source, receiver), f64::from(source == receiver));
            } else {
                close(
                    draft(&p, source, receiver),
                    draft(&opened, source, receiver),
                );
            }
        }
    }
    close(accepted(&s, 9, "X-H", "X-A"), 0.);
    close(accepted(&s, 9, "Z-H", "X-A"), 0.);
    close(accepted(&s, 9, "X-A", "Z-H"), 0.04);
    assert_eq!(native_metadata(&s), metadata);
    assert_eq!(raw(&s), bits);
    history_file(&mut s, &before, dir.path());
}

#[test]
fn individual_permission_tracks_order_and_own_self_remains_editable_with_main_library() {
    let dir = tempfile::tempdir().unwrap();
    let initial = imported("library-inactive-self.ncf", dir.path());
    let mut s = initial.clone();
    let (opening, _) = preview(&mut s, Some(8), vec![]);
    assert!(!contains(&opening, "editable_sources", "X-H"));
    for operations in [
        vec![cell("X-H", "Y-H", 0.27)],
        vec![cell("X-H", "Y-H", 0.27), self_choice(&s, 8, control(&s, 8))],
        vec![self_choice(&s, 8, library("X")), cell("X-H", "Y-H", 0.27)],
    ] {
        let before = s.export_project().unwrap();
        let req = request(&s, Some(8), operations);
        assert!(s.dispatch("preview_native_source_dialog", req).is_err());
        assert!(s.export_project().unwrap() == before);
    }
    let actions = vec![
        self_choice(&s, 8, control(&s, 8)),
        main_choice(library("X"), true),
        cell("X-H", "Y-H", 0.27),
    ];
    let before = s.export_project().unwrap();
    let p = apply(&mut s, Some(8), actions);
    assert!(contains(&p, "editable_sources", "X-H"));
    assert_eq!(p["residual"]["self_owned"], true);
    close(local(&s, 8, "X-H", "Y-H"), 0.27);
    close(accepted(&s, 8, "X-H", "Y-H"), 0.27);
    close(accepted(&s, 9, "X-H", "Y-H"), 0.);
    close(coefficient(&s, 9, "X-H", "BL3-H"), 0.55);
    close(coefficient(&s, 8, "X-H", "BL3-H"), 0.4);
    history_file(&mut s, &before, dir.path());
}

#[test]
fn individual_self_control_rebases_restore_and_later_source_overwrites_edit() {
    let dir = tempfile::tempdir().unwrap();
    let initial = imported("library-inactive-self.ncf", dir.path());
    for which in 0..3 {
        let mut s = initial.clone();
        let mut actions = vec![self_choice(&s, 8, control(&s, 8)), cell("X-H", "Y-H", 0.27)];
        let wanted = match which {
            0 => {
                actions.push(restore("height"));
                8. / 70.
            }
            1 => {
                actions.push(self_choice(&s, 8, control(&s, 7)));
                0.1
            }
            _ => {
                actions.push(self_choice(&s, 8, library("X")));
                0.
            }
        };
        let p = apply(&mut s, Some(8), actions);
        close(draft(&p, "X-H", "Y-H"), wanted);
        close(accepted(&s, 8, "X-H", "Y-H"), wanted);
        if which < 2 {
            close(comparison(&p, "X-H", "Y-H"), wanted);
        } else {
            close(comparison(&p, "X-H", "Y-H"), 8. / 70.);
        }
    }
}

#[test]
fn individual_residual_publication_distinguishes_selected_and_unselected_own_control() {
    let dir = tempfile::tempdir().unwrap();
    let initial = imported("all-dyes-publish.ncf", dir.path());
    for selected in [false, true] {
        let mut s = initial.clone();
        own(&mut s, selected);
        let metadata = native_metadata(&s);
        let locals = local_states(&s);
        let before = s.export_project().unwrap();
        let p = apply(&mut s, Some(8), vec![cell("X-H", "Y-H", 0.27)]);
        assert_eq!(p["residual"]["source_changed"], false);
        close(local(&s, 8, "X-H", "Y-H"), 0.27);
        close(accepted(&s, 8, "X-H", "Y-H"), 0.27);
        close(accepted(&s, 7, "X-H", "Y-H"), 0.27); // SC7 self references SC8.
        close(
            accepted(&s, 9, "X-H", "Y-H"),
            if selected { 0.27 } else { 0.1 },
        );
        close(local(&s, 7, "X-H", "Y-H"), 0.1);
        for (i, donor) in s.samples.iter().enumerate() {
            if donor.id != sample(&s, 8).id {
                assert_eq!(local_states(&s)[i], locals[i]);
            }
        }
        assert_eq!(native_metadata(&s), metadata);
        history_file(&mut s, &before, dir.path());
    }
}

#[test]
fn paste_skips_invalid_and_singular_cells_without_losing_prior_successes() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    let before = s.export_project().unwrap();
    let cells = json!([
        {"source":"X-H","receiver":"Y-H","coefficient":1.},
        {"source":"Y-H","receiver":"X-H","coefficient":1.},
        {"source":"X-A","receiver":"Y-A","coefficient":0.2},
        {"source":"X-H","receiver":"X-H","coefficient":0.5},
        {"source":"X-H","receiver":"X-A","coefficient":0.7},
        {"source":"Y-H","receiver":"X-H","coefficient":1.1},
        {"source":"missing","receiver":"Y-H","coefficient":0.3},
        {"source":"Y-H","receiver":"X-H","coefficient":-0.25}
    ]);
    let p = apply(
        &mut s,
        None,
        vec![
            clear("height"),
            clear("area"),
            json!({"kind":"paste","cells":cells}),
        ],
    );
    close(draft(&p, "X-H", "Y-H"), 1.);
    close(draft(&p, "Y-H", "X-H"), -0.25);
    close(draft(&p, "X-A", "Y-A"), 0.2);
    close(draft(&p, "X-H", "X-A"), 0.);
    close(draft(&p, "X-H", "X-H"), 1.);
    let diagnostics = p["residual"]["diagnostics"].as_array().unwrap();
    for cell_index in [1, 3, 4, 5, 6] {
        assert!(
            diagnostics
                .iter()
                .any(|d| d["action_index"] == 2 && d["cell_index"] == cell_index),
            "Missing rejection for paste cell {cell_index}: {diagnostics:?}"
        );
    }
    close(accepted(&s, 9, "X-H", "Y-H"), 1.);
    close(accepted(&s, 9, "X-A", "Y-A"), 0.2);
    history_file(&mut s, &before, dir.path());
}

#[test]
fn cell_guards_reject_atomically_but_singular_setter_keeps_prior_draft() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    for invalid in [
        cell("X-H", "X-H", 0.5),
        cell("X-H", "Y-A", 0.3),
        cell("X-H", "Y-H", 1.01),
        cell("X-H", "Y-H", -1.01),
        cell("missing", "Y-H", 0.2),
    ] {
        let before = s.export_project().unwrap();
        let req = request(&s, None, vec![invalid]);
        assert!(s.dispatch("preview_native_source_dialog", req).is_err());
        assert!(s.export_project().unwrap() == before);
    }
    let (p, _) = preview(
        &mut s,
        None,
        vec![
            clear("height"),
            clear("area"),
            cell("X-H", "Y-H", 1.),
            cell("Y-H", "X-H", 1.),
        ],
    );
    close(draft(&p, "X-H", "Y-H"), 1.);
    close(draft(&p, "Y-H", "X-H"), 0.);
    assert!(p["residual"]["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .any(|d| d["action_index"] == 3));
    let (p, _) = preview(&mut s, None, vec![cell("X-H", "Y-H", -1.)]);
    close(draft(&p, "X-H", "Y-H"), -1.);
}

#[test]
fn edit_then_restore_is_scientific_noop_with_no_history_or_source_publication() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    let before = s.export_project().unwrap();
    let count = s.compensation_history.len();
    let p = apply(
        &mut s,
        None,
        vec![cell("X-H", "Y-H", 0.27), restore("height")],
    );
    close(draft(&p, "X-H", "Y-H"), 0.1);
    assert_eq!(p["residual"]["source_changed"], false);
    assert_eq!(p["residual"]["residual_changed"], false);
    assert_eq!(s.compensation_history.len(), count);
    assert!(s.export_project().unwrap() == before);
    let p = apply(&mut s, None, vec![cell("X-H", "Y-H", 0.1 + 1e-12)]);
    assert_eq!(p["residual"]["residual_changed"], false);
    assert_eq!(s.compensation_history.len(), count);
    assert!(s.export_project().unwrap() == before);
}

#[test]
fn residual_only_preserves_existing_manual_unmix_and_creates_no_new_pending() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    manual(&mut s);
    let action = self_choice(&s, 8, control(&s, 8));
    apply(&mut s, Some(8), vec![action]);
    assert!(
        sample(&s, 8)
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    let before_flags: Vec<_> = s
        .samples
        .iter()
        .map(|sample| {
            sample
                .spectral_control
                .as_ref()
                .map(|c| c.manual_unmix_required)
        })
        .collect();
    let metadata = native_metadata(&s);
    let bits = raw(&s);
    let before = s.export_project().unwrap();
    let p = apply(&mut s, Some(8), vec![cell("X-H", "Y-H", 0.27)]);
    assert_eq!(p["residual"]["source_changed"], false);
    close(accepted(&s, 8, "X-H", "Y-H"), 0.27);
    let after_flags: Vec<_> = s
        .samples
        .iter()
        .map(|sample| {
            sample
                .spectral_control
                .as_ref()
                .map(|c| c.manual_unmix_required)
        })
        .collect();
    assert_eq!(after_flags, before_flags);
    assert_eq!(native_metadata(&s), metadata);
    assert_eq!(raw(&s), bits);
    history_file(&mut s, &before, dir.path());
    let sample = sample(&s, 8);
    for output in sample
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
    {
        let i = sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == output.name)
            .unwrap();
        assert!(sample.data().require_channels(&[i]).is_err());
    }
}

#[test]
fn inverse_comparison_detects_amplified_small_cell_change_near_singular_matrix() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    // A two-source block [[1,a],[1,1]] embedded in identity has inverse entries
    // 1/(1-a). The displayed change below is below 1e-10, while its inverse
    // change is about 1e-6 relative: native ValueEquals must report a change.
    let a = 0.999999_f64;
    let proposed = a + 1e-12;
    assert!((proposed - a).abs() < 1e-10);
    let old_inverse = 1. / (1. - a);
    let next_inverse = 1. / (1. - proposed);
    assert!((next_inverse - old_inverse).abs() > 1e-10 * old_inverse.abs().max(1.));
    apply(
        &mut s,
        None,
        vec![
            clear("height"),
            clear("area"),
            cell("X-H", "Y-H", 1.),
            cell("Y-H", "X-H", a),
        ],
    );
    let count = s.compensation_history.len();
    let before = s.export_project().unwrap();
    let p = apply(&mut s, None, vec![cell("Y-H", "X-H", proposed)]);
    assert_eq!(p["residual"]["residual_changed"], true);
    assert_eq!(s.compensation_history.len(), count + 1);
    assert!((draft(&p, "Y-H", "X-H") - proposed).abs() < 1e-14);
    assert!((accepted(&s, 9, "Y-H", "X-H") - proposed).abs() < 1e-14);
    assert!(s.export_project().unwrap() != before);
    history_file(&mut s, &before, dir.path());
}

#[test]
fn latent_removed_sources_are_cleared_but_are_not_editable_grid_receivers() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    let source = main_choice(control(&s, 8), true);
    let (opened, _) = preview(&mut s, None, vec![]);
    assert!(contains(&opened, "visible_source_names", "Z-H"));
    assert!(!contains(&opened, "editable_sources", "Z-H"));
    let (changed, _) = preview(&mut s, None, vec![source.clone()]);
    assert!(!contains(&changed, "visible_source_names", "Z-H"));
    assert!(changed["residual"]["source_names"]
        .as_array()
        .unwrap()
        .contains(&json!("Z-H")));
    close(draft(&changed, "Z-H", "X-A"), 0.04);
    let before = s.export_project().unwrap();
    let invalid = request(&s, None, vec![source.clone(), cell("X-H", "Z-H", 0.2)]);
    assert!(s.dispatch("preview_native_source_dialog", invalid).is_err());
    assert!(s.export_project().unwrap() == before);
    let p = apply(&mut s, None, vec![source, clear("height")]);
    let names = p["residual"]["source_names"].as_array().unwrap();
    for receiver in names {
        let receiver = receiver.as_str().unwrap();
        close(draft(&p, "Z-H", receiver), f64::from(receiver == "Z-H"));
    }
    close(draft(&p, "Z-A", "X-A"), 0.06);
    let owner = s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap()
        .owner_residual
        .as_ref()
        .unwrap();
    let j = owner.source_names.iter().position(|n| n == "Z-H").unwrap();
    for (i, receiver) in owner.source_names.iter().enumerate() {
        close(owner.matrix[i][j], f64::from(receiver == "Z-H"));
    }
    history_file(&mut s, &before, dir.path());
}

#[test]
fn restore_is_initial_noop_but_normalizes_comparison_diagonal_after_a_real_edit() {
    use flow_core::native_owner_residual::NativeOwnerResidual;
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    // Independently author a nonsingular full owner matrix with an imported
    // nonunit diagonal. Native Restore's early equality check matters here.
    let mut matrix = full_residual();
    matrix[0][0] = 1.2;
    s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .owner_residual = Some(NativeOwnerResidual {
        source_names: ["X-H", "Y-H", "Z-H", "X-A", "Y-A", "Z-A"]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        matrix,
        full_matrix: true,
        disabled_parameters: vec![],
        hidden_parameters: vec![],
    });
    let authored = s.export_project().unwrap();
    let mut hydrated = Session::default();
    hydrated.import_project(&authored).unwrap();
    s = hydrated;
    let before = s.export_project().unwrap();
    let count = s.compensation_history.len();
    let p = apply(&mut s, None, vec![restore("height")]);
    close(draft(&p, "X-H", "X-H"), 1.2);
    assert_eq!(p["residual"]["residual_changed"], false);
    assert_eq!(s.compensation_history.len(), count);
    assert!(s.export_project().unwrap() == before);
    let p = apply(
        &mut s,
        None,
        vec![cell("X-H", "Y-H", 0.27), restore("height")],
    );
    close(draft(&p, "X-H", "X-H"), 1.);
    close(comparison(&p, "X-H", "X-H"), 1.2);
    close(draft(&p, "X-H", "Y-H"), 0.1);
    assert_eq!(p["residual"]["residual_changed"], true);
    assert_eq!(s.compensation_history.len(), count + 1);
    history_file(&mut s, &before, dir.path());
}

fn reference_identity(model: &CompensationState) -> Value {
    let mut value = serde_json::to_value(model).unwrap();
    value.as_object_mut().unwrap().remove("residual_matrix");
    value
}

#[test]
fn residual_only_preserves_manual_accepted_domain_and_updates_separate_pending_candidate() {
    let dir = tempfile::tempdir().unwrap();
    let mut baseline = imported("library-inactive-self.ncf", dir.path());
    manual(&mut baseline);
    let source_change = self_choice(&baseline, 8, library("X"));
    apply(&mut baseline, None, vec![source_change]);
    let original_accepted = sample(&baseline, 9).compensation_state.as_ref().unwrap();
    let original_pending = sample(&baseline, 9)
        .spectral_control
        .as_ref()
        .unwrap()
        .pending_model
        .as_ref()
        .unwrap();
    assert_eq!(original_accepted.source_channels.as_ref().unwrap().len(), 6);
    assert_eq!(original_pending.source_channels.as_ref().unwrap().len(), 4);
    assert!(original_accepted
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .any(|c| c.name == "Z-H"));
    assert!(!original_pending
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .any(|c| c.name == "Z-H"));
    let accepted_refs = reference_identity(original_accepted);
    let pending_refs = reference_identity(original_pending);
    let raw_bits = raw(&baseline);
    let native = native_metadata(&baseline);
    let pending_flags: Vec<_> = baseline
        .samples
        .iter()
        .map(|s| {
            s.spectral_control
                .as_ref()
                .map(|c| (c.manual_unmix_required, c.needs_update))
        })
        .collect();

    for (scope, source, receiver, value) in
        [(None, "X-H", "Y-H", 0.23), (Some(9), "Y-H", "X-H", 0.31)]
    {
        let mut s = baseline.clone();
        let before = s.export_project().unwrap();
        let p = apply(&mut s, scope, vec![cell(source, receiver, value)]);
        assert_eq!(p["residual"]["source_changed"], false);
        assert_eq!(p["residual"]["main_changed"], false);
        let target = sample(&s, 9);
        let accepted_model = target.compensation_state.as_ref().unwrap();
        let state = target.spectral_control.as_ref().unwrap();
        let pending_model = state.pending_model.as_ref().unwrap();
        let canonical = state
            .saved_assembly
            .as_ref()
            .unwrap()
            .last_model
            .as_ref()
            .unwrap();
        assert_eq!(
            reference_identity(accepted_model),
            accepted_refs,
            "Residual-only scope {scope:?} replaced the accepted reference domain"
        );
        assert_eq!(
            reference_identity(pending_model),
            pending_refs,
            "Residual-only scope {scope:?} changed pending source-reference metadata"
        );
        assert_eq!(reference_identity(canonical), pending_refs);
        close(residual(accepted_model, source, receiver), value);
        close(residual(pending_model, source, receiver), value);
        close(residual(canonical, source, receiver), value);
        assert_eq!(
            s.samples
                .iter()
                .map(|s| s
                    .spectral_control
                    .as_ref()
                    .map(|c| (c.manual_unmix_required, c.needs_update)))
                .collect::<Vec<_>>(),
            pending_flags
        );
        assert_eq!(native_metadata(&s), native);
        assert_eq!(raw(&s), raw_bits);
        // SC9's six-source accepted spectrum is still the original known
        // square basis. Only the named residual coefficient changes.
        let mut expected = full_residual();
        if scope.is_none() {
            expected[1][0] = value;
        } else {
            expected[0][1] = value;
        }
        events6(&s, 9, expected.clone());
        history_file(&mut s, &before, dir.path());
        let target = sample(&s, 9);
        assert_eq!(
            reference_identity(target.compensation_state.as_ref().unwrap()),
            accepted_refs
        );
        assert_eq!(
            reference_identity(
                target
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .pending_model
                    .as_ref()
                    .unwrap()
            ),
            pending_refs
        );
        close(
            residual(
                target
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .pending_model
                    .as_ref()
                    .unwrap(),
                source,
                receiver,
            ),
            value,
        );
        assert_eq!(raw(&s), raw_bits);
        events6(&s, 9, expected);
    }
}
