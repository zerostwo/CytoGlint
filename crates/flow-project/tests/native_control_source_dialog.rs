//! Synthetic numerical tests of the bounded individual acquired-control dialog.
//! Static evidence is not a Windows-runtime parity claim.
use flow_core::{
    compensation::CompensationState,
    ncf_saved_state::SavedField,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

fn imported(name: &str, directory: &Path) -> Session {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral")
        .join(name);
    let path = directory.join("initial.flowforge");
    ncf_workspace::import_live_spectral(&fixture, &path).unwrap();
    Project::open(&path, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn by_sc(s: &Session, id: i64) -> &Sample {
    s.samples
        .iter()
        .find(|sample| {
            serde_json::from_str::<Value>(&sample.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == id
        })
        .unwrap()
}
fn raw(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn req(s: &Session, target: i64, actions: Value) -> Value {
    json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,
        "scope":{"kind":"control","sample_id":by_sc(s,target).id},"actions":actions})
}
fn self_action(s: &Session, target: i64, selection: Value) -> Value {
    json!({"kind":"self","sample_id":by_sc(s,target).id,"selection":selection})
}
fn control(s: &Session, id: i64) -> Value {
    json!({"kind":"control","sample_id":by_sc(s,id).id})
}
fn library() -> Value {
    json!({"kind":"library","setup_id":"ncf-library-101-0-X-H"})
}
fn reviewed(s: &mut Session, request: Value) -> (Value, Value) {
    let before = s.export_project().unwrap();
    let bits = raw(s);
    let preview = s
        .dispatch("preview_native_source_dialog", request.clone())
        .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(raw(s), bits);
    assert_eq!(preview["scope"], request["scope"]);
    let mut apply = request;
    apply["base"] = preview["base"].clone();
    (preview, apply)
}
fn close(a: f64, b: f64) {
    assert!(a.is_finite() && (a - b).abs() < 1e-10, "{a} != {b}");
}
fn named_residual(model: &CompensationState, source: &str, target: &str) -> f64 {
    let names = model.source_channels.as_ref().unwrap();
    let j = names.iter().position(|c| c.name == source).unwrap();
    let i = names.iter().position(|c| c.name == target).unwrap();
    model.residual_matrix.as_ref().unwrap()[i][j]
}
fn residual(s: &Session, sc: i64, source: &str, target: &str) -> f64 {
    named_residual(
        by_sc(s, sc).compensation_state.as_ref().unwrap(),
        source,
        target,
    )
}
fn coefficient(s: &Session, sc: i64, source: &str, detector: &str) -> f64 {
    let sample = by_sc(s, sc);
    let model = sample.compensation_state.as_ref().unwrap();
    let j = model
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .position(|c| c.name == source)
        .unwrap();
    let i = model
        .channels
        .iter()
        .position(|i| sample.original.channels[*i].name == detector)
        .unwrap();
    model.matrix[i][j]
}
fn draft_residual(preview: &Value, matrix: &str, source: &str, target: &str) -> f64 {
    let draft = &preview["target_residual"];
    let axes = if matrix == "comparison_matrix" {
        "comparison_source_names"
    } else {
        "source_names"
    };
    let names = draft[axes].as_array().unwrap();
    let j = names.iter().position(|n| n == source).unwrap();
    let i = names.iter().position(|n| n == target).unwrap();
    draft[matrix][i][j].as_f64().unwrap()
}
fn donor_states(s: &Session) -> Vec<Value> {
    s.samples.iter().map(|sample| json!({"id":sample.id,"local":sample.spectral_control.as_ref().and_then(|c|c.source_model.as_ref()),
        "columns":sample.spectral_control.as_ref().map(|c|&c.residual_columns)})).collect()
}
fn quick(s: &mut Session, sc: i64, source: &str, target: &str, percent: f64) {
    let sample = by_sc(s, sc);
    let id = sample.id.clone();
    let source = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == source)
        .unwrap();
    let target = sample
        .data()
        .channels
        .iter()
        .position(|c| c.name == target)
        .unwrap();
    s.dispatch("select_sample", json!({"id":id})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":source,"target":target,"percent":percent}),
    )
    .unwrap();
}
fn manual(s: &mut Session) {
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(s.spectral_specimens[0].id);
    for m in cfg["members"].as_array_mut().unwrap() {
        m["auto_update"] = json!(false);
    }
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
}
fn history_and_file(s: &mut Session, before: &str, directory: &Path) {
    let after = s.export_project().unwrap();
    let bits = raw(s);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert!(
        s.export_project().unwrap() == before,
        "Undo changed the accepted project snapshot"
    );
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert!(
        s.export_project().unwrap() == after,
        "Redo changed the accepted project snapshot; SC8 Y-H -> X-H is {}",
        residual(s, 8, "Y-H", "X-H")
    );
    let path = directory.join("individual.flowforge");
    WorkspaceFiles::default().save(s, &path).unwrap();
    let mut readback = Session::default();
    WorkspaceFiles::default()
        .open(&mut readback, &path)
        .unwrap();
    assert!(
        readback.export_project().unwrap() == after,
        "Native reopen changed the accepted project snapshot; SC8 Y-H -> X-H is {}",
        residual(&readback, 8, "Y-H", "X-H")
    );
    assert_eq!(raw(&readback), bits);
    *s = readback;
}

// Independent four-variable Gaussian elimination; no production matrix or
// spectral solver is used to calculate the expected events.
#[allow(clippy::needless_range_loop)] // Explicit row/column indices keep the independent elimination oracle auditable.
fn solve(mut a: [[f64; 4]; 4], mut b: [f64; 4]) -> [f64; 4] {
    for k in 0..4 {
        let p = (k..4)
            .max_by(|&i, &j| a[i][k].abs().total_cmp(&a[j][k].abs()))
            .unwrap();
        a.swap(k, p);
        b.swap(k, p);
        let d = a[k][k];
        assert!(d.abs() > 1e-12);
        for j in k..4 {
            a[k][j] /= d;
        }
        b[k] /= d;
        for i in 0..4 {
            if i != k {
                let v = a[i][k];
                for j in k..4 {
                    a[i][j] -= v * a[k][j];
                }
                b[i] -= v * b[k];
            }
        }
    }
    b
}
fn event_oracle(s: &Session, sc: i64, xh: f64, xa: f64, own_residual: Option<f64>) {
    let sample = by_sc(s, sc);
    let names = ["X-H", "Y-H", "X-A", "Y-A"];
    let columns = names.map(|n| {
        sample
            .data()
            .channels
            .iter()
            .position(|c| c.name == n)
            .unwrap()
    });
    // Fixture Y donor SC9 has these explicit full-matrix columns. Only the
    // selected X donor's own two columns change; library X is identity.
    let (r, cross) = own_residual.map_or((0., 0.), |r| (r, 0.03));
    let matrix = [
        [1., 0.12, 0., 0.],
        [r, 1., 0., 0.03],
        [cross, 0.04, 1., 0.06],
        [0., 0., r, 1.],
    ];
    for event in 0..sample.original.events() {
        let mut unmixed = [0.; 4];
        for (offset, suffix, x, y) in [(0, "-H", xh, 0.3), (2, "-A", xa, 0.35)] {
            let values: [f64; 3] = ["BL1", "BL2", "BL3"].map(|name| {
                let index = sample
                    .original
                    .channels
                    .iter()
                    .position(|c| c.name == format!("{name}{suffix}"))
                    .unwrap();
                sample.original.columns[index][event] as f64
            });
            // [1,0,x] and [0,1,y] are the independently authored reference
            // vectors. The rectangular unweighted normal equations are 2x2.
            let aa = 1. + x * x;
            let bb = 1. + y * y;
            let ab = x * y;
            let det = aa * bb - ab * ab;
            let ux = values[0] + x * values[2];
            let uy = values[1] + y * values[2];
            unmixed[offset] = ((bb * ux - ab * uy) / det) as f32 as f64;
            unmixed[offset + 1] = ((aa * uy - ab * ux) / det) as f32 as f64;
        }
        let expected = solve(matrix, unmixed);
        for (i, &column) in columns.iter().enumerate() {
            sample.data().require_channels(&[column]).unwrap();
            let actual = sample.data().columns[column][event] as f64;
            assert!(
                (actual - expected[i]).abs() < 3e-5 * (1. + expected[i].abs()),
                "SC{sc} {} event {event}: {actual} != {}",
                names[i],
                expected[i]
            );
        }
    }
}

#[test]
fn library_and_other_control_self_preserve_raw_donors_and_survive_native_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let bits = raw(&s);
    let donors = donor_states(&s);
    let nonsubscriber = by_sc(&s, 13).compensation_state.clone();
    let before = s.export_project().unwrap();
    let request = req(&s, 8, json!([self_action(&s, 8, library())]));
    let (preview, apply) = reviewed(&mut s, request);
    assert_eq!(preview["target_residual"]["self_owned"], false);
    assert_eq!(preview["target_residual"]["main_changed"], false);
    close(draft_residual(&preview, "matrix", "X-H", "Y-H"), 0.);
    close(
        draft_residual(&preview, "comparison_matrix", "X-H", "Y-H"),
        0.1,
    );
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    assert_eq!(donor_states(&s), donors);
    assert_eq!(by_sc(&s, 13).compensation_state, nonsubscriber);
    close(coefficient(&s, 8, "X-H", "BL3-H"), 0.55);
    close(coefficient(&s, 8, "X-A", "BL3-A"), 0.6);
    close(residual(&s, 8, "X-H", "Y-H"), 0.);
    close(residual(&s, 8, "X-A", "Y-A"), 0.);
    close(
        named_residual(
            by_sc(&s, 8)
                .spectral_control
                .as_ref()
                .unwrap()
                .source_model
                .as_ref()
                .unwrap(),
            "X-H",
            "Y-H",
        ),
        8. / 70.,
    );
    event_oracle(&s, 8, 0.55, 0.6, None);
    // Individual self-only still rebuilds the GROUP from source authorities.
    close(residual(&s, 9, "X-H", "Y-H"), 0.1);
    assert_eq!(raw(&s), bits);
    history_and_file(&mut s, &before, dir.path());
    event_oracle(&s, 8, 0.55, 0.6, None);

    let before = s.export_project().unwrap();
    let request = req(&s, 8, json!([self_action(&s, 8, control(&s, 7))]));
    let (_, apply) = reviewed(&mut s, request);
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    assert_eq!(donor_states(&s), donors);
    assert_eq!(by_sc(&s, 13).compensation_state, nonsubscriber);
    close(coefficient(&s, 8, "X-H", "BL3-H"), 0.2);
    close(coefficient(&s, 8, "X-A", "BL3-A"), 0.25);
    close(residual(&s, 8, "X-H", "Y-H"), 0.1);
    close(residual(&s, 8, "X-H", "X-A"), 0.03);
    event_oracle(&s, 8, 0.2, 0.25, Some(0.1));
    history_and_file(&mut s, &before, dir.path());
    assert_eq!(raw(&s), bits);
}

#[test]
fn own_self_uses_raw_owned_columns_and_does_not_write_other_donors() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let donors = donor_states(&s);
    let bits = raw(&s);
    let before = s.export_project().unwrap();
    // SC8 initially displays SC7's residual 0.1, while its own raw donor is 8/70.
    close(residual(&s, 8, "X-H", "Y-H"), 0.1);
    let request = req(&s, 8, json!([self_action(&s, 8, control(&s, 8))]));
    let (preview, apply) = reviewed(&mut s, request);
    assert_eq!(preview["target_residual"]["self_owned"], true);
    for matrix in ["matrix", "comparison_matrix"] {
        close(draft_residual(&preview, matrix, "X-H", "Y-H"), 8. / 70.);
        close(draft_residual(&preview, matrix, "X-A", "Y-A"), 8. / 70.);
    }
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    for (i, sample) in s.samples.iter().enumerate() {
        if sample.id != by_sc(&s, 8).id {
            assert_eq!(donor_states(&s)[i], donors[i]);
        }
    }
    close(residual(&s, 8, "X-H", "Y-H"), 8. / 70.);
    close(residual(&s, 8, "X-A", "Y-A"), 8. / 70.);
    close(coefficient(&s, 8, "X-H", "BL3-H"), 0.4);
    close(coefficient(&s, 8, "X-A", "BL3-A"), 0.45);
    event_oracle(&s, 8, 0.4, 0.45, Some(8. / 70.));
    history_and_file(&mut s, &before, dir.path());
    assert_eq!(raw(&s), bits);
}

