//! Independent calibration oracles for onward copies of frozen spectral setups.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn channel(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 10000.,
    }
}
fn calibration(g: [f64; 3]) -> Value {
    json!({"instrument_type":"test-instrument","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D0":g[0],"D1":g[1],"D2":g[2]}})
}
fn dataset(name: &str, order: [usize; 3]) -> Dataset {
    let values = [81., 104., 20.];
    Dataset {
        name: name.into(),
        channels: order.iter().map(|i| channel(&format!("D{i}"))).collect(),
        columns: order.iter().map(|i| vec![values[*i], -0.0]).collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|p| p.id == id).unwrap()
}
fn palette(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id)).unwrap()["compensation_palette"].clone()
}
fn option(s: &Session, id: &str, setup: &str) -> Value {
    palette(s, id)["frozen"]["sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "A")
        .unwrap()["options"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["origin"]["setup_id"] == setup)
        .unwrap()
        .clone()
}
fn apply(s: &mut Session, id: &str, owner: &str, choice: Option<&str>) {
    let choices = choice
        .map(|id| json!([{"source_name":"A","option_id":id}]))
        .unwrap_or(json!([]));
    call(
        s,
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":owner,"disabled_sources":[],"selections":choices}),
    );
}
fn reopen(s: &Session) -> Session {
    let mut r = Session::default();
    r.import_project(&s.export_project().unwrap()).unwrap();
    r
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 3e-5, "actual {a}, expected {b}");
}
fn background(id: &str, title: &str, material: &str, values: [f64; 3], gains: [f64; 3]) -> Value {
    json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":title,"role":"unstained","material":material,"detectors":["D0","D1","D2"],"spectra":[],"background":values,"calibration":calibration(gains)}})
}
struct Fixture {
    s: Session,
    target: String,
    group: String,
}
fn setup() -> Fixture {
    let mut s = Session::default();
    let mut donors = vec![];
    for (name, vector) in [("A", [1., 0.2, 0.1]), ("B", [0.1, 1., 0.2])] {
        s.add_dataset(dataset(name, [0, 1, 2])).unwrap();
        let id = s.active_id.clone().unwrap();
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1,2],"matrix":vector.map(|v|vec![v]),"method":"ls","source_channels":[channel(name)]}),
        );
        donors.push(id);
    }
    s.add_dataset(dataset("Reordered recipient", [2, 0, 1]))
        .unwrap();
    let target = s.active_id.clone().unwrap();
    let alt = json!({"setup_id":"alternate","entry":{"id":"alternate","revision":1,"title":"Fixed D2 alternate","role":"dye","material":"cells","detectors":["D2","D0","D1"],"spectra":[{"source":channel("A"),"values":[0.25,1.,0.5],"normalization":"fixed","normalization_detector":"D2"}],"calibration":calibration([100.,100.,100.])}});
    let mut invalid = alt.clone();
    invalid["setup_id"] = json!("incompatible");
    invalid["entry"]["id"] = json!("incompatible");
    invalid["entry"]["calibration"]["laser_powers"]["blue"] = json!(99.);
    let cfg = json!({"residual_sparse_publication":false,"name":"Calibrated frozen panel","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":donors[0],"role":"dye"},{"source_name":"B","donor_id":donors[1],"role":"dye"}],"members":[{"sample_id":donors[0],"own_sources":["A"],"background_policy":"none"},{"sample_id":donors[1],"own_sources":["B"],"background_policy":"none"},{"sample_id":target,"own_sources":[],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"ls"},"target_calibration":calibration([400.,100.,200.]),"calibration_workflow":{"samples":{donors[0].clone():calibration([100.,100.,100.]),donors[1].clone():calibration([100.,100.,100.]),target.clone():calibration([100.,400.,200.])},"qc_sources":{},"qc_backgrounds":[]},"local_library":[alt,invalid,background("cells","Cells","cells",[1.,2.,3.],[50.,100.,200.]),background("beads","Beads","beads",[2.,1.,4.],[100.,200.,100.])]});
    call(&mut s, "configure_spectral_specimen", cfg);
    let group = s.spectral_specimens[0].id.clone();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":"all"}),
    );
    Fixture { s, target, group }
}
fn model(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id).compensation_state.as_ref().unwrap()).unwrap()
}
fn add_target(s: &mut Session, name: &str) -> String {
    s.add_dataset(dataset(name, [1, 2, 0])).unwrap();
    s.active_id.clone().unwrap()
}
fn copy(
    s: &mut Session,
    source: &str,
    target: &str,
    scope: &str,
    cal: Option<Value>,
) -> Result<Value, String> {
    let mut request = json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":scope});
    if let Some(cal) = cal {
        request["target_calibrations"] = json!({target:cal});
    }
    s.dispatch("share_compensation", request)
}
fn set_residual(s: &mut Session, id: &str, ab: f64, ba: f64) {
    call(s, "select_sample", json!({"id":id}));
    let mut m = model(s, id);
    m["residual_matrix"] = json!([[1., ab], [ba, 1.]]);
    call(s, "compensate", m);
}
fn assert_raw(s: &Session, id: &str, expected: &Dataset) {
    assert_eq!(sample(s, id).original.channels, expected.channels);
    assert_eq!(
        sample(s, id)
            .original
            .columns
            .iter()
            .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
            .collect::<Vec<_>>(),
        expected
            .columns
            .iter()
            .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
            .collect::<Vec<_>>()
    );
}
fn check_solve(
    s: &Session,
    id: &str,
    a: [f64; 3],
    b: [f64; 3],
    bg: [f64; 3],
    normalization: [usize; 2],
    residual: [f64; 2],
) {
    let t = sample(s, id);
    let m = t.compensation_state.as_ref().unwrap();
    assert_eq!(m.method, "ls");
    for (i, row) in m.matrix.iter().enumerate() {
        close(row[0], a[i]);
        close(row[1], b[i]);
    }
    let actual = m.spectral_background.as_ref().unwrap();
    for (x, y) in actual.detector_values.iter().zip(bg) {
        close(*x, y);
    }
    let y = [81. - bg[0], 104. - bg[1], 20. - bg[2]];
    let dot = |a: [f64; 3], b: [f64; 3]| a.into_iter().zip(b).map(|(x, y)| x * y).sum::<f64>();
    let (aa, ab, bb, ay, by) = (dot(a, a), dot(a, b), dot(b, b), dot(a, y), dot(b, y));
    let determinant = aa * bb - ab * ab;
    let u = ((ay * bb - by * ab) / determinant + bg[normalization[0]]) as f32 as f64;
    let v = ((by * aa - ay * ab) / determinant + bg[normalization[1]]) as f32 as f64;
    let [rab, rba] = residual;
    for (name, want) in [
        ("A", (u - rab * v) / (1. - rab * rba)),
        ("B", (v - rba * u) / (1. - rab * rba)),
    ] {
        let c = t
            .data()
            .channels
            .iter()
            .position(|c| c.name == name)
            .unwrap();
        close(t.data().columns[c][0] as f64, want);
    }
}

