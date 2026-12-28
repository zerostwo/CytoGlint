//! Aggregate clipboard sources must not borrow the first member's effective model.
use flow_core::{
    experiment_hierarchy::ControlBinding,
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
fn data(reordered: bool) -> Dataset {
    let (names, columns) = if reordered {
        (
            vec!["D1", "Extra", "D0"],
            vec![vec![60., 30.], vec![99., 49.5], vec![104., 52.]],
        )
    } else {
        (vec!["D0", "D1"], vec![vec![104., 52.], vec![60., 30.]])
    };
    Dataset {
        name: "Specimen paste oracle".into(),
        channels: names.into_iter().map(channel).collect(),
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload).unwrap()
}
fn select(s: &mut Session, id: &str) {
    call(s, "select_sample", json!({"id":id}));
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn copy(
    s: &mut Session,
    kind: &str,
    specimen: &str,
    targets: &[&str],
    scope: &str,
) -> Result<Value, String> {
    s.dispatch(
        "copy_specimen_compensation",
        json!({"source_kind":kind,"specimen_id":specimen,"target_ids":targets,"scope":scope}),
    )
}
struct Fixture {
    s: Session,
    id: String,
    config: Value,
    donors: Vec<String>,
    target: String,
}
fn setup() -> Fixture {
    let mut s = Session::default();
    let mut donors = Vec::new();
    for (name, values) in [("A", [1., 0.4]), ("A", [1., 0.2]), ("B", [0.1, 1.])] {
        s.add_dataset(data(false)).unwrap();
        donors.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1],"matrix":values.map(|v|vec![v]),"method":"ls","source_channels":[channel(name)]}),
        );
    }
    s.add_dataset(data(true)).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[2,0],"matrix":[[1.,0.3],[0.25,1.]],"method":"wls","weights":[2.,5.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.05],[0.1,1.]]}),
    );
    let mut config = json!({"name":"Canonical selection","detectors":["D0","D1"],"sources":[{"source_name":"A","donor_id":donors[1],"role":"dye"},{"source_name":"B","donor_id":donors[2],"role":"dye"}],"members":[{"sample_id":donors[0],"own_sources":["A"]},{"sample_id":donors[1],"own_sources":["A"]},{"sample_id":donors[2],"own_sources":["B"]}],"solver":{"method":"wls","weights":[3.,7.]}});
    call(&mut s, "configure_spectral_specimen", config.clone());
    let id = s.spectral_specimens[0].id.clone();
    config["id"] = json!(id);
    for (donor, source, target, percent) in [
        (&donors[0], 2, 3, 35),
        (&donors[1], 2, 3, 15),
        (&donors[2], 3, 2, 7),
    ] {
        select(&mut s, donor);
        call(
            &mut s,
            "quick_compensate",
            json!({"source":source,"target":target,"percent":percent}),
        );
    }
    config["members"][0]["auto_update"] = json!(false);
    config["members"][0]["disabled_sources"] = json!(["B"]);
    call(&mut s, "configure_spectral_specimen", config.clone());
    Fixture {
        s,
        id,
        config,
        donors,
        target,
    }
}
fn check(s: &Session, target: &str, scope: &str) {
    let sample = sample(s, target);
    let model = sample.compensation_state.as_ref().unwrap();
    let (ab, ba, weights) = if scope == "residual" {
        (0.3, 0.25, vec![2., 5.])
    } else {
        (0.1, 0.2, vec![3., 7.])
    };
    let (rab, rba) = if scope == "reference" {
        (0.05, 0.1)
    } else {
        (0.07, 0.15)
    };
    assert_eq!(model.channels, vec![2, 0]);
    assert_eq!(model.method, "wls");
    assert_eq!(model.weights, Some(weights));
    assert_eq!(model.matrix, vec![vec![1., ab], vec![ba, 1.]]);
    assert_eq!(
        model.residual_matrix,
        Some(vec![vec![1., rab], vec![rba, 1.]])
    );
    for event in 0..2 {
        let x = sample.original.columns[2][event] as f64;
        let y = sample.original.columns[0][event] as f64;
        let a = (x - ab * y) / (1. - ab * ba);
        let b = (y - ba * x) / (1. - ab * ba);
        let corrected = [
            (a - rab * b) / (1. - rab * rba),
            (b - rba * a) / (1. - rab * rba),
        ];
        for (name, value) in ["A", "B"].into_iter().zip(corrected) {
            let channel = sample
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap();
            assert!(
                (sample.data().columns[channel][event] as f64 - value).abs() < 1e-5,
                "{scope} {name} event{event}"
            );
        }
    }
    assert_eq!(sample.data().columns[1], vec![99., 49.5]);
}