#[test]
fn individual_main_does_not_copy_group_draft_and_final_sync_resets_library_columns() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let donors = donor_states(&s);
    let bits = raw(&s);
    let before = s.export_project().unwrap();
    let request = req(
        &s,
        8,
        json!([{"kind":"main","selection":library(),"checked":true}]),
    );
    let (preview, apply) = reviewed(&mut s, request);
    assert_eq!(preview["target_residual"]["main_changed"], true);
    let draft = &preview["target_residual"];
    let names = draft["source_names"].as_array().unwrap();
    let x = names.iter().position(|n| n == "X-H").unwrap();
    let y = names.iter().position(|n| n == "Y-H").unwrap();
    close(draft["matrix"][y][x].as_f64().unwrap(), 0.1);
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    assert_eq!(donor_states(&s), donors);
    close(coefficient(&s, 9, "X-H", "BL3-H"), 0.55);
    close(residual(&s, 9, "X-H", "Y-H"), 0.);
    close(residual(&s, 9, "X-A", "Y-A"), 0.);
    // Target's self donor SC7 remains distinct from the owner's library choice.
    close(coefficient(&s, 8, "X-H", "BL3-H"), 0.2);
    close(residual(&s, 8, "X-H", "Y-H"), 0.1);
    history_and_file(&mut s, &before, dir.path());
    assert_eq!(raw(&s), bits);
}