#[test]
fn nonlinear_onward_gain_uses_exponential_factors_and_retains_acquisition_after_reset() {
    let mut s = Session::default();
    s.add_dataset(dataset("Nonlinear donor", [0, 1, 2]))
        .unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2],"matrix":[[1.,0.1],[0.2,1.],[0.1,0.2]],"method":"ls","source_channels":[channel("A"),channel("B")]}),
    );
    let mut base = calibration([100., 100., 100.]);
    base["gain_mode"] = json!("nonlinear");
    let mut bg = background("cells", "Cells", "cells", [1., 2., 3.], [100., 100., 100.]);
    bg["entry"]["calibration"] = base.clone();
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Nonlinear calibration","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"ls"},"target_calibration":base,"calibration_workflow":{"samples":{donor.clone():base}},"local_library":[bg]}),
    );
    let group = s.spectral_specimens[0].id.clone();
    let source = add_target(&mut s, "Frozen nonlinear source");
    // Supply the known acquisition before creating the independent snapshot.
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!(group);
    config["calibration_workflow"]["samples"][&source] = base.clone();
    call(&mut s, "configure_spectral_specimen", config);
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[source],"scope":"all"}),
    );
    // The global owner defaults to Cells; retain explicit source selection.
    apply(&mut s, &source, "Cells", None);
    let before = palette(&s, &source);
    let target = add_target(&mut s, "Nonlinear destination");
    let mut recipient = calibration([
        100. + 500. * 2_f64.log10(),
        100.,
        100. + 500. * 4_f64.log10(),
    ]);
    recipient["gain_mode"] = json!("nonlinear");
    copy(&mut s, &source, &target, "all", Some(recipient.clone())).unwrap();
    check_solve(
        &s,
        &target,
        [1., 0.1, 0.2],
        [0.2, 1., 0.8],
        [2., 2., 12.],
        [0, 1],
        [0., 0.],
    );
    assert_eq!(palette(&s, &source), before);
    call(&mut s, "select_sample", json!({"id":target}));
    call(&mut s, "reset_compensation", json!({}));
    s = reopen(&s);
    assert_eq!(
        serde_json::to_value(sample(&s, &target)).unwrap()["acquisition_calibration"],
        serde_json::to_value(
            serde_json::from_value::<flow_core::spectral_library::Calibration>(recipient).unwrap()
        )
        .unwrap()
    );
    copy(&mut s, &source, &target, "all", None).unwrap();
    check_solve(
        &s,
        &target,
        [1., 0.1, 0.2],
        [0.2, 1., 0.8],
        [2., 2., 12.],
        [0, 1],
        [0., 0.],
    );
}