#[test]
fn global_selected_columns_and_residuals_ignore_first_member_owned_overrides_and_pending_view() {
    for scope in ["all", "reference", "residual"] {
        let mut f = setup();
        let first = sample(&f.s, &f.donors[0]);
        assert_eq!(first.compensation_state.as_ref().unwrap().matrix[1][0], 0.4);
        assert!(first.spectral_control.as_ref().unwrap().needs_update);
        let sources = f
            .donors
            .iter()
            .map(|id| serde_json::to_value(sample(&f.s, id)).unwrap())
            .collect::<Vec<_>>();
        let groups = f.s.spectral_specimens.clone();
        copy(&mut f.s, "spectral_specimen", &f.id, &[&f.target], scope).unwrap();
        check(&f.s, &f.target, scope);
        assert_eq!(f.s.spectral_specimens, groups);
        assert_eq!(
            sources,
            f.donors
                .iter()
                .map(|id| serde_json::to_value(sample(&f.s, id)).unwrap())
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn aggregate_copy_history_reopen_and_later_source_edits_keep_independent_target() {
    let mut f = setup();
    let before = sample(&f.s, &f.target).compensation_state.clone();
    copy(&mut f.s, "spectral_specimen", &f.id, &[&f.target], "all").unwrap();
    check(&f.s, &f.target, "all");
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(sample(&f.s, &f.target).compensation_state, before);
    call(&mut f.s, "redo_compensation", json!({}));
    check(&f.s, &f.target, "all");
    select(&mut f.s, &f.donors[1]);
    call(
        &mut f.s,
        "quick_compensate",
        json!({"source":2,"target":3,"percent":25}),
    );
    check(&f.s, &f.target, "all");
    let mut reopened = Session::default();
    reopened
        .import_project(&f.s.export_project().unwrap())
        .unwrap();
    check(&reopened, &f.target, "all");
}

#[test]
fn aggregate_copy_native_recipient_detaches_membership_without_moving_hierarchy() {
    let mut f = setup();
    f.config["members"]
        .as_array_mut()
        .unwrap()
        .push(json!({"sample_id":f.target}));
    call(&mut f.s, "configure_spectral_specimen", f.config.clone());
    let hierarchy = serde_json::to_value(f.s.resolved_experiment_hierarchy()).unwrap();
    let before = f.s.spectral_specimens.clone();
    copy(&mut f.s, "spectral_specimen", &f.id, &[&f.target], "all").unwrap();
    assert!(sample(&f.s, &f.target).spectral_control.is_none());
    assert!(!f.s.spectral_specimens[0]
        .config
        .members
        .iter()
        .any(|m| m.sample_id == f.target));
    assert_eq!(
        serde_json::to_value(f.s.resolved_experiment_hierarchy()).unwrap(),
        hierarchy
    );
    check(&f.s, &f.target, "all");
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(f.s.spectral_specimens, before);
    assert!(sample(&f.s, &f.target).spectral_control.is_some());
}

#[test]
fn mixed_target_aggregate_copy_failure_is_atomic() {
    let mut f = setup();
    let mut missing = data(false);
    missing.channels[1].name = "Absent detector".into();
    f.s.add_dataset(missing).unwrap();
    let bad = f.s.active_id.clone().unwrap();
    let before = f.s.export_project().unwrap();
    let history = format!("{:?}", f.s.compensation_history);
    assert!(copy(
        &mut f.s,
        "spectral_specimen",
        &f.id,
        &[&f.target, &bad],
        "all"
    )
    .is_err());
    assert_eq!(f.s.export_project().unwrap(), before);
    assert_eq!(format!("{:?}", f.s.compensation_history), history);
    assert!(copy(
        &mut f.s,
        "spectral_specimen",
        &f.id,
        &[&f.target, &f.donors[0]],
        "all"
    )
    .is_err());
    assert_eq!(f.s.export_project().unwrap(), before);
}

fn library_config() -> Value {
    json!({"name":"Library only","detectors":["D0","D1"],"sources":[{"source_name":"A","selection":{"kind":"library","setup_id":"library-a"},"role":"dye"},{"source_name":"B","selection":{"kind":"library","setup_id":"library-b"},"role":"dye"}],"members":[],"solver":{"method":"ls"},"local_library":[{"setup_id":"library-a","entry":{"id":"entry-a","revision":1,"title":"A","role":"dye","material":"cells","detectors":["D0","D1"],"spectra":[{"source":channel("A"),"values":[1.,0.2],"normalization":"peak"}]}},{"setup_id":"library-b","entry":{"id":"entry-b","revision":1,"title":"B","role":"dye","material":"cells","detectors":["D0","D1"],"spectra":[{"source":channel("B"),"values":[0.1,1.],"normalization":"peak"}]}}]})
}

#[test]
fn library_only_aggregate_with_zero_members_is_a_valid_source() {
    let mut s = Session::default();
    s.add_dataset(data(false)).unwrap();
    let target = s.active_id.clone().unwrap();
    let config = library_config();
    call(&mut s, "configure_spectral_specimen", config);
    let id = s.spectral_specimens[0].id.clone();
    copy(&mut s, "spectral_specimen", &id, &[&target], "all").unwrap();
    let model = sample(&s, &target).compensation_state.as_ref().unwrap();
    assert_eq!(model.matrix, vec![vec![1., 0.1], vec![0.2, 1.]]);
    assert_eq!(
        model.residual_matrix,
        Some(vec![vec![1., 0.], vec![0., 1.]])
    );
}

#[test]
fn ordinary_specimen_copy_uses_bound_authority_not_first_workspace_sample() {
    let mut s = Session::default();
    let mut ids = Vec::new();
    for spill in [0.4, 0.2, 0.0] {
        s.add_dataset(data(false)).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.,0.1],[spill,1.]],"method":"compensation"}),
        );
    }
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":ids[1]}),
    );
    call(
        &mut s,
        "rename_experiment_node",
        json!({"name":"Physical ordinary controls"}),
    );
    let hierarchy = s.resolved_experiment_hierarchy();
    let node = hierarchy
        .nodes
        .iter()
        .find(
            |n| matches!(&n.control,Some(ControlBinding::Ordinary{source_id})if source_id==&ids[1]),
        )
        .unwrap()
        .id
        .clone();
    // Ordinary rosters currently require exactly their registered source;
    // the workspace's first sample is deliberately a different matrix.
    assert_ne!(s.samples[0].id, ids[1]);
    copy(&mut s, "ordinary_specimen", &node, &[&ids[2]], "all").unwrap();
    assert_eq!(
        sample(&s, &ids[2])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0.1], vec![0.2, 1.]]
    );
    assert_eq!(
        sample(&s, &ids[2]).compensation_source_id.as_deref(),
        Some(ids[1].as_str())
    );
}