#[test]
fn main_roundtrip_retains_sticky_sync_without_false_manual_self_change() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    manual(&mut s);
    let donors = donor_states(&s);
    let request = req(
        &s,
        8,
        json!([
            {"kind":"main","selection":control(&s,7),"checked":false},
            {"kind":"main","selection":control(&s,7),"checked":true}
        ]),
    );
    let (preview, apply) = reviewed(&mut s, request);
    assert_eq!(preview["target_residual"]["main_changed"], true);
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    assert_eq!(donor_states(&s), donors);
    for sc in [7, 8, 9] {
        assert!(
            !by_sc(&s, sc)
                .spectral_control
                .as_ref()
                .unwrap()
                .manual_unmix_required
        );
    }
    close(residual(&s, 9, "X-H", "Y-H"), 0.1);
}

#[test]
fn manual_self_library_keeps_raw_available_but_derived_unavailable_after_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    manual(&mut s);
    let donors = donor_states(&s);
    let bits = raw(&s);
    let before = s.export_project().unwrap();
    let request = req(&s, 8, json!([self_action(&s, 8, library())]));
    let (preview, apply) = reviewed(&mut s, request);
    assert!(preview["manual_pending"]
        .as_array()
        .unwrap()
        .contains(&json!(by_sc(&s, 8).id)));
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    history_and_file(&mut s, &before, dir.path());
    assert_eq!(donor_states(&s), donors);
    assert_eq!(raw(&s), bits);
    let sample = by_sc(&s, 8);
    assert!(
        sample
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    close(residual(&s, 8, "X-H", "Y-H"), 0.);
    for i in 0..sample.original.channels.len() {
        sample.data().require_channels(&[i]).unwrap();
    }
    for i in sample.original.channels.len()..sample.data().channels.len() {
        assert!(sample.data().require_channels(&[i]).is_err());
        assert!(sample.data().columns[i].is_empty());
    }
}