#[test]
fn full_and_reference_onward_copy_rebase_selected_and_hidden_options_without_rewriting_snapshots() {
    for scope in ["all", "reference"] {
        let mut f = setup();
        set_residual(&mut f.s, &f.target, 0.07, 0.15);
        let source_palette = palette(&f.s, &f.target);
        let source_model = model(&f.s, &f.target);
        let source_raw = sample(&f.s, &f.target).original.clone();
        let target = add_target(&mut f.s, "Known different gain target");
        let raw = sample(&f.s, &target).original.clone();
        call(
            &mut f.s,
            "compensate",
            json!({"channels":[2,0,1],"matrix":[[1.,0.1],[0.2,1.],[0.1,0.2]],"method":"ls","source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.21],[0.31,1.]]}),
        );
        let before_copy = model(&f.s, &target);
        copy(
            &mut f.s,
            &f.target,
            &target,
            scope,
            Some(calibration([200., 100., 400.])),
        )
        .unwrap();
        let accepted_copy = model(&f.s, &target);
        call(&mut f.s, "undo_compensation", json!({}));
        assert_eq!(model(&f.s, &target), before_copy);
        assert!(
            serde_json::to_value(sample(&f.s, &target)).unwrap()["acquisition_calibration"]
                .is_null()
        );
        call(&mut f.s, "redo_compensation", json!({}));
        assert_eq!(model(&f.s, &target), accepted_copy);
        assert_eq!(
            serde_json::to_value(sample(&f.s, &target)).unwrap()["acquisition_calibration"]
                ["gains"],
            calibration([200., 100., 400.])["gains"]
        );
        let residual = if scope == "all" {
            [0.07, 0.15]
        } else {
            [0.21, 0.31]
        };
        check_solve(
            &f.s,
            &target,
            [1., 0.1, 0.2],
            [0.2, 1., 0.8],
            [4., 2., 6.],
            [0, 1],
            residual,
        );
        let copied = palette(&f.s, &target);
        assert_eq!(
            copied["frozen"]["sources"],
            source_palette["frozen"]["sources"]
        );
        assert_eq!(
            copied["frozen"]["backgrounds"],
            source_palette["frozen"]["backgrounds"]
        );
        assert_eq!(
            copied["frozen"]["calibration_context"]["target_verified"],
            true
        );
        assert_eq!(
            copied["frozen"]["calibration_context"]["recipient_basis"]["gains"],
            calibration([200., 100., 400.])["gains"]
        );
        let alt = option(&f.s, &target, "alternate")["id"]
            .as_str()
            .unwrap()
            .to_owned();
        apply(&mut f.s, &target, "Beads", Some(&alt));
        check_solve(
            &f.s,
            &target,
            [2., 0.5, 1.],
            [0.2, 1., 0.8],
            [4., 0.5, 16.],
            [2, 1],
            residual,
        );
        assert_eq!(palette(&f.s, &f.target), source_palette);
        assert_eq!(model(&f.s, &f.target), source_model);
        assert_raw(&f.s, &f.target, &source_raw);
        assert_raw(&f.s, &target, &raw);
        let accepted = model(&f.s, &target);
        f.s = reopen(&f.s);
        assert_eq!(model(&f.s, &target), accepted);
        assert_eq!(
            serde_json::to_value(sample(&f.s, &target)).unwrap()["acquisition_calibration"]
                ["gains"],
            calibration([200., 100., 400.])["gains"]
        );
    }
}

#[test]
fn repeated_onward_copy_and_reopened_acquisition_record_use_new_destination_basis_once() {
    let mut f = setup();
    let first = add_target(&mut f.s, "First known recipient");
    copy(
        &mut f.s,
        &f.target,
        &first,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    let alt = option(&f.s, &first, "alternate")["id"]
        .as_str()
        .unwrap()
        .to_owned();
    apply(&mut f.s, &first, "Cells", Some(&alt));
    let first_palette = palette(&f.s, &first);
    let first_model = model(&f.s, &first);
    let second = add_target(&mut f.s, "Second known recipient");
    copy(
        &mut f.s,
        &first,
        &second,
        "all",
        Some(calibration([100., 400., 200.])),
    )
    .unwrap();
    check_solve(
        &f.s,
        &second,
        [2., 4., 1.],
        [0.025, 1., 0.1],
        [2., 8., 3.],
        [2, 1],
        [0., 0.],
    );
    assert_eq!(palette(&f.s, &first), first_palette);
    assert_eq!(model(&f.s, &first), first_model);
    f.s = reopen(&f.s);
    copy(&mut f.s, &first, &second, "all", None).unwrap();
    check_solve(
        &f.s,
        &second,
        [2., 4., 1.],
        [0.025, 1., 0.1],
        [2., 8., 3.],
        [2, 1],
        [0., 0.],
    );
    // This recipient is independently known even after donor hierarchy removal.
    call(&mut f.s, "remove_spectral_specimen", json!({"id":f.group}));
    f.s = reopen(&f.s);
    copy(&mut f.s, &first, &second, "reference", None).unwrap();
    check_solve(
        &f.s,
        &second,
        [2., 4., 1.],
        [0.025, 1., 0.1],
        [2., 8., 3.],
        [2, 1],
        [0., 0.],
    );
}

#[test]
fn unknown_target_preserves_numeric_basis_unverified_and_explicit_failures_are_atomic() {
    let mut f = setup();
    let target = add_target(&mut f.s, "Unknown acquisition");
    copy(&mut f.s, &f.target, &target, "all", None).unwrap();
    assert_eq!(
        model(&f.s, &target)["matrix"],
        model(&f.s, &f.target)["matrix"]
    );
    assert_eq!(
        palette(&f.s, &target)["frozen"]["calibration_context"]["target_verified"],
        false
    );
    for defect in [
        "laser",
        "instrument",
        "gain_mode",
        "zero_gain",
        "missing_gain",
        "negative_qc",
    ] {
        let mut cal = calibration([200., 100., 400.]);
        match defect {
            "laser" => cal["laser_powers"]["blue"] = json!(99.),
            "instrument" => cal["instrument_type"] = json!("other"),
            "gain_mode" => cal["gain_mode"] = json!("nonlinear"),
            "zero_gain" => cal["gains"]["D0"] = json!(0.),
            "missing_gain" => {
                cal["gains"].as_object_mut().unwrap().remove("D1");
            }
            "negative_qc" => cal["qc_gains"] = json!({"D0":-1.,"D1":1.,"D2":1.}),
            _ => unreachable!(),
        };
        let before = f.s.export_project().unwrap();
        assert!(
            copy(&mut f.s, &f.target, &target, "all", Some(cal)).is_err(),
            "accepted {defect}"
        );
        assert_eq!(f.s.export_project().unwrap(), before, "{defect}");
    }
    let before = f.s.export_project().unwrap();
    assert!(copy(
        &mut f.s,
        &f.target,
        &target,
        "residual",
        Some(calibration([200., 100., 400.]))
    )
    .is_err());
    assert_eq!(f.s.export_project().unwrap(), before);
}

#[test]
fn residual_only_copy_keeps_recipient_calibration_and_reference_context_unchanged() {
    let mut f = setup();
    set_residual(&mut f.s, &f.target, 0.07, 0.15);
    let target = add_target(&mut f.s, "Residual destination");
    copy(
        &mut f.s,
        &f.target,
        &target,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    set_residual(&mut f.s, &target, 0.21, 0.31);
    let before = palette(&f.s, &target);
    let before_model = model(&f.s, &target);
    let acquisition =
        serde_json::to_value(sample(&f.s, &target)).unwrap()["acquisition_calibration"].clone();
    copy(&mut f.s, &f.target, &target, "residual", None).unwrap();
    let after = palette(&f.s, &target);
    for key in ["sources", "backgrounds", "calibration_context", "selected"] {
        assert_eq!(after["frozen"][key], before["frozen"][key]);
    }
    assert_eq!(model(&f.s, &target)["matrix"], before_model["matrix"]);
    assert_eq!(
        model(&f.s, &target)["spectral_background"],
        before_model["spectral_background"]
    );
    assert_eq!(
        serde_json::to_value(sample(&f.s, &target)).unwrap()["acquisition_calibration"],
        acquisition
    );
    check_solve(
        &f.s,
        &target,
        [1., 0.1, 0.2],
        [0.2, 1., 0.8],
        [4., 2., 6.],
        [0, 1],
        [0.07, 0.15],
    );
}

#[test]
fn all_disabled_copy_rebases_lazily_when_hidden_outputs_are_reenabled() {
    let mut f = setup();
    set_residual(&mut f.s, &f.target, 0.07, 0.15);
    call(
        &mut f.s,
        "apply_copied_references",
        json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":["A","B"],"selections":[]}),
    );
    let original = palette(&f.s, &f.target);
    let target = add_target(&mut f.s, "Empty known recipient");
    copy(
        &mut f.s,
        &f.target,
        &target,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    assert_eq!(model(&f.s, &target)["source_channels"], json!([]));
    assert_eq!(
        palette(&f.s, &target)["frozen"]["sources"],
        original["frozen"]["sources"]
    );
    f.s = reopen(&f.s);
    let alt = option(&f.s, &target, "alternate")["id"]
        .as_str()
        .unwrap()
        .to_owned();
    apply(&mut f.s, &target, "Beads", Some(&alt));
    check_solve(
        &f.s,
        &target,
        [2., 0.5, 1.],
        [0.2, 1., 0.8],
        [4., 0.5, 16.],
        [2, 1],
        [0.07, 0.15],
    );
}

#[test]
fn acquisition_and_context_require_schema35_and_invalid_persisted_calibrations_reject_atomically() {
    let mut f = setup();
    let target = add_target(&mut f.s, "Persisted recipient");
    copy(
        &mut f.s,
        &f.target,
        &target,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    let baseline: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    assert_eq!(baseline["version"], 35);
    for defect in [
        "old_schema",
        "negative_acquisition",
        "missing_recipient_gain",
        "nonfinite",
    ] {
        let mut wire = baseline.clone();
        if defect == "old_schema" {
            wire["version"] = json!(34);
        }
        let row = wire["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|s| s["id"] == target)
            .unwrap();
        if defect == "negative_acquisition" {
            row["acquisition_calibration"]["gains"]["D0"] = json!(-1.);
        }
        if defect == "missing_recipient_gain" {
            row["compensation_palette"]["frozen"]["calibration_context"]["recipient_basis"]
                ["gains"]
                .as_object_mut()
                .unwrap()
                .remove("D1");
        }
        let serialized = if defect == "nonfinite" {
            let marker = "not-finite-calibration-value";
            row["acquisition_calibration"]["gains"]["D0"] = json!(marker);
            wire.to_string().replace(&format!("\"{marker}\""), "1e999")
        } else {
            wire.to_string()
        };
        let mut existing = Session::default();
        existing
            .add_dataset(dataset("Existing project", [0, 1, 2]))
            .unwrap();
        let before = existing.export_project().unwrap();
        assert!(
            existing.import_project(&serialized).is_err(),
            "accepted {defect}"
        );
        assert_eq!(existing.export_project().unwrap(), before);
    }
}

#[test]
fn peak_normalization_moves_to_the_new_maximum_instead_of_reusing_old_peak_index() {
    let mut f = setup();
    let target = add_target(&mut f.s, "Peak changed by gain");
    copy(
        &mut f.s,
        &f.target,
        &target,
        "all",
        Some(calibration([100., 800., 200.])),
    )
    .unwrap();
    check_solve(
        &f.s,
        &target,
        [0.625, 1., 0.125],
        [0.0125, 1., 0.05],
        [2., 16., 3.],
        [1, 1],
        [0., 0.],
    );
}

fn qc_setup() -> (Session, String) {
    let mut s = Session::default();
    s.add_dataset(dataset("QC source", [0, 1, 2])).unwrap();
    let source = s.active_id.clone().unwrap();
    let mut old = calibration([100., 100., 100.]);
    old["qc_gains"] = json!({"D0":1.,"D1":2.,"D2":1.});
    let dye = |id: &str, name: &str, values: [f64; 3], qc: bool| json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":id,"role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":channel(name),"values":values,"normalization":"peak","use_qc_gain":qc}],"calibration":old}});
    let mut cells = background("cells", "Cells", "cells", [1., 2., 3.], [100., 100., 100.]);
    cells["entry"]["calibration"] = old.clone();
    cells["entry"]["background_use_qc_gain"] = json!(true);
    let mut beads = background("beads", "Beads", "beads", [1., 2., 3.], [100., 100., 100.]);
    beads["entry"]["calibration"] = old.clone();
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"QC option snapshot","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","selection":{"kind":"library","setup_id":"a"},"role":"dye"},{"source_name":"B","selection":{"kind":"library","setup_id":"b"},"role":"dye"}],"members":[],"solver":{"method":"ls"},"target_calibration":old,"calibration_workflow":{"samples":{source.clone():old},"qc_sources":{},"qc_backgrounds":[]},"local_library":[dye("a","A",[1.,0.2,0.1],true),dye("b","B",[0.1,1.,0.2],false),cells,beads]}),
    );
    let group = s.spectral_specimens[0].id.clone();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[source],"scope":"all"}),
    );
    (s, source)
}

