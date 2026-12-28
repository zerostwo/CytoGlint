//! Frozen copied selections survive loss of their live source group.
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
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D0-A", "D1-A", "D2-A", "D3-A"].map(channel).to_vec(),
        columns: vec![
            vec![100., 200., -0.0],
            vec![40., 80., 0.0],
            vec![60., 120., -0.0],
            vec![80., 160., 0.0],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, cmd: &str, v: Value) -> Value {
    s.dispatch(cmd, v)
        .unwrap_or_else(|error| panic!("{cmd}: {error}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn model(s: &Session, id: &str) -> flow_core::compensation::CompensationState {
    sample(s, id).compensation_state.clone().unwrap()
}
fn names(s: &Session, id: &str) -> Vec<String> {
    model(s, id)
        .source_channels
        .unwrap()
        .iter()
        .map(|c| c.name.clone())
        .collect()
}
fn library(prefix: &str, material: &str, offset: f64) -> Value {
    let cells = material == "cells";
    json!({"setup_id":format!("{prefix}-{material}"),"entry":{"id":format!("{prefix}-entry-{material}"),"revision":1,"title":if cells{"Cells"}else{"Beads"},"role":"unstained","material":material,"detectors":["D0-A","D1-A","D2-A","D3-A"],"spectra":[{"source":channel(if cells{"AF-cells"}else{"AF-beads"}),"values":if cells{vec![0.,1.,0.,0.]}else{vec![0.,0.,1.,0.]},"normalization":"peak"}],"background":vec![1.+offset,2.+offset,3.+offset,4.+offset]}})
}
fn config(prefix: &str, donor: &str, target: Option<&str>) -> Value {
    let mut members = vec![
        json!({"sample_id":donor,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":format!("{prefix}-beads")},"disabled_sources":["B","AF-beads"]}),
    ];
    if let Some(id) = target {
        members.push(json!({"sample_id":id,"own_sources":[],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":format!("{prefix}-beads")},"disabled_sources":["B","AF-beads"]}));
    }
    json!({"residual_sparse_publication":false,"name":prefix,"detectors":["D0-A","D1-A","D2-A","D3-A"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":format!("{prefix}-cells")},"role":"af","unstained_owner":{"kind":"library","setup_id":format!("{prefix}-cells")}},{"source_name":"AF-beads","selection":{"kind":"library","setup_id":format!("{prefix}-beads")},"role":"af","unstained_owner":{"kind":"library","setup_id":format!("{prefix}-beads")}}],"members":members,"local_library":[library(prefix,"beads",if prefix=="src"{4.}else{14.}),library(prefix,"cells",if prefix=="src"{0.}else{10.})],"solver":{"method":"ls"}})
}
struct Fixture {
    s: Session,
    source: String,
    target: String,
    source_config: Value,
    target_config: Value,
    source_donor: String,
}
fn setup() -> Fixture {
    let mut s = Session::default();
    let mut ids = vec![];
    for name in ["Source donor", "Target donor", "Ordinary target"] {
        s.add_dataset(data(name)).unwrap();
        ids.push(s.active_id.clone().unwrap());
        if name != "Ordinary target" {
            call(
                &mut s,
                "compensate",
                json!({"channels":[0,1,2,3],"method":"ls","matrix":[[1.,0.],[0.,0.],[0.,0.],[0.,1.]],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.],[0.2,1.]]}),
            );
        }
    }
    let mut source_config = config("src", &ids[0], None);
    call(&mut s, "configure_spectral_specimen", source_config.clone());
    let source = s.spectral_specimens.last().unwrap().id.clone();
    source_config["id"] = json!(source);
    let mut target_config = config("dst", &ids[1], Some(&ids[2]));
    call(&mut s, "configure_spectral_specimen", target_config.clone());
    target_config["id"] = json!(s.spectral_specimens.last().unwrap().id);
    Fixture {
        s,
        source,
        target: ids[2].clone(),
        source_config,
        target_config,
        source_donor: ids[0].clone(),
    }
}
fn copy(f: &mut Fixture, scope: &str) {
    call(
        &mut f.s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":f.source,"target_ids":[f.target],"scope":scope}),
    );
}
fn configure_target(f: &mut Fixture) {
    call(
        &mut f.s,
        "configure_spectral_specimen",
        f.target_config.clone(),
    );
}

fn independent(f: &mut Fixture) -> String {
    f.s.add_dataset(data("Independent recipient")).unwrap();
    f.s.active_id.clone().unwrap()
}
fn sample_copy(s: &mut Session, source: &str, target: &str, scope: &str) {
    call(
        s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":scope}),
    );
}
fn palette(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id)).unwrap()["compensation_palette"].clone()
}
fn palette_metadata(mut palette: Value) -> Value {
    palette.as_object_mut().unwrap().remove("frozen");
    palette
}
fn raw_bits(s: &Session, id: &str) -> Vec<Vec<u32>> {
    sample(s, id)
        .original
        .columns
        .iter()
        .map(|c| c.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn reopen(s: &Session) -> Session {
    let mut next = Session::default();
    next.import_project(&s.export_project().unwrap()).unwrap();
    next
}
fn expect_beads(p: &Value, disabled: &[&str], available: &[&str]) {
    assert!(p["revision"].as_u64().unwrap() > 0);
    assert!(
        !p.is_null(),
        "Copy must preserve the whole selection palette"
    );
    assert_eq!(p["active_owner"], "Beads");
    assert_eq!(p["disabled_sources"], json!(disabled));
    assert_eq!(p["available_sources"], json!(available));
    assert_eq!(p["dyes"], json!(["A", "B"]));
    assert_eq!(
        p["owners"],
        json!([
            {"name":"Beads","af":["AF-beads"]},
            {"name":"Cells","af":["AF-cells"]}
        ])
    );
}
fn assert_pair(s: &Session, id: &str, second: f32) {
    assert_eq!(&sample(s, id).data().columns[4][..2], &[100., 200.]);
    assert_eq!(
        &sample(s, id).data().columns[5][..2],
        &[second, 2. * second]
    );
}

#[test]
fn malformed_or_downgraded_palette_projects_are_rejected_atomically() {
    let mut f = setup();
    let source = f.target.clone();
    let target = independent(&mut f);
    sample_copy(&mut f.s, &source, &target, "all");
    let baseline: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    assert_eq!(baseline["version"], 33);
    for defect in [
        "old_version",
        "zero_revision",
        "duplicate_owner",
        "duplicate_dye",
        "overlapping_roles",
        "missing_owner",
        "unknown_disabled",
        "wrong_available",
        "disabled_available",
        "wrong_active_af",
        "missing_origin",
        "unknown_field",
        "ordinary_model",
        "absent_model",
    ] {
        let mut forged = baseline.clone();
        if defect == "old_version" {
            forged["version"] = json!(31);
        }
        let row = forged["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|s| s["id"] == target)
            .unwrap();
        let p = &mut row["compensation_palette"];
        match defect {
            "zero_revision" => p["revision"] = json!(0),
            "duplicate_owner" => {
                let owner = p["owners"][0].clone();
                p["owners"].as_array_mut().unwrap().push(owner);
            }
            "duplicate_dye" => p["dyes"] = json!(["A", "B", "A"]),
            "overlapping_roles" => p["owners"][0]["af"] = json!(["A"]),
            "missing_owner" => p["active_owner"] = json!("Missing owner"),
            "unknown_disabled" => p["disabled_sources"] = json!(["Missing source"]),
            "wrong_available" => p["available_sources"] = json!(["B"]),
            "disabled_available" => p["disabled_sources"] = json!(["A"]),
            "wrong_active_af" => {
                p["dyes"] = json!(["B"]);
                p["owners"][1]["af"] = json!(["A"]);
            }
            "missing_origin" => p["origin"]["id"] = json!(""),
            "unknown_field" => p["unexpected"] = json!(true),
            "ordinary_model" => {
                row["compensation_state"] =
                    json!({"channels":[0],"method":"compensation","matrix":[[1.]]})
            }
            "absent_model" => row["compensation_state"] = Value::Null,
            "old_version" => {}
            _ => unreachable!(),
        }
        let mut recipient = Session::default();
        recipient
            .add_dataset(data("Existing project remains intact"))
            .unwrap();
        let before = recipient.export_project().unwrap();
        assert!(
            recipient.import_project(&forged.to_string()).is_err(),
            "accepted {defect}"
        );
        assert_eq!(recipient.export_project().unwrap(), before, "{defect}");
    }
}

#[test]
fn manual_reference_edits_keep_selection_metadata_but_output_role_changes_clear_it() {
    let mut f = setup();
    f.target_config["members"][1]["disabled_sources"] = json!(["B"]);
    configure_target(&mut f);
    let source = f.target.clone();
    let target = independent(&mut f);
    sample_copy(&mut f.s, &source, &target, "all");
    let frozen = palette(&f.s, &target);
    let raw = raw_bits(&f.s, &target);
    let mut accepted = serde_json::to_value(model(&f.s, &target)).unwrap();
    accepted["matrix"][0][0] = json!(2.);
    accepted["method"] = json!("wls");
    accepted["weights"] = json!([1., 2., 3., 4.]);
    accepted["residual_matrix"] = json!([[1., 0.], [0.2, 1.]]);
    call(&mut f.s, "compensate", accepted.clone());
    assert_eq!(
        palette_metadata(palette(&f.s, &target)),
        palette_metadata(frozen.clone())
    );
    assert!(palette(&f.s, &target)["frozen"].is_null());
    assert_eq!(&sample(&f.s, &target).data().columns[4][..2], &[50., 100.]);
    assert_eq!(&sample(&f.s, &target).data().columns[5][..2], &[50., 100.]);
    f.s = reopen(&f.s);
    assert_eq!(
        palette_metadata(palette(&f.s, &target)),
        palette_metadata(frozen.clone())
    );
    accepted["source_channels"][1]["name"] = json!("Different-role");
    call(&mut f.s, "compensate", accepted);
    assert!(palette(&f.s, &target).is_null());
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(
        palette_metadata(palette(&f.s, &target)),
        palette_metadata(frozen)
    );
    assert_eq!(raw_bits(&f.s, &target), raw);
}

/// Retain a valid local recipe behind a copied model with identical output
/// identities, basis and background. Only successful refitting changes origin.
fn copied_with_paused_local_recipe() -> (Fixture, Value, String, String) {
    let mut f = setup();
    f.target_config["members"][1]["background_policy"] = json!("none");
    f.target_config["members"][1]["active_unstained_owner"] = Value::Null;
    configure_target(&mut f);
    let source = f.target.clone();
    assert!(model(&f.s, &source).spectral_background.is_none());
    let mut control = data("Local reference control");
    control.columns = (0..4)
        .map(|detector| {
            (0..8)
                .map(|event| {
                    [9., 10., 11., 12.][event % 4]
                        + if event < 4 {
                            0.
                        } else {
                            match detector {
                                0 => 100.,
                                1 => 25.,
                                _ => 0.,
                            }
                        }
                })
                .collect()
        })
        .collect();
    f.s.add_dataset(control).unwrap();
    let control = f.s.active_id.clone().unwrap();
    let plot = f.s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    let mut gates = Vec::new();
    for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
        call(
            &mut f.s,
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        );
        gates.push(f.s.active().unwrap().gates.last().unwrap().id.clone());
    }
    let target = independent(&mut f);
    let request = json!({"input":{"target_sample_id":target,"detectors":["D0-A","D1-A","D2-A","D3-A"],"controls":[{"source":channel("A"),"sample_id":control,"positive_gate_id":gates[1],"negative":{"sample_id":control,"gate_id":gates[0]}}]},"unmixing":{"method":"ls"}});
    call(&mut f.s, "apply_reference_spectra", request.clone());
    sample_copy(&mut f.s, &source, &target, "all");
    f.target = target;
    assert!(!palette(&f.s, &f.target).is_null());
    assert_eq!(
        model(&f.s, &f.target).matrix,
        vec![vec![1.], vec![0.], vec![0.], vec![0.]]
    );
    assert!(
        !sample(&f.s, &f.target)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .auto_update
    );
    (f, request, control, gates[1].clone())
}

#[test]
fn successful_local_apply_refresh_and_resume_clear_copied_origin_with_same_outputs() {
    for command in [
        "apply_reference_spectra",
        "refresh_reference_spectra",
        "resume_reference_spectra",
    ] {
        let (mut f, request, _, _) = copied_with_paused_local_recipe();
        let frozen = palette(&f.s, &f.target);
        let accepted = model(&f.s, &f.target);
        let raw = raw_bits(&f.s, &f.target);
        f.s = reopen(&f.s);
        assert_eq!(palette(&f.s, &f.target), frozen);
        assert_eq!(model(&f.s, &f.target), accepted);
        let payload = if command == "apply_reference_spectra" {
            request
        } else {
            json!({"target_sample_id":f.target})
        };
        call(&mut f.s, command, payload);
        assert!(palette(&f.s, &f.target).is_null(), "{command}");
        let fitted = model(&f.s, &f.target);
        assert_eq!(fitted.source_channels, accepted.source_channels);
        assert_eq!(fitted.spectral_background, accepted.spectral_background);
        assert_eq!(
            fitted.matrix,
            vec![vec![1.], vec![0.25], vec![0.], vec![0.]]
        );
        for (event, expected) in [110. / 1.0625, 220. / 1.0625].into_iter().enumerate() {
            assert!(
                (sample(&f.s, &f.target).data().columns[4][event] as f64 - expected).abs() < 1e-5
            );
        }
        assert!(palette(&reopen(&f.s), &f.target).is_null());
        call(&mut f.s, "undo_compensation", json!({}));
        assert_eq!(palette(&f.s, &f.target), frozen);
        assert_eq!(model(&f.s, &f.target), accepted);
        call(&mut f.s, "redo_compensation", json!({}));
        assert!(palette(&f.s, &f.target).is_null());
        assert_eq!(raw_bits(&f.s, &f.target), raw);
    }
}

#[test]
fn failed_local_reference_fits_preserve_copied_origin_and_accepted_model() {
    for command in [
        "apply_reference_spectra",
        "refresh_reference_spectra",
        "resume_reference_spectra",
    ] {
        let (mut f, mut request, control, gate) = copied_with_paused_local_recipe();
        // An unavailable required background makes the fit invalid, distinct
        // from the supported empty-source result that clears accepted arrays.
        request["input"]["background"] = json!({"sample_id":control,"gate_id":gate});
        request["input"]["active_unstained_sample_id"] = json!(control);
        call(&mut f.s, "apply_reference_spectra", request.clone());
        let source = f.target_config["members"][1]["sample_id"]
            .as_str()
            .unwrap()
            .to_owned();
        sample_copy(&mut f.s, &source, &f.target, "all");
        let frozen = palette(&f.s, &f.target);
        let accepted = model(&f.s, &f.target);
        call(&mut f.s, "select_sample", json!({"id":control}));
        call(
            &mut f.s,
            "set_gate",
            json!({"id":gate,"shape":{"type":"range","min":500,"max":600}}),
        );
        assert_eq!(palette(&f.s, &f.target), frozen);
        let before = f.s.export_project().unwrap();
        let payload = if command == "apply_reference_spectra" {
            request
        } else {
            json!({"target_sample_id":f.target})
        };
        let result = f.s.dispatch(command, payload);
        if command == "refresh_reference_spectra" {
            result.unwrap();
            assert_eq!(
                sample(&f.s, &f.target)
                    .reference_spectra
                    .as_ref()
                    .unwrap()
                    .status,
                flow_core::auto_compensation_live::FitStatus::Invalid
            );
        } else {
            assert!(result.is_err(), "{command}");
            assert_eq!(f.s.export_project().unwrap(), before);
        }
        assert_eq!(palette(&f.s, &f.target), frozen);
        assert_eq!(model(&f.s, &f.target), accepted);
        f.s = reopen(&f.s);
        assert_eq!(palette(&f.s, &f.target), frozen);
        assert_eq!(model(&f.s, &f.target), accepted);
    }
}

#[test]
fn sample_copy_freezes_all_owner_alternatives_and_reopened_aggregate_copy_retains_selection() {
    for initial_scope in ["all", "reference"] {
        for aggregate_scope in ["all", "reference"] {
            let mut f = setup();
            f.target_config["members"][1]["disabled_sources"] = json!(["B"]);
            configure_target(&mut f);
            let source = f.target.clone();
            let source_model = model(&f.s, &source);
            let target = independent(&mut f);
            let raw = raw_bits(&f.s, &target);
            sample_copy(&mut f.s, &source, &target, initial_scope);
            let frozen = palette(&f.s, &target);
            expect_beads(&frozen, &["B"], &["A", "AF-beads"]);
            assert_eq!(frozen["origin"]["kind"], "sample");
            assert_eq!(frozen["origin"]["id"], source);
            assert_eq!(names(&f.s, &target), vec!["A", "AF-beads"]);
            assert_pair(&f.s, &target, 60.);
            assert_eq!(model(&f.s, &source), source_model);
            f.s = reopen(&f.s);
            assert_eq!(palette(&f.s, &target), frozen);
            f.target = target.clone();
            copy(&mut f, aggregate_scope);
            expect_beads(&palette(&f.s, &target), &["B"], &["A", "AF-beads"]);
            assert_eq!(names(&f.s, &target), vec!["A", "AF-beads"]);
            assert_pair(&f.s, &target, 60.);
            assert_eq!(raw_bits(&f.s, &target), raw);
            assert_eq!(model(&f.s, &source), source_model);
        }
    }
}

#[test]
fn residual_copy_freezes_native_recipient_palette_before_detachment_and_keeps_it_on_recopy() {
    let mut f = setup();
    f.target_config["members"][1]["disabled_sources"] = json!(["AF-beads"]);
    configure_target(&mut f);
    let before = model(&f.s, &f.target);
    let raw = raw_bits(&f.s, &f.target);
    assert!(palette(&f.s, &f.target).is_null());
    copy(&mut f, "residual");
    assert!(sample(&f.s, &f.target).spectral_control.is_none());
    let frozen = palette(&f.s, &f.target);
    expect_beads(&frozen, &["AF-beads"], &["A", "B"]);
    assert_eq!(model(&f.s, &f.target).matrix, before.matrix);
    assert_eq!(
        model(&f.s, &f.target).spectral_background,
        before.spectral_background
    );
    assert_pair(&f.s, &f.target, 60.);
    f.s = reopen(&f.s);
    sample_copy(&mut f.s, &f.source_donor, &f.target, "residual");
    let after = palette(&f.s, &f.target);
    assert_eq!(
        palette_metadata(after.clone()),
        palette_metadata(frozen.clone())
    );
    assert_eq!(after["frozen"]["sources"], frozen["frozen"]["sources"]);
    let axes = after["frozen"]["residual_names"].as_array().unwrap();
    let a = axes.iter().position(|v| v == "A").unwrap();
    let b = axes.iter().position(|v| v == "B").unwrap();
    assert_eq!(frozen["frozen"]["residual_matrix"][b][a], json!(0.2));
    // The source displays only A, but its original A/B reference domain still
    // owns B<-A=.2. Residual-only paste includes that hidden source coefficient.
    assert_eq!(after["frozen"]["residual_matrix"][b][a], json!(0.2));
    assert_pair(&f.s, &f.target, 60.);
    copy(&mut f, "all");
    assert_eq!(names(&f.s, &f.target), vec!["A", "B"]);
    expect_beads(&palette(&f.s, &f.target), &["AF-beads"], &["A", "B"]);
    assert_eq!(
        model(&f.s, &f.target)
            .spectral_background
            .unwrap()
            .detector_values,
        vec![5., 6., 7., 8.]
    );
    assert_pair(&f.s, &f.target, 60.);
    assert_eq!(raw_bits(&f.s, &f.target), raw);
}

#[test]
fn frozen_palette_compares_inactive_owners_and_disabled_dyes_before_preserving_flags() {
    for difference in ["owner_name", "inactive_af", "disabled_dye"] {
        let mut f = setup();
        f.target_config["members"][1]["disabled_sources"] = json!(["B"]);
        configure_target(&mut f);
        let source = f.target.clone();
        let target = independent(&mut f);
        sample_copy(&mut f.s, &source, &target, "all");
        if difference == "owner_name" {
            f.source_config["local_library"][1]["entry"]["title"] = json!("New cells");
        } else if difference == "inactive_af" {
            f.source_config["sources"][2]["source_name"] = json!("AF-new-cells");
            f.source_config["local_library"][1]["entry"]["spectra"][0]["source"] =
                json!(channel("AF-new-cells"));
        } else {
            f.source_config["sources"].as_array_mut().unwrap().remove(1);
            f.source_config["members"][0]["own_sources"] = json!(["A"]);
            f.source_config["members"][0]["disabled_sources"] = json!(["AF-beads"]);
        }
        call(
            &mut f.s,
            "configure_spectral_specimen",
            f.source_config.clone(),
        );
        f.s = reopen(&f.s);
        f.target = target.clone();
        copy(&mut f, "all");
        let context = palette(&f.s, &target);
        assert_eq!(
            context["active_owner"],
            if difference == "owner_name" {
                "New cells"
            } else {
                "Cells"
            }
        );
        assert_eq!(context["disabled_sources"], json!([]));
        let af = if difference == "inactive_af" {
            "AF-new-cells"
        } else {
            "AF-cells"
        };
        let expected = if difference == "disabled_dye" {
            vec!["A", af]
        } else {
            vec!["A", "B", af]
        };
        assert_eq!(names(&f.s, &target), expected, "{difference}");
        let target_data = sample(&f.s, &target).data();
        let af_index = target_data
            .channels
            .iter()
            .position(|c| c.name == af)
            .unwrap();
        assert!(!target_data.unavailable_channels.contains_key(&af_index));
        assert_eq!(&target_data.columns[af_index][..2], &[40., 80.]);
        for index in target_data.unavailable_channels.keys() {
            assert!(target_data.columns[*index].is_empty());
        }
    }
}

#[test]
fn renamed_then_removed_source_group_does_not_rewrite_or_invalidate_frozen_context() {
    let mut f = setup();
    f.target_config["members"][1]["disabled_sources"] = json!(["B"]);
    configure_target(&mut f);
    let source = f.target.clone();
    let target = independent(&mut f);
    sample_copy(&mut f.s, &source, &target, "all");
    let frozen = palette(&f.s, &target);
    let accepted = model(&f.s, &target);
    f.target_config["name"] = json!("Renamed origin");
    f.target_config["local_library"][0]["entry"]["title"] = json!("Renamed beads");
    configure_target(&mut f);
    assert_eq!(palette(&f.s, &target), frozen);
    assert_eq!(model(&f.s, &target), accepted);
    call(
        &mut f.s,
        "remove_spectral_specimen",
        json!({"id":f.target_config["id"]}),
    );
    f.s = reopen(&f.s);
    assert_eq!(palette(&f.s, &target), frozen);
    assert_eq!(model(&f.s, &target), accepted);
    f.target = target.clone();
    copy(&mut f, "reference");
    expect_beads(&palette(&f.s, &target), &["B"], &["A", "AF-beads"]);
    assert_pair(&f.s, &target, 60.);
}

#[test]
fn copied_context_participates_in_history_and_clears_with_model_or_ordinary_replacement() {
    for replacement in ["reset", "ordinary_copy", "ordinary_edit"] {
        let mut f = setup();
        let source = f.target.clone();
        let target = independent(&mut f);
        let raw = raw_bits(&f.s, &target);
        sample_copy(&mut f.s, &source, &target, "all");
        let frozen = palette(&f.s, &target);
        expect_beads(&frozen, &["B", "AF-beads"], &["A"]);
        let accepted = model(&f.s, &target);
        call(&mut f.s, "undo_compensation", json!({}));
        assert!(palette(&f.s, &target).is_null());
        assert!(sample(&f.s, &target).compensation_state.is_none());
        call(&mut f.s, "redo_compensation", json!({}));
        assert_eq!(palette(&f.s, &target), frozen);
        f.s = reopen(&f.s);
        let ordinary =
            json!({"channels":[0,1],"method":"compensation","matrix":[[1.,0.],[0.2,1.]]});
        if replacement == "ordinary_copy" {
            let ordinary_source = independent(&mut f);
            call(&mut f.s, "compensate", ordinary);
            sample_copy(&mut f.s, &ordinary_source, &target, "all");
        } else {
            call(&mut f.s, "select_sample", json!({"id":target}));
            if replacement == "reset" {
                call(&mut f.s, "reset_compensation", json!({}));
            } else {
                call(&mut f.s, "compensate", ordinary);
            }
        }
        assert!(palette(&f.s, &target).is_null(), "{replacement}");
        assert!(palette(&reopen(&f.s), &target).is_null());
        call(&mut f.s, "undo_compensation", json!({}));
        assert_eq!(palette(&f.s, &target), frozen, "{replacement}");
        assert_eq!(model(&f.s, &target), accepted);
        call(&mut f.s, "redo_compensation", json!({}));
        assert!(palette(&f.s, &target).is_null());
        assert_eq!(raw_bits(&f.s, &target), raw);
    }
}

#[test]
fn pending_member_with_matching_output_names_does_not_invent_accepted_selection_history() {
    let mut f = setup();
    let source = f.target.clone();
    let accepted = model(&f.s, &source);
    f.target_config["members"][1]["auto_update"] = json!(false);
    f.target_config["members"][1]["active_unstained_owner"] =
        json!({"kind":"library","setup_id":"dst-cells"});
    f.target_config["members"][1]["disabled_sources"] = json!(["B", "AF-cells"]);
    configure_target(&mut f);
    assert!(
        sample(&f.s, &source)
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
    assert_eq!(model(&f.s, &source), accepted);
    let target = independent(&mut f);
    sample_copy(&mut f.s, &source, &target, "all");
    assert_eq!(model(&f.s, &target), accepted);
    assert!(palette(&f.s, &target).is_null());
    assert!(palette(&reopen(&f.s), &target).is_null());
}