#[test]
fn individual_scope_and_stale_accepted_models_reject_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    for actions in [
        json!([{"kind":"main","selection":control(&s,9),"checked":false}]),
        json!([self_action(&s, 7, library())]),
    ] {
        let before = s.export_project().unwrap();
        let request = req(&s, 8, actions);
        assert!(s
            .dispatch("preview_native_source_dialog", request.clone())
            .is_err());
        assert!(s.dispatch("apply_native_source_dialog", request).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    let request = req(&s, 8, json!([self_action(&s, 8, library())]));
    let (_, apply) = reviewed(&mut s, request.clone());
    for scope in [
        json!({"kind":"specimen"}),
        json!({"kind":"control","sample_id":by_sc(&s,7).id}),
    ] {
        let mut wrong = apply.clone();
        wrong["scope"] = scope;
        let before = s.export_project().unwrap();
        assert!(s.dispatch("apply_native_source_dialog", wrong).is_err());
        assert_eq!(s.export_project().unwrap(), before);
    }
    let mut substituted = apply.clone();
    substituted["actions"] = json!([self_action(&s, 8, control(&s, 8))]);
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch("apply_native_source_dialog", substituted)
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let mut wrong = apply.clone();
    wrong["allow_different_control_gains"] = json!(false);
    let before = s.export_project().unwrap();
    assert!(s.dispatch("apply_native_source_dialog", wrong).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    quick(&mut s, 8, "X-H", "Y-H", 22.);
    assert_eq!(
        serde_json::to_value(&s.spectral_specimens[0].config).unwrap(),
        request["expected_config"],
        "The stale rejection must cover sample matrices even without a config change"
    );
    let before = s.export_project().unwrap();
    assert!(s.dispatch("apply_native_source_dialog", apply).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}

fn authored_individual_qc(mut s: Session) -> Session {
    // This is explicit synthetic acquisition metadata, not a claim about the
    // fixture's original instrument QC. Source archives remain immutable.
    let first = by_sc(&s, 7).id.clone();
    let edited = by_sc(&s, 8).id.clone();
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    let height: BTreeMap<String, f64> = [("BL1-H", 8.), ("BL2-H", 9.), ("BL3-H", 10.)]
        .into_iter()
        .map(|(n, v)| (n.into(), v))
        .collect();
    let area: BTreeMap<String, f64> = [("BL1-A", 10.), ("BL2-A", 9.), ("BL3-A", 8.)]
        .into_iter()
        .map(|(n, v)| (n.into(), v))
        .collect();
    assert!(native
        .rebuild
        .as_ref()
        .unwrap()
        .first_acquired
        .gains
        .height_qc
        .is_none());
    for target in [
        native.recipients.get_mut(&edited).unwrap(),
        native
            .rebuild
            .as_mut()
            .unwrap()
            .acquired_recipients
            .get_mut(&edited)
            .unwrap(),
    ] {
        target.gains.height_qc = Some(height.clone());
        target.gains.area_qc = Some(area.clone());
    }
    let refs = native.sources.get_mut(&first).unwrap();
    for (pulse, suffix) in [(&mut refs.height, "-H"), (&mut refs.area, "-A")] {
        let pulse = pulse.as_mut().unwrap();
        pulse.channel_parameter_qc_gain_coefficients = SavedField::Decoded {
            value: ["BL1", "BL2", "BL3"]
                .into_iter()
                .map(|n| (format!("{n}{suffix}"), 1.))
                .collect(),
        };
        for row in &mut pulse.spectra {
            row.calibration.use_qc_gain_coefficients = SavedField::Decoded { value: true };
        }
    }
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    reopened
}

#[test]
fn individual_opening_uses_edited_own_qc_before_distinct_final_common_qc_selection() {
    let dir = tempfile::tempdir().unwrap();
    let initial = authored_individual_qc(imported("library-qc-complete.ncf", dir.path()));
    let bits = raw(&initial);
    for (allow, height, area, xh, xa) in [
        (
            true,
            json!({"BL1-H":8.,"BL2-H":9.,"BL3-H":10.}),
            json!({"BL1-A":10.,"BL2-A":9.,"BL3-A":8.}),
            0.25,
            0.2,
        ),
        (
            false,
            json!({"BL1-H":2.,"BL2-H":3.,"BL3-H":4.}),
            json!({"BL1-A":4.,"BL2-A":3.,"BL3-A":2.}),
            0.4,
            0.125,
        ),
    ] {
        let mut s = initial.clone();
        let before = s.export_project().unwrap();
        let mut request = req(
            &s,
            8,
            json!([
                {"kind":"main","selection":control(&s,7),"checked":false},
                {"kind":"main","selection":control(&s,7),"checked":true}
            ]),
        );
        request["allow_different_control_gains"] = json!(allow);
        let (preview, apply) = reviewed(&mut s, request);
        assert_eq!(
            preview["config"]["native_projection"]["common"]["gains"]["height_qc"],
            height
        );
        assert_eq!(
            preview["config"]["native_projection"]["common"]["gains"]["area_qc"],
            area
        );
        s.dispatch("apply_native_source_dialog", apply).unwrap();
        // SC9 consumes common context. Raw X [1,0,.2] / [1,0,.25] at
        // source QC1 scales by destination QC and normalizes at BL1.
        close(coefficient(&s, 9, "X-H", "BL3-H"), xh);
        close(coefficient(&s, 9, "X-A", "BL3-A"), xa);
        assert_eq!(raw(&s), bits);
        history_and_file(&mut s, &before, dir.path());
        close(coefficient(&s, 9, "X-H", "BL3-H"), xh);
        close(coefficient(&s, 9, "X-A", "BL3-A"), xa);
    }
}

#[test]
fn target_acquisition_gain_is_distinct_from_common_gain_for_self_reference_events() {
    let dir = tempfile::tempdir().unwrap();
    let initial = imported("source-order-calibration.ncf", dir.path());
    let bits = raw(&initial);
    // Fixture SC8 acquired BL1 at 200; first-control/common BL1 is 100.
    // SC7's raw X-H [.1 at edited BL1 normalization] and X-A [.125] are
    // therefore half its common-frame third-detector values .2 and .25.
    for (donor, xh, xa, r) in [(7, 0.1, 0.125, 0.1), (8, 0.4, 0.45, 8. / 70.)] {
        let mut s = initial.clone();
        let before = s.export_project().unwrap();
        let request = req(&s, 8, json!([self_action(&s, 8, control(&s, donor))]));
        let (_, apply) = reviewed(&mut s, request);
        s.dispatch("apply_native_source_dialog", apply).unwrap();
        close(coefficient(&s, 8, "X-H", "BL3-H"), xh);
        close(coefficient(&s, 8, "X-A", "BL3-A"), xa);
        close(coefficient(&s, 9, "X-H", "BL3-H"), 0.2);
        close(coefficient(&s, 9, "X-A", "BL3-A"), 0.25);
        event_oracle(&s, 8, xh, xa, Some(r));
        assert_eq!(raw(&s), bits);
        history_and_file(&mut s, &before, dir.path());
        event_oracle(&s, 8, xh, xa, Some(r));
    }
}

#[test]
fn manual_individual_accepted_nonown_draft_survives_distinct_last_assembly_and_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    manual(&mut s);
    let target = by_sc(&s, 8).id.clone();
    // Author an already accepted sample-only Y column. This is deliberately
    // distinct from the raw Y donor and the last assembled owner column (.12).
    let sample = s
        .samples
        .iter_mut()
        .find(|sample| sample.id == target)
        .unwrap();
    let model = sample.compensation_state.as_mut().unwrap();
    let names = model.source_channels.as_ref().unwrap();
    let i = names.iter().position(|n| n.name == "X-H").unwrap();
    let j = names.iter().position(|n| n.name == "Y-H").unwrap();
    model.residual_matrix.as_mut().unwrap()[i][j] = 0.37;
    // Hydrate the authored accepted model so working event columns and undo's
    // recomputation share the same valid starting state.
    let authored = s.export_project().unwrap();
    let mut hydrated = Session::default();
    hydrated.import_project(&authored).unwrap();
    s = hydrated;
    close(residual(&s, 8, "Y-H", "X-H"), 0.37);
    let before = s.export_project().unwrap();
    let donors = donor_states(&s);
    let bits = raw(&s);
    let request = req(&s, 8, json!([self_action(&s, 8, library())]));
    let (preview, apply) = reviewed(&mut s, request);
    close(draft_residual(&preview, "matrix", "Y-H", "X-H"), 0.37);
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    close(residual(&s, 8, "Y-H", "X-H"), 0.37);
    close(residual(&s, 9, "Y-H", "X-H"), 0.12);
    let state = by_sc(&s, 8).spectral_control.as_ref().unwrap();
    assert!(state.manual_unmix_required);
    close(
        named_residual(
            state
                .saved_assembly
                .as_ref()
                .unwrap()
                .last_model
                .as_ref()
                .unwrap(),
            "Y-H",
            "X-H",
        ),
        0.12,
    );
    assert_eq!(donor_states(&s), donors);
    assert_eq!(raw(&s), bits);
    history_and_file(&mut s, &before, dir.path());
    close(residual(&s, 8, "Y-H", "X-H"), 0.37);
    assert!(
        by_sc(&s, 8)
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    // Reopening is hydration. An explicit refresh is different: it computes the
    // current assembly, drops the independent stale draft and releases unmixing.
    let mut refreshed = s.clone();
    let group = refreshed.spectral_specimens[0].id.clone();
    refreshed
        .dispatch("refresh_spectral_specimen", json!({"id":group}))
        .unwrap();
    close(residual(&refreshed, 8, "Y-H", "X-H"), 0.12);
    assert!(
        !by_sc(&refreshed, 8)
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    let sample = by_sc(&refreshed, 8);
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
            .position(|channel| channel.name == output.name)
            .unwrap();
        sample.data().require_channels(&[i]).unwrap();
    }

    event_oracle(&refreshed, 8, 0.55, 0.6, None);

    // A fresh GROUP source Apply must re-publish its canonical owner even when
    // the selection and last assembled model are unchanged. Its cached state
    // must not preserve the prior individual .37 override. Pending stays set.
    let mut request = req(
        &s,
        8,
        json!([
            self_action(&s, 8, control(&s, 7)),
            self_action(&s, 8, library())
        ]),
    );
    request["scope"] = json!({"kind":"specimen"});
    let (_, apply) = reviewed(&mut s, request);
    s.dispatch("apply_native_source_dialog", apply).unwrap();
    close(residual(&s, 8, "Y-H", "X-H"), 0.12);
    assert!(
        by_sc(&s, 8)
            .spectral_control
            .as_ref()
            .unwrap()
            .manual_unmix_required
    );
    assert_eq!(raw(&s), bits);
}

#[test]
fn individual_open_rejects_unadmitted_target_states_without_mutation() {
    use flow_core::{
        compensation::{BackgroundAddback, SpectralBackground},
        spectral_specimen::MemberAssembly,
    };
    let dir = tempfile::tempdir().unwrap();
    let baseline = imported("library-inactive-self.ncf", dir.path());
    for case in [
        "no_events",
        "local_only",
        "no_accepted",
        "no_local",
        "accepted_background",
        "local_background",
        "native_af",
        "native_role",
    ] {
        let mut s = baseline.clone();
        let id = by_sc(&s, 8).id.clone();
        let sample = s.samples.iter_mut().find(|sample| sample.id == id).unwrap();
        match case {
            "no_events" => sample.original.columns.iter_mut().for_each(Vec::clear),
            "no_accepted" => sample.compensation_state = None,
            "no_local" => sample.spectral_control.as_mut().unwrap().source_model = None,
            "accepted_background" | "local_background" => {
                let model = if case == "accepted_background" {
                    sample.compensation_state.as_mut().unwrap()
                } else {
                    sample
                        .spectral_control
                        .as_mut()
                        .unwrap()
                        .source_model
                        .as_mut()
                        .unwrap()
                };
                model.spectral_background = Some(SpectralBackground {
                    detector_values: vec![0.5; model.channels.len()],
                    addback: BackgroundAddback::Explicit {
                        values: vec![0.; model.source_channels.as_ref().unwrap().len()],
                    },
                });
                model.validate(sample.original.channels.len()).unwrap();
            }
            "local_only" => {
                s.spectral_specimens[0]
                    .config
                    .members
                    .iter_mut()
                    .find(|member| member.sample_id == id)
                    .unwrap()
                    .assembly = MemberAssembly::LocalOnly
            }
            "native_role" => {
                for source in &mut s.spectral_specimens[0].config.sources {
                    if source.source_name == "X-H" || source.source_name == "X-A" {
                        source.role = flow_core::spectral_specimen::SourceRole::Af;
                    }
                }
            }
            "native_af" => {
                let refs = s.spectral_specimens[0]
                    .config
                    .native_projection
                    .as_mut()
                    .unwrap()
                    .sources
                    .get_mut(&id)
                    .unwrap();
                refs.height.as_mut().unwrap().spectra[0].auto_fluorescence = Some(true);
            }
            _ => unreachable!(),
        }
        let before = s.export_project().unwrap();
        let request = req(&s, 8, json!([]));
        let result = s.dispatch("preview_native_source_dialog", request);
        assert!(
            result.is_err(),
            "Individual opening admitted unsupported {case}"
        );
        assert_eq!(
            s.export_project().unwrap(),
            before,
            "Rejected {case} mutated session"
        );
    }
    let mut s = baseline;
    let before = s.export_project().unwrap();
    let request = req(&s, 13, json!([]));
    assert!(s.dispatch("preview_native_source_dialog", request).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