#[test]
fn qc_opt_in_rebases_only_enabled_sources_and_backgrounds() {
    let (mut s, source) = qc_setup();
    let before = palette(&s, &source);
    let target = add_target(&mut s, "QC target");
    let mut new = calibration([100., 100., 100.]);
    new["qc_gains"] = json!({"D0":2.,"D1":1.,"D2":4.});
    copy(&mut s, &source, &target, "all", Some(new)).unwrap();
    check_solve(
        &s,
        &target,
        [1., 0.05, 0.2],
        [0.1, 1., 0.2],
        [2., 1., 12.],
        [0, 1],
        [0., 0.],
    );
    apply(&mut s, &target, "Beads", None);
    check_solve(
        &s,
        &target,
        [1., 0.05, 0.2],
        [0.1, 1., 0.2],
        [1., 2., 3.],
        [0, 1],
        [0., 0.],
    );
    assert_eq!(palette(&s, &source), before);
}

#[test]
fn paired_onward_calibration_uses_each_family_and_retains_family_residuals() {
    let detectors = ["D0-H", "D1-H", "D0-A", "D1-A"];
    let outputs = ["A-H", "B-H", "A-A", "B-A"];
    let cal = |gain: f64| json!({"instrument_type":"paired-instrument","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D0-H":gain,"D1-H":100.,"D0-A":gain,"D1-A":100.}});
    let raw = |name: &str| Dataset {
        name: name.into(),
        channels: detectors.map(channel).to_vec(),
        columns: vec![vec![100.], vec![50.], vec![80.], vec![40.]],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    };
    let mut s = Session::default();
    s.add_dataset(raw("Paired donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.1,0.,0.],[0.2,1.,0.,0.],[0.,0.,1.,0.3],[0.,0.,0.4,1.]],"source_channels":outputs.map(channel),"method":"ls","spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0,1]},{"basis":"area","detector_indices":[2,3],"source_indices":[2,3]}],"residual_matrix":[[1.,0.,0.,0.],[0.1,1.,0.,0.],[0.,0.,1.,0.],[0.,0.,0.2,1.]]}),
    );
    s.add_dataset(raw("Paired frozen source")).unwrap();
    let source = s.active_id.clone().unwrap();
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Paired calibrated context","paired":true,"detectors":detectors,"sources":outputs.iter().map(|name|json!({"source_name":name,"donor_id":donor,"role":"dye"})).collect::<Vec<_>>(),"members":[{"sample_id":donor,"own_sources":outputs}],"solver":{"method":"ls"},"target_calibration":cal(100.),"calibration_workflow":{"samples":{donor.clone():cal(100.),source.clone():cal(100.)},"qc_sources":{},"qc_backgrounds":[]}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[source],"scope":"all"}),
    );
    let mut recipient = raw("Reordered paired recipient");
    recipient.channels = ["D1-A", "D0-H", "D0-A", "D1-H"].map(channel).to_vec();
    recipient.columns = vec![vec![40.], vec![100.], vec![80.], vec![50.]];
    s.add_dataset(recipient).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, &source, &target, "all", Some(cal(200.))).unwrap();
    s = reopen(&s);
    let m = model(&s, &target);
    assert_eq!(m["channels"], json!([1, 3, 2, 0]));
    let expected = [
        [1., 0.2, 0., 0.],
        [0.1, 1., 0., 0.],
        [0., 0., 1., 0.6],
        [0., 0., 0.2, 1.],
    ];
    for (row, want) in m["matrix"].as_array().unwrap().iter().zip(expected) {
        for (v, x) in row.as_array().unwrap().iter().zip(want) {
            close(v.as_f64().unwrap(), x);
        }
    }
    let h_a = ((100. - 0.2 * 50.) / 0.98) as f32 as f64;
    let h_b = ((50. - 0.1 * 100.) / 0.98) as f32 as f64;
    let a_a = ((80. - 0.6 * 40.) / 0.88) as f32 as f64;
    let a_b = ((40. - 0.2 * 80.) / 0.88) as f32 as f64;
    for (index, want) in [h_a, h_b - 0.1 * h_a, a_a, a_b - 0.2 * a_a]
        .into_iter()
        .enumerate()
    {
        close(
            sample(&s, &target).data().columns[4 + index][0] as f64,
            want,
        );
    }
}