fn calibration(gains: [f64; 2]) -> Value {
    json!({"instrument_type":"copy-test","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D0":gains[0],"D1":gains[1]}})
}

#[test]
fn calibrated_aggregate_uses_common_and_destination_basis_not_first_recipient_basis() {
    let mut f = setup();
    f.s.add_dataset(data(false)).unwrap();
    let common_target = f.s.active_id.clone().unwrap();
    f.config["target_calibration"] = calibration([400., 100.]);
    f.config["calibration_workflow"] = json!({"samples":{
        f.donors[0].clone():calibration([100.,400.]),
        f.donors[1].clone():calibration([100.,100.]),
        f.donors[2].clone():calibration([100.,100.]),
        f.target.clone():calibration([100.,200.]),
        common_target.clone():calibration([400.,100.])
    },"qc_sources":{},"qc_backgrounds":[]});
    call(&mut f.s, "configure_spectral_specimen", f.config.clone());
    let source_before = f
        .donors
        .iter()
        .map(|id| serde_json::to_value(sample(&f.s, id)).unwrap())
        .collect::<Vec<_>>();
    copy(
        &mut f.s,
        "spectral_specimen",
        &f.id,
        &[&f.target, &common_target],
        "all",
    )
    .unwrap();
    for (target, ab, ba) in [(&f.target, 0.05, 0.4), (&common_target, 0.4, 0.05)] {
        let target = sample(&f.s, target);
        let model = target.compensation_state.as_ref().unwrap();
        for (a, b) in model.matrix.iter().flatten().zip([1., ab, ba, 1.]) {
            assert!((a - b).abs() < 1e-10);
        }
        let raw_index = |name: &str| {
            target
                .original
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap()
        };
        let output_index = |name: &str| {
            target
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap()
        };
        for event in 0..2 {
            let x = target.original.columns[raw_index("D0")][event] as f64;
            let y = target.original.columns[raw_index("D1")][event] as f64;
            let a = (x - ab * y) / (1. - ab * ba);
            let b = (y - ba * x) / (1. - ab * ba);
            for (name, expected) in [
                ("A", (a - 0.07 * b) / (1. - 0.07 * 0.15)),
                ("B", (b - 0.15 * a) / (1. - 0.07 * 0.15)),
            ] {
                assert!(
                    (target.data().columns[output_index(name)][event] as f64 - expected).abs()
                        < 1e-5
                );
            }
        }
    }
    assert_eq!(
        source_before,
        f.donors
            .iter()
            .map(|id| serde_json::to_value(sample(&f.s, id)).unwrap())
            .collect::<Vec<_>>()
    );
}