#[test]
fn mixed_target_calibration_failure_keeps_every_acquisition_and_model_unchanged() {
    let mut f = setup();
    let first = add_target(&mut f.s, "Compatible destination");
    let second = add_target(&mut f.s, "Incompatible destination");
    let mut wrong_laser = calibration([200., 100., 400.]);
    wrong_laser["laser_powers"]["blue"] = json!(99.);
    let before = f.s.export_project().unwrap();
    assert!(f.s.dispatch("share_compensation",json!({"source_id":f.target,"target_ids":[first,second],"mode":"copy","scope":"all","target_calibrations":{first.clone():calibration([200.,100.,400.]),second.clone():wrong_laser}})).is_err());
    assert_eq!(f.s.export_project().unwrap(), before);
    for id in [first, second] {
        assert!(
            serde_json::to_value(sample(&f.s, &id)).unwrap()["acquisition_calibration"].is_null()
        );
        assert!(sample(&f.s, &id).compensation_state.is_none());
    }
}

#[test]
fn absent_target_qc_uses_source_effective_qc_but_partial_target_qc_rejects() {
    for explicit_empty in [false, true] {
        let (mut s, source) = qc_setup();
        let target = add_target(&mut s, "QC absent acquisition");
        let mut cal = calibration([200., 100., 400.]);
        if explicit_empty {
            cal["qc_gains"] = json!({});
        }
        copy(&mut s, &source, &target, "all", Some(cal.clone())).unwrap();
        let context = palette(&s, &target)["frozen"]["calibration_context"].clone();
        assert_eq!(context["qc_fallback"], true);
        assert_eq!(context["target_verified"], true);
        assert_eq!(
            context["recipient_basis"]["qc_gains"],
            json!({"D0":1.,"D1":2.,"D2":1.})
        );
        let actual =
            serde_json::to_value(sample(&s, &target)).unwrap()["acquisition_calibration"].clone();
        if explicit_empty {
            assert_eq!(actual["qc_gains"], json!({}));
        } else {
            assert!(actual["qc_gains"].is_null());
        }
        check_solve(
            &s,
            &target,
            [1., 0.1, 0.2],
            [0.2, 1., 0.8],
            [2., 2., 12.],
            [0, 1],
            [0., 0.],
        );
        s = reopen(&s);
        assert_eq!(
            palette(&s, &target)["frozen"]["calibration_context"],
            context
        );
        assert_eq!(
            serde_json::to_value(sample(&s, &target)).unwrap()["acquisition_calibration"],
            actual
        );
        cal["qc_gains"] = json!({"D0":1.});
        let before = s.export_project().unwrap();
        let error = copy(&mut s, &source, &target, "all", Some(cal)).unwrap_err();
        assert!(error.to_lowercase().contains("qc"));
        assert_eq!(s.export_project().unwrap(), before);
    }
}

#[test]
fn unverified_recipient_context_is_not_reused_as_acquisition_evidence() {
    let mut f = setup();
    let unknown = add_target(&mut f.s, "Unknown recipient");
    copy(&mut f.s, &f.target, &unknown, "all", None).unwrap();
    assert_eq!(
        palette(&f.s, &unknown)["frozen"]["calibration_context"]["target_verified"],
        false
    );
    assert!(
        serde_json::to_value(sample(&f.s, &unknown)).unwrap()["acquisition_calibration"].is_null()
    );
    let known = add_target(&mut f.s, "Known onward source");
    copy(
        &mut f.s,
        &f.target,
        &known,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    let expected = model(&f.s, &known);
    f.s = reopen(&f.s);
    copy(&mut f.s, &known, &unknown, "all", None).unwrap();
    assert_eq!(model(&f.s, &unknown), expected);
    assert_eq!(
        palette(&f.s, &unknown)["frozen"]["calibration_context"]["target_verified"],
        false
    );
    assert!(
        serde_json::to_value(sample(&f.s, &unknown)).unwrap()["acquisition_calibration"].is_null()
    );
}

#[test]
fn conflicting_live_acquisition_records_require_explicit_calibration_override() {
    let mut f = setup();
    let target = add_target(&mut f.s, "Ambiguous live records");
    for (name, gains) in [
        ("First acquisition ledger", [100., 200., 100.]),
        ("Second acquisition ledger", [300., 100., 100.]),
    ] {
        let common = calibration([100., 100., 100.]);
        call(
            &mut f.s,
            "configure_spectral_specimen",
            json!({"name":name,"detectors":["D0","D1","D2"],"sources":[{"source_name":"Local","selection":{"kind":"library","setup_id":"local"},"role":"dye"}],"members":[],"solver":{"method":"ls"},"target_calibration":common,"calibration_workflow":{"samples":{target.clone():calibration(gains)},"qc_sources":{},"qc_backgrounds":[]},"local_library":[{"setup_id":"local","entry":{"id":"local-entry","revision":1,"title":"Local reference","role":"dye","material":"cells","detectors":["D0","D1","D2"],"spectra":[{"source":channel("Local"),"values":[1.,0.,0.],"normalization":"peak"}],"calibration":common}}]}),
        );
    }
    let before = f.s.export_project().unwrap();
    let error = copy(&mut f.s, &f.target, &target, "all", None).unwrap_err();
    assert!(error.to_lowercase().contains("conflicting"));
    assert_eq!(f.s.export_project().unwrap(), before);
    copy(
        &mut f.s,
        &f.target,
        &target,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    check_solve(
        &f.s,
        &target,
        [1., 0.1, 0.2],
        [0.2, 1., 0.8],
        [4., 2., 6.],
        [0, 1],
        [0., 0.],
    );
    f.s = reopen(&f.s);
    copy(&mut f.s, &f.target, &target, "all", None).unwrap();
    check_solve(
        &f.s,
        &target,
        [1., 0.1, 0.2],
        [0.2, 1., 0.8],
        [4., 2., 6.],
        [0, 1],
        [0., 0.],
    );
}

#[test]
fn tampered_frozen_basis_or_policy_cannot_change_scientific_state_behind_accepted_model() {
    let mut f = setup();
    let target = add_target(&mut f.s, "Immutable calibration model");
    copy(
        &mut f.s,
        &f.target,
        &target,
        "all",
        Some(calibration([200., 100., 400.])),
    )
    .unwrap();
    let baseline: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    for defect in [
        "reference_gain",
        "recipient_gain",
        "option_values",
        "missing_policy",
        "invalid_normalization",
        "missing_background_policy",
    ] {
        let mut wire = baseline.clone();
        let row = wire["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|s| s["id"] == target)
            .unwrap();
        let frozen = &mut row["compensation_palette"]["frozen"];
        match defect {
            "reference_gain" => {
                frozen["calibration_context"]["reference_basis"]["gains"]["D0"] = json!(123.)
            }
            "recipient_gain" => {
                frozen["calibration_context"]["recipient_basis"]["gains"]["D0"] = json!(333.)
            }
            "option_values" => {
                let selected = frozen["selected"]["A"].clone();
                let a = frozen["sources"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|s| s["name"] == "A")
                    .unwrap();
                let option = a["options"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|o| o["id"] == selected)
                    .unwrap();
                option["values"][1] = json!(0.9);
            }
            "missing_policy" => frozen["sources"][0]["options"][0]
                .as_object_mut()
                .unwrap()
                .remove("adaptation")
                .map(|_| ())
                .unwrap_or(()),
            "invalid_normalization" => {
                frozen["sources"][0]["options"][0]["adaptation"]["normalization"] = json!("unknown")
            }
            "missing_background_policy" => {
                frozen["backgrounds"][0]["families"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("use_qc_gain");
            }
            _ => unreachable!(),
        }
        let mut prior = Session::default();
        prior
            .add_dataset(dataset("Prior accepted project", [0, 1, 2]))
            .unwrap();
        let before = prior.export_project().unwrap();
        assert!(
            prior.import_project(&wire.to_string()).is_err(),
            "accepted {defect}"
        );
        assert_eq!(prior.export_project().unwrap(), before, "{defect}");
    }
}