#[test]
fn explicitly_bound_empty_physical_control_roster_cannot_copy() {
    let mut s = Session::default();
    s.add_dataset(data(false)).unwrap();
    let target = s.active_id.clone().unwrap();
    let mut config = library_config();
    config["organization"] =
        json!({"mode":"bind","name":"Empty physical controls","sample_ids":[]});
    call(&mut s, "configure_spectral_specimen", config);
    let id = s.spectral_specimens[0].id.clone();
    let before = s.export_project().unwrap();
    let error = copy(&mut s, "spectral_specimen", &id, &[&target], "all").unwrap_err();
    assert!(error.contains("no samples"), "{error}");
    assert_eq!(s.export_project().unwrap(), before);
    let view = s.view().unwrap();
    let source = view["compensation_copy_sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|source| source["id"] == id)
        .unwrap();
    assert_eq!(source["can_copy"], false);
}

#[test]
fn pending_unselected_physical_control_blocks_aggregate_copy_atomically() {
    let mut f = setup();
    let mut raw = data(false);
    raw.name = "Unused source fit".into();
    raw.columns = vec![
        vec![9., 10., 11., 12., 109., 110., 111., 112.],
        vec![9., 10., 11., 12., 49., 50., 51., 52.],
    ];
    f.s.add_dataset(raw).unwrap();
    let raw = f.s.active_id.clone().unwrap();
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
    call(
        &mut f.s,
        "apply_reference_spectra",
        json!({"input":{"target_sample_id":f.donors[0],"detectors":["D0","D1"],"controls":[{"source":channel("A"),"sample_id":raw,"positive_gate_id":gates[1],"negative":{"sample_id":raw,"gate_id":gates[0]}}]},"unmixing":{"method":"ls"}}),
    );
    call(
        &mut f.s,
        "set_reference_spectra_auto_update",
        json!({"target_sample_id":f.donors[0],"enabled":false}),
    );
    f.config["organization"] =
        json!({"mode":"bind","name":"All physical controls","sample_ids":f.donors});
    call(&mut f.s, "configure_spectral_specimen", f.config.clone());
    select(&mut f.s, &raw);
    call(
        &mut f.s,
        "set_gate",
        json!({"id":gates[1],"shape":{"type":"range","min":200,"max":220}}),
    );
    assert!(
        sample(&f.s, &f.donors[0])
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    let before = f.s.export_project().unwrap();
    let history = format!("{:?}", f.s.compensation_history);
    let error = copy(&mut f.s, "spectral_specimen", &f.id, &[&f.target], "all").unwrap_err();
    assert!(error.contains("pending"), "{error}");
    assert_eq!(f.s.export_project().unwrap(), before);
    assert_eq!(format!("{:?}", f.s.compensation_history), history);
}

#[test]
fn residual_only_aggregate_copy_needs_output_identity_not_shared_raw_detector_names() {
    let mut f = setup();
    let mut data = data(false);
    data.channels[0].name = "Other detector X".into();
    data.channels[1].name = "Other detector Y".into();
    f.s.add_dataset(data).unwrap();
    let target = f.s.active_id.clone().unwrap();
    call(
        &mut f.s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.2],[0.1,1.]],"method":"wls","weights":[4.,6.],"source_channels":[channel("B"),channel("A")],"residual_matrix":[[1.,0.3],[0.4,1.]]}),
    );
    let before = sample(&f.s, &target).compensation_state.clone().unwrap();
    copy(&mut f.s, "spectral_specimen", &f.id, &[&target], "residual").unwrap();
    let target = sample(&f.s, &target);
    let model = target.compensation_state.as_ref().unwrap();
    let mut expected = before;
    expected.residual_matrix = Some(vec![vec![1., 0.15], vec![0.07, 1.]]);
    assert_eq!(model, &expected);
    for event in 0..2 {
        let x = target.original.columns[0][event] as f64;
        let y = target.original.columns[1][event] as f64;
        let b = (x - 0.2 * y) / 0.98;
        let a = (y - 0.1 * x) / 0.98;
        let corrected = [
            (b - 0.15 * a) / (1. - 0.15 * 0.07),
            (a - 0.07 * b) / (1. - 0.15 * 0.07),
        ];
        for (index, value) in corrected.into_iter().enumerate() {
            assert!((target.data().columns[index + 2][event] as f64 - value).abs() < 1e-5);
        }
    }
}

fn spectral_control_with_held_ordinary_recipe() -> (Session, String, String) {
    use flow_core::auto_compensation_live::FitStatus;
    let mut s = Session::default();
    let mut controls = Vec::new();
    let mut references = Vec::new();
    for source in 0..2 {
        let mut raw = data(false);
        raw.columns = (0..2)
            .map(|detector| {
                (0..8)
                    .map(|event| {
                        let signal = if event < 4 {
                            0.
                        } else if detector == source {
                            100.
                        } else if source == 0 {
                            20.
                        } else {
                            10.
                        };
                        signal + [9., 10., 11., 12.][event % 4]
                    })
                    .collect()
            })
            .collect();
        s.add_dataset(raw).unwrap();
        let raw = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":plot,"kind":"histogram","settings":{"x":source,"y":source,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
        );
        let mut gates = Vec::new();
        for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
            call(
                &mut s,
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            );
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"parameter":format!("D{source}"),"sample_id":raw,"positive_gate_id":gates[1],"negative_gate_id":gates[0],"statistic":"median"}));
        references.push(json!({"source":channel(if source==0 {"A"} else {"B"}),"sample_id":raw,"positive_gate_id":gates[1],"negative":{"sample_id":raw,"gate_id":gates[0]}}));
    }
    s.add_dataset(data(false)).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "apply_auto_compensation",
        json!({"target_sample_id":donor,"controls":controls}),
    );
    call(
        &mut s,
        "apply_reference_spectra",
        json!({"input":{"target_sample_id":donor,"detectors":["D0","D1"],"controls":references},"unmixing":{"method":"ls"}}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Spectral control with retained ordinary recipe","detectors":["D0","D1"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["A","B"]}],"solver":{"method":"ls"}}),
    );
    let id = s.spectral_specimens[0].id.clone();
    let control = sample(&s, &donor);
    assert_eq!(
        control.reference_spectra.as_ref().unwrap().status,
        FitStatus::Valid
    );
    assert!(!control.reference_spectra.as_ref().unwrap().needs_update);
    let old = control.auto_compensation.as_ref().unwrap();
    assert_eq!(old.status, FitStatus::Invalid);
    assert!(old
        .error
        .as_ref()
        .unwrap()
        .contains("Clear the spectral model"));
    (s, donor, id)
}

#[test]
fn valid_spectral_control_can_copy_while_its_old_ordinary_recipe_is_held() {
    let (mut s, donor, id) = spectral_control_with_held_ordinary_recipe();
    s.add_dataset(data(false)).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, "spectral_specimen", &id, &[&target], "all").unwrap();
    assert_eq!(
        sample(&s, &target)
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0.1], vec![0.2, 1.]]
    );
    // The same selected control is also a valid individual sample copy source.
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
}

#[test]
fn detached_reference_on_unselected_physical_sample_does_not_block_current_library_aggregate() {
    let (mut s, donor, old_id) = spectral_control_with_held_ordinary_recipe();
    call(&mut s, "remove_spectral_specimen", json!({"id":old_id}));
    assert!(
        sample(&s, &donor)
            .reference_spectra
            .as_ref()
            .unwrap()
            .detached_from_specimen
    );
    let mut config = library_config();
    config["organization"] =
        json!({"mode":"bind","name":"Current library specimen","sample_ids":[donor]});
    call(&mut s, "configure_spectral_specimen", config);
    let id = s.spectral_specimens[0].id.clone();
    let old_plan = sample(&s, &donor).reference_spectra.clone();
    s.add_dataset(data(false)).unwrap();
    let target = s.active_id.clone().unwrap();
    copy(&mut s, "spectral_specimen", &id, &[&target], "all").unwrap();
    assert_eq!(
        sample(&s, &target)
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0.1], vec![0.2, 1.]]
    );
    assert_eq!(sample(&s, &donor).reference_spectra, old_plan);
}
