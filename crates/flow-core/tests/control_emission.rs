use flow_core::{
    control_emission::{
        prepare_control_emission, prepare_reference_inputs, ControlEmissionRequest,
        EmissionRangePolicy,
    },
    model::{Channel, Dataset},
    numerics::Transform,
    plots::gate_masks,
    reference_spectra_session::{ReferenceInput, ReferenceNormalization},
    session::Session,
};
use serde_json::json;

fn fixture() -> (Session, String) {
    let mut s = Session::default();
    let id = add_stain_control(&mut s);
    (s, id)
}

fn add_stain_control(s: &mut Session) -> String {
    s.add_dataset(Dataset {
        name: "Emission transaction fixture".into(),
        channels: ["D1-A", "D2-A", "D1-H", "FSC-A"]
            .into_iter()
            .map(|n| Channel {
                name: n.into(),
                label: n.into(),
                range: 1000.,
            })
            .collect(),
        columns: vec![
            vec![0., 10., 15., 20., 100., 150., 200., 300.],
            vec![200., 10., 300., 15., 20., 100., 150., 0.],
            vec![1.; 8],
            vec![500.; 8],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    })
    .unwrap();
    s.dispatch("create_plot",json!({"name":"Stain","kind":"histogram","settings":{
        "x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let hist = s.active().unwrap().active_plot_id.clone().unwrap();
    let mut gates = vec![];
    for (name, lo, hi) in [("Negative", 10., 20.), ("Positive", 100., 200.)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":hist,"name":name,"shape":{"type":"range","min":lo,"max":hi}}),
        )
        .unwrap();
        gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    s.dispatch("create_plot",json!({"name":"Inspect D2","kind":"density","settings":{
        "x":0,"y":1,"x_transform":{"type":"linear"},"y_transform":{"type":"asinh","cofactor":10.},"max_points":100}})).unwrap();
    let inspection = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("create_plot",json!({"name":"Spectrum","kind":"spectrum","spectrum":{
        "detectors":["D1-A","D2-A"],"family":"area","mode":"original","y_transform":{"type":"linear"},"y_range":[0.,300.],
        "markers":{"emission_detector":"D1-A","negative_gate_id":gates[0],"positive_gate_id":gates[1]}}})).unwrap();
    let spectrum = s.active().unwrap().active_plot_id.clone().unwrap();
    let sample = s.samples.last_mut().unwrap();
    let group_id = format!("test-control-group-{}", sample.id);
    sample.control_gate_groups.push(serde_json::from_value(json!({
        "id":group_id,"generator_version":"flowforge-spectral-control-gates-1",
        "input":{"sample_id":sample.id,"source_parameter":"D1-A","purpose":"spectral_stain","inspection_parameters":["D1-A","D2-A"]},
        "source_parameter":"D1-A","scatter_channels":null,"plot_ids":[hist,inspection,spectrum],"spectrum_plot_id":spectrum,
        "main_gate_id":null,"negative_gate_id":gates[0],"positive_gate_id":gates[1],
        "raw_geometry":{"main":null,"negative":[10.,20.],"positive":[100.,200.]},
        "manual_gate_ids":[],"auto_snap_gate_ids":gates,"report":{"fixture":true}
    })).unwrap());
    group_id
}

#[test]
fn preparing_reassignment_preserves_raw_ranges_and_metadata_identity_without_mutation() {
    let (s, id) = fixture();
    let before = s.export_project().unwrap();
    let sample = s.active().unwrap();
    let plan =
        prepare_control_emission(sample, &id, "D2-A", &Transform::Asinh { cofactor: 10. }).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(
        plan.ranges.iter().map(|r| r.raw_range).collect::<Vec<_>>(),
        vec![[10., 20.], [100., 200.]]
    );
    assert_eq!(
        plan.plots.iter().map(|p| &p.id).collect::<Vec<_>>(),
        sample.plots.iter().map(|p| &p.id).collect::<Vec<_>>()
    );
    assert_eq!(
        plan.gates.iter().map(|g| &g.id).collect::<Vec<_>>(),
        sample.gates.iter().map(|g| &g.id).collect::<Vec<_>>()
    );
    let group = &plan.groups[0];
    assert_eq!(group.input.inspection_parameters, vec!["D1-A", "D2-A"]);
    assert_eq!(
        group.raw_geometry,
        sample.control_gate_groups[0].raw_geometry
    );
    assert!(group.auto_snap_gate_ids.is_empty());
    assert_eq!(group.manual_gate_ids.len(), 2);
    let inspect = plan
        .plots
        .iter()
        .find(|p| p.id == group.plot_ids[1])
        .unwrap();
    assert_eq!((inspect.settings.x, inspect.settings.y), (0, 1));
    assert_eq!(group.inspection_source_parameter.as_deref(), Some("D1-A"));
    let masks = gate_masks(&sample.original, &plan.gates).unwrap();
    for range in &plan.ranges {
        let at = plan
            .gates
            .iter()
            .position(|g| g.id == range.gate_id)
            .unwrap();
        let expected: Vec<_> = sample.original.columns[1]
            .iter()
            .map(|v| (*v as f64) >= range.raw_range[0] && (*v as f64) <= range.raw_range[1])
            .collect();
        assert_eq!(masks[at].as_slice().unwrap(), expected);
    }
    let mut restored = s.clone();
    let sample = &mut restored.samples[0];
    sample.plots = plan.plots;
    sample.gates = plan.gates;
    sample.control_gate_groups = plan.groups;
    // This explicitly installs metadata only in the isolated test fixture. It is
    // not an application commit or a substitute for dependency reconciliation.
    let encoded = restored.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&encoded).unwrap()["version"],
        20
    );
    let mut reader = Session::default();
    reader.import_project(&encoded).unwrap();
    assert_eq!(
        reader.samples[0].control_gate_groups[0].source_parameter,
        "D2-A"
    );
    assert_eq!(
        serde_json::to_value(&reader.samples[0].original).unwrap(),
        serde_json::to_value(&s.samples[0].original).unwrap()
    );
    let mut downgraded: serde_json::Value = serde_json::from_str(&encoded).unwrap();
    downgraded["version"] = json!(19);
    let before = reader.export_project().unwrap();
    assert!(reader
        .import_project(&downgraded.to_string())
        .unwrap_err()
        .contains("version 20"));
    assert_eq!(reader.export_project().unwrap(), before);
}

#[test]
fn no_op_preserves_automatic_flags_and_fixed_transform() {
    let (s, id) = fixture();
    let sample = s.active().unwrap();
    let plan =
        prepare_control_emission(sample, &id, "D1-A", &Transform::Asinh { cofactor: 10. }).unwrap();
    assert_eq!(plan.plots, sample.plots);
    assert_eq!(plan.gates, sample.gates);
    assert_eq!(plan.groups, sample.control_gate_groups);
}

#[test]
fn wrong_family_scatter_and_processed_channels_fail_without_changing_session() {
    let (mut s, id) = fixture();
    let before = s.export_project().unwrap();
    for detector in ["D1-H", "FSC-A", "missing"] {
        assert!(
            prepare_control_emission(s.active().unwrap(), &id, detector, &Transform::Linear)
                .is_err()
        );
        assert_eq!(s.export_project().unwrap(), before);
    }
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"method":"compensation"}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    assert!(
        prepare_control_emission(s.active().unwrap(), &id, "D2-A", &Transform::Linear).is_err()
    );
    assert_eq!(s.export_project().unwrap(), before);
}

fn recipe(s: &Session, fixed: bool) -> ReferenceInput {
    let sample = s.active().unwrap();
    let group = &sample.control_gate_groups[0];
    serde_json::from_value(json!({"target_sample_id":sample.id,"detectors":["D1-A","D2-A"],
        "controls":[{"source":{"name":"Dye-A","label":"Dye","range":1000.},"sample_id":sample.id,
        "positive_gate_id":group.positive_gate_id,"negative":{"sample_id":sample.id,"gate_id":group.negative_gate_id},
        "quality_channel":"D1-A","normalization":if fixed{json!({"mode":"detector","detector":"D1-A"})}else{json!({"mode":"data_peak"})}}]})).unwrap()
}

#[test]
fn fixed_reference_follows_emission_while_peak_policy_and_manual_mode_remain_explicit() {
    let (s, id) = fixture();
    let change =
        prepare_control_emission(s.active().unwrap(), &id, "D2-A", &Transform::Linear).unwrap();
    for fixed in [true, false] {
        let mut input = recipe(&s, fixed);
        input.auto_update = false;
        let before = input.clone();
        let updated = prepare_reference_inputs(&input, std::slice::from_ref(&change)).unwrap();
        assert_eq!(input, before);
        assert!(!updated.auto_update);
        assert_eq!(updated.controls[0].quality_channel.as_deref(), Some("D2-A"));
        assert_eq!(
            updated.controls[0].normalization,
            if fixed {
                ReferenceNormalization::Detector {
                    detector: "D2-A".into(),
                }
            } else {
                ReferenceNormalization::DataPeak
            }
        );
        assert_eq!(updated.controls[0].negative, input.controls[0].negative);
        assert_eq!(updated.controls[0].source, input.controls[0].source);
    }
}

#[test]
fn reference_preparation_rejects_duplicate_changes_and_missing_detector_basis() {
    let (s, id) = fixture();
    let change =
        prepare_control_emission(s.active().unwrap(), &id, "D2-A", &Transform::Linear).unwrap();
    let mut input = recipe(&s, true);
    assert!(prepare_reference_inputs(&input, &[change.clone(), change.clone()]).is_err());
    input.detectors.retain(|n| n != "D2-A");
    assert!(prepare_reference_inputs(&input, &[change]).is_err());
}

#[test]
fn unlinked_views_and_unrelated_reference_controls_are_not_retargeted() {
    let (mut s, id) = fixture();
    let template = s.active().unwrap().plots.last().unwrap().clone();
    s.dispatch("duplicate_plot", json!({"plot_id":template.id}))
        .unwrap();
    let change =
        prepare_control_emission(s.active().unwrap(), &id, "D2-A", &Transform::Linear).unwrap();
    // Both linked Spectrum copies must move together to stay valid.
    assert!(change
        .plots
        .iter()
        .filter_map(|p| p.spectrum.as_ref())
        .all(|c| c.markers.as_ref().unwrap().emission_detector == "D2-A"));
    let mut input = recipe(&s, true);
    input.controls[0].sample_id = "other-control".into();
    assert_eq!(prepare_reference_inputs(&input, &[change]).unwrap(), input);
}

#[test]
fn staged_gate_and_recipe_changes_recompute_reference_and_background_units_together() {
    let (mut s, id) = fixture();
    let original_id = s.active_id.clone().unwrap();
    let mut input = recipe(&s, true);
    let mut background = s.samples[0].original.clone();
    background.name = "Independent background".into();
    background.columns = vec![
        vec![9., 10., 11.],
        vec![24., 25., 26.],
        vec![1.; 3],
        vec![500.; 3],
    ];
    s.add_dataset(background).unwrap();
    let background_id = s.active_id.clone().unwrap();
    s.dispatch(
        "create_plot",
        json!({"kind":"histogram","settings":{"x":0,"y":0,
        "x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    )
    .unwrap();
    let p = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":p,"name":"Background","shape":{"type":"range","min":0.,"max":1000.}}),
    )
    .unwrap();
    input.background=Some(serde_json::from_value(json!({"sample_id":background_id,"gate_id":s.active().unwrap().gates.last().unwrap().id})).unwrap());
    let before = s
        .dispatch(
            "calculate_reference_spectra",
            json!({"input":input,"unmixing":{"method":"ls"}}),
        )
        .unwrap();
    assert_eq!(before["background"]["normalization_indices"], json!([0]));
    assert_eq!(before["background"]["output_addback"], json!([10.]));
    let selected = s.samples.iter().position(|s| s.id == original_id).unwrap();
    let change =
        prepare_control_emission(&s.samples[selected], &id, "D2-A", &Transform::Linear).unwrap();
    let updated = prepare_reference_inputs(&input, std::slice::from_ref(&change)).unwrap();
    // Install only in this isolated fixture to exercise the existing independent
    // refit path. The application still needs an atomic mixed-domain commit.
    s.samples[selected].plots = change.plots;
    s.samples[selected].gates = change.gates;
    s.samples[selected].control_gate_groups = change.groups;
    let after = s
        .dispatch(
            "calculate_reference_spectra",
            json!({"input":updated,"unmixing":{"method":"ls"}}),
        )
        .unwrap();
    assert_eq!(after["background"]["normalization_indices"], json!([1]));
    assert_eq!(after["background"]["output_addback"], json!([25.]));
    let estimate = &after["controls"][0]["estimate"];
    // Direct enumeration: new Neg selects rows1,3,4, new Pos rows0,5,6.
    assert_eq!(estimate["positive_center"], json!([150., 150.]));
    assert_eq!(estimate["negative_center"], json!([20., 15.]));
    assert_eq!(estimate["spectrum"], json!([130. / 135., 1.]));
}

#[test]
fn regeneration_preserves_raw_inspection_identity_after_emission_changes() {
    let bytes = include_bytes!("../../../fixtures/mock-auto-gate-fl1.fcs");
    let mut s = Session::default();
    s.add_dataset(flow_core::fcs::parse_fcs(bytes, "Control").unwrap())
        .unwrap();
    let request = json!({"sample_id":s.active_id,"source_parameter":"FL1-A","purpose":"spectral_stain","inspection_parameters":["FL2-A"]});
    s.dispatch("apply_control_gates", request).unwrap();
    let sample = s.active().unwrap();
    let group = &sample.control_gate_groups[0];
    let inspection_id = group.plot_ids[usize::from(group.main_gate_id.is_some()) + 1].clone();
    let old_plot = sample
        .plots
        .iter()
        .find(|p| p.id == inspection_id)
        .unwrap()
        .clone();
    let plan = prepare_control_emission(
        sample,
        &group.id,
        "FL2-A",
        &Transform::Asinh { cofactor: 100. },
    )
    .unwrap();
    let sample = &mut s.samples[0];
    sample.plots = plan.plots;
    sample.gates = plan.gates;
    sample.control_gate_groups = plan.groups;
    let group = &sample.control_gate_groups[0];
    let mut regenerate = serde_json::to_value(&group.input).unwrap();
    regenerate["regenerate_group_id"] = json!(group.id);
    s.dispatch("apply_control_gates", regenerate).unwrap();
    let sample = &s.samples[0];
    let inspection = sample.plots.iter().find(|p| p.id == inspection_id).unwrap();
    assert_eq!(inspection.settings, old_plot.settings);
    assert_eq!(sample.control_gate_groups[0].source_parameter, "FL2-A");
    assert_eq!(
        sample.control_gate_groups[0]
            .inspection_source_parameter
            .as_deref(),
        Some("FL1-A")
    );
    let encoded = s.export_project().unwrap();
    let mut reader = Session::default();
    reader.import_project(&encoded).unwrap();
    assert_eq!(
        reader.samples[0]
            .plots
            .iter()
            .find(|p| p.id == inspection_id)
            .unwrap()
            .settings,
        old_plot.settings
    );
}

#[test]
fn removing_last_inspection_after_emission_preserves_reopenable_control_roles() {
    for parameters in [json!(["FL2-A"]), json!(["FL1-A", "FL2-A"])] {
        let mut s = Session::default();
        s.add_dataset(
            flow_core::fcs::parse_fcs(
                include_bytes!("../../../fixtures/mock-auto-gate-fl1.fcs"),
                "Control",
            )
            .unwrap(),
        )
        .unwrap();
        s.dispatch(
            "apply_control_gates",
            json!({"sample_id":s.active_id,
            "source_parameter":"FL1-A","purpose":"spectral_stain",
            "inspection_parameters":parameters}),
        )
        .unwrap();
        let group = s.active().unwrap().control_gate_groups[0].clone();
        let inspection = group.plot_ids[group.stain_plot_index() + 1].clone();
        let plan = prepare_control_emission(
            s.active().unwrap(),
            &group.id,
            "FL2-A",
            &Transform::Asinh { cofactor: 100. },
        )
        .unwrap();
        // Install the independently prepared metadata, as in the regeneration
        // test above; deletion itself goes through the public transaction.
        s.samples[0].plots = plan.plots;
        s.samples[0].gates = plan.gates;
        s.samples[0].control_gate_groups = plan.groups;
        // Normalize the legacy active settings mirror after fixture installation.
        let mut loaded = Session::default();
        loaded.import_project(&s.export_project().unwrap()).unwrap();
        s = loaded;
        let before = s.export_project().unwrap();
        s.dispatch(
            "delete_plot",
            json!({"plot_id":inspection,"dependency_policy":"reset_populations"}),
        )
        .unwrap();
        let retained = &s.samples[0].control_gate_groups[0];
        assert!(retained.input.inspection_parameters.is_empty());
        assert!(retained.inspection_source_parameter.is_none());
        assert_eq!(retained.source_parameter, "FL2-A");
        assert_eq!(retained.positive_gate_id, group.positive_gate_id);
        let after = s.export_project().unwrap();
        let mut loaded = Session::default();
        loaded.import_project(&after).unwrap();
        assert_eq!(
            loaded.samples[0].control_gate_groups,
            s.samples[0].control_gate_groups
        );
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(s.export_project().unwrap() == before, "undo changed state");
        s.dispatch("redo_edit", json!({})).unwrap();
        assert!(s.export_project().unwrap() == after, "redo changed state");
    }
}

fn request(s: &Session, sample_id: &str, group_id: &str) -> ControlEmissionRequest {
    assert!(s.samples.iter().any(|s| s.id == sample_id));
    ControlEmissionRequest {
        sample_id: sample_id.into(),
        group_id: group_id.into(),
        detector: "D2-A".into(),
        histogram_transform: Transform::Linear,
        range_policy: EmissionRangePolicy::Preserve,
    }
}

fn histories(s: &Session) -> String {
    format!(
        "{:?}{:?}{:?}{:?}{:?}{:?}",
        s.edit_history,
        s.edit_future,
        s.edit_window_history,
        s.edit_window_future,
        s.compensation_history,
        s.compensation_future
    )
}

#[test]
fn batch_failure_after_first_owner_restores_all_metadata_and_histories() {
    let (mut s, first_group) = fixture();
    let first = s.active_id.clone().unwrap();
    let second_group = add_stain_control(&mut s);
    let second = s.active_id.clone().unwrap();
    let a = request(&s, &first, &first_group);
    let mut b = request(&s, &second, &second_group);
    let before = s.export_project().unwrap();
    let history = histories(&s);
    b.detector = "missing".into();
    assert!(s.prepare_emission_batch(&[a.clone(), b]).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(histories(&s), history);
    assert!(s.prepare_emission_batch(&[a.clone(), a]).is_err());
    assert!(s.prepare_emission_batch(&[]).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(histories(&s), history);
}

#[test]
fn paired_fixed_normalization_follows_each_basis_while_quality_follows_shared_gate() {
    let (s, group) = fixture();
    let change =
        prepare_control_emission(s.active().unwrap(), &group, "D2-A", &Transform::Linear).unwrap();
    let mut input = recipe(&s, true);
    input.paired = true;
    input.detectors.extend(["D1-H".into(), "D2-H".into()]);
    let mut height = input.controls[0].clone();
    height.source.name = "Dye-H".into();
    height.normalization = ReferenceNormalization::Detector {
        detector: "D1-H".into(),
    };
    input.controls.push(height);
    let updated = prepare_reference_inputs(&input, std::slice::from_ref(&change)).unwrap();
    for (control, detector) in updated.controls.iter().zip(["D2-A", "D2-H"]) {
        assert_eq!(control.quality_channel.as_deref(), Some("D2-A"));
        assert_eq!(
            control.normalization,
            ReferenceNormalization::Detector {
                detector: detector.into()
            }
        );
    }
    input.detectors.retain(|d| d != "D2-H");
    assert!(prepare_reference_inputs(&input, &[change])
        .unwrap_err()
        .contains("normalization detector"));
}

#[test]
fn batch_refits_automatic_references_but_retains_manual_accepted_model() {
    let (mut s, group) = fixture();
    let owner = s.active_id.clone().unwrap();
    let mut input = recipe(&s, true);
    input.background_enabled = false;
    let source_data = s.samples[0].original.clone();
    let mut targets = Vec::new();
    for auto in [true, false] {
        s.add_dataset(source_data.clone()).unwrap();
        let target = s.active_id.clone().unwrap();
        input.target_sample_id = target.clone();
        input.auto_update = auto;
        s.dispatch(
            "apply_reference_spectra",
            json!({"input":input,"unmixing":{"method":"ls"}}),
        )
        .unwrap();
        targets.push(target);
    }
    let before = s.export_project().unwrap();
    let history = histories(&s);
    let raw_pointers: Vec<_> = s
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().map(|c| c.as_ptr()))
        .collect();
    let req = request(&s, &owner, &group);
    let batch = s.prepare_emission_batch(&[req]).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(histories(&s), history);
    assert_eq!(
        raw_pointers,
        s.samples
            .iter()
            .flat_map(|s| s.original.columns.iter().map(|c| c.as_ptr()))
            .collect::<Vec<_>>()
    );
    let auto = batch
        .compensation
        .iter()
        .find(|c| c.sample_id == targets[0])
        .unwrap();
    assert_eq!(
        auto.model.as_ref().unwrap().matrix,
        vec![vec![130. / 135.], vec![1.]]
    );
    assert!(!auto.reference.as_ref().unwrap().needs_update);
    let manual = batch
        .compensation
        .iter()
        .find(|c| c.sample_id == targets[1])
        .unwrap();
    assert_eq!(
        manual.model,
        s.samples
            .iter()
            .find(|s| s.id == targets[1])
            .unwrap()
            .compensation_state
    );
    assert!(manual.reference.as_ref().unwrap().needs_update);
    assert_eq!(
        manual.reference.as_ref().unwrap().input.controls[0].normalization,
        ReferenceNormalization::Detector {
            detector: "D2-A".into()
        }
    );
}

#[test]
fn emission_refit_propagates_shared_sources_and_preserves_named_residuals() {
    let (mut s, group) = fixture();
    let donor = s.active_id.clone().unwrap();
    let mut input = recipe(&s, true);
    input.background_enabled = false;
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    let data = s.samples[0].original.clone();
    s.add_dataset(data.clone()).unwrap();
    let b = s.active_id.clone().unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[0.1],[1.]],"method":"ls",
        "source_channels":[{"name":"Other-A","label":"Other","range":1000.}]}),
    )
    .unwrap();
    let mut members = vec![
        json!({"sample_id":donor,"own_sources":["Dye-A"]}),
        json!({"sample_id":b,"own_sources":["Other-A"]}),
    ];
    let mut targets = vec![];
    for auto in [true, false] {
        s.add_dataset(data.clone()).unwrap();
        let id = s.active_id.clone().unwrap();
        members.push(json!({"sample_id":id,"auto_update":auto}));
        targets.push(id);
    }
    s.dispatch("configure_spectral_specimen",json!({"name":"Emission panel","detectors":["D1-A","D2-A"],
        "sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":donor},"role":"dye"},
        {"source_name":"Other-A","selection":{"kind":"control","sample_id":b},"role":"dye"}],
        "members":members,"solver":{"method":"ls"}})).unwrap();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":4,"target":5,"percent":7.}),
    )
    .unwrap();
    let before = s.export_project().unwrap();
    let history = histories(&s);
    let req = request(&s, &donor, &group);
    let batch = s.prepare_emission_batch(&[req]).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(histories(&s), history);
    let auto = batch
        .compensation
        .iter()
        .find(|c| c.sample_id == targets[0])
        .unwrap();
    let expected = vec![vec![130. / 135., 0.1], vec![1., 1.]];
    assert_eq!(auto.model.as_ref().unwrap().matrix, expected);
    assert_eq!(
        auto.model.as_ref().unwrap().residual_matrix,
        Some(vec![vec![1., 0.], vec![0.07, 1.]])
    );
    let raw = &s
        .samples
        .iter()
        .find(|s| s.id == targets[0])
        .unwrap()
        .original;
    let (outputs, _) = auto.model.as_ref().unwrap().apply(raw).unwrap();
    // Independent 2x2 inverse followed by the triangular residual inverse.
    for event in 0..raw.events() {
        let d1 = raw.columns[0][event] as f64;
        let d2 = raw.columns[1][event] as f64;
        let dye = (d1 - 0.1 * d2) / (130. / 135. - 0.1);
        let other = d2 - dye - 0.07 * dye;
        assert!((outputs.columns[4][event] as f64 - dye).abs() < 2e-4);
        assert!((outputs.columns[5][event] as f64 - other).abs() < 2e-4);
    }
    let manual = batch
        .compensation
        .iter()
        .find(|c| c.sample_id == targets[1])
        .unwrap();
    assert_eq!(
        manual.model,
        s.samples
            .iter()
            .find(|s| s.id == targets[1])
            .unwrap()
            .compensation_state
    );
    assert!(manual.spectral.as_ref().unwrap().needs_update);
    assert_eq!(
        manual
            .spectral
            .as_ref()
            .unwrap()
            .pending_model
            .as_ref()
            .unwrap()
            .matrix,
        expected
    );
    assert_eq!(
        manual
            .spectral
            .as_ref()
            .unwrap()
            .pending_model
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0.07, 1.]])
    );
    let donor = batch
        .compensation
        .iter()
        .find(|c| c.sample_id == donor)
        .unwrap();
    assert_eq!(
        donor.spectral.as_ref().unwrap().residual_columns["Dye-A"]["Other-A"],
        0.07
    );
}

#[test]
fn same_dye_scope_includes_unselected_controls_but_excludes_other_specimens() {
    let mut s = Session::default();
    let mut controls = Vec::new();
    for _ in 0..4 {
        let group = add_stain_control(&mut s);
        let sample = s.active_id.clone().unwrap();
        let mut input = recipe(&s, true);
        input.background_enabled = false;
        s.dispatch(
            "apply_reference_spectra",
            json!({"input":input,"unmixing":{"method":"ls"}}),
        )
        .unwrap();
        controls.push((sample, group));
    }
    for members in [&controls[..2], &controls[2..3]] {
        s.dispatch("configure_spectral_specimen",json!({"name":"Same display name","detectors":["D1-A","D2-A"],
            "sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":members[0].0},"role":"dye"}],
            "members":members.iter().map(|(id,_)|json!({"sample_id":id,"own_sources":["Dye-A"]})).collect::<Vec<_>>(),
            "solver":{"method":"ls"}})).unwrap();
    }
    let before = s.export_project().unwrap();
    let owners = s
        .resolve_specimen_emission_owners(&controls[1].0, &controls[1].1)
        .unwrap();
    assert_eq!(
        owners
            .iter()
            .map(|o| (&o.sample_id, &o.group_id))
            .collect::<Vec<_>>(),
        controls[..2]
            .iter()
            .map(|(s, g)| (s, g))
            .collect::<Vec<_>>()
    );
    assert!(s
        .resolve_specimen_emission_owners(&controls[3].0, &controls[3].1)
        .is_err());
    let requests: Vec<_> = owners
        .iter()
        .map(|o| request(&s, &o.sample_id, &o.group_id))
        .collect();
    let plan = s.prepare_emission_batch(&requests).unwrap();
    assert_eq!(plan.controls.len(), 2);
    for (id, _) in &controls[..2] {
        let changed = plan
            .compensation
            .iter()
            .find(|c| &c.sample_id == id)
            .unwrap();
        assert_eq!(
            changed
                .spectral
                .as_ref()
                .unwrap()
                .source_model
                .as_ref()
                .unwrap()
                .matrix,
            vec![vec![130. / 135.], vec![1.]]
        );
    }
    assert!(plan
        .compensation
        .iter()
        .all(|c| controls[..2].iter().any(|(id, _)| id == &c.sample_id)));
    assert_eq!(s.export_project().unwrap(), before);
    // Missing regeneration authority must fail the whole scope, rather than
    // silently skipping the unselected control and producing a partial update.
    s.samples
        .iter_mut()
        .find(|s| s.id == controls[1].0)
        .unwrap()
        .reference_spectra = None;
    assert!(s
        .resolve_specimen_emission_owners(&controls[0].0, &controls[0].1)
        .unwrap_err()
        .contains("regenerable reference recipe"));
}

#[test]
fn library_selected_recipient_keeps_frozen_reference_during_control_emission_refit() {
    let (mut s, group) = fixture();
    let donor = s.active_id.clone().unwrap();
    let mut input = recipe(&s, true);
    input.background_enabled = false;
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    s.add_dataset(s.samples[0].original.clone()).unwrap();
    let recipient = s.active_id.clone().unwrap();
    s.dispatch("save_spectral_library_entry",json!({"entry":{
        "id":"emission-library","revision":1,"title":"Frozen dye","role":"dye","material":"cells",
        "detectors":["D1-A","D2-A"],"spectra":[{"source":{"name":"Dye-A","label":"Dye","range":1000.},
        "values":[1.,0.4],"normalization":"fixed","normalization_detector":"D1-A","emission_detector":"D1-A"}]}})).unwrap();
    s.dispatch("configure_spectral_specimen",json!({"name":"Library selected","detectors":["D1-A","D2-A"],
        "sources":[{"source_name":"Dye-A","selection":{"kind":"library","setup_id":"frozen-dye"},"role":"dye"}],
        "members":[{"sample_id":donor,"own_sources":["Dye-A"]},{"sample_id":recipient}],
        "solver":{"method":"ls"},"library_imports":[{"catalog_id":"emission-library","setup_id":"frozen-dye"}]})).unwrap();
    let before = s.export_project().unwrap();
    let owners = s.resolve_specimen_emission_owners(&donor, &group).unwrap();
    assert_eq!(owners.len(), 1);
    let req = request(&s, &donor, &group);
    let plan = s.prepare_emission_batch(&[req]).unwrap();
    assert!(!plan.compensation.iter().any(|c| c.sample_id == recipient));
    assert_eq!(
        s.samples
            .iter()
            .find(|s| s.id == recipient)
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1.], vec![0.4]]
    );
    assert_eq!(
        plan.compensation
            .iter()
            .find(|c| c.sample_id == donor)
            .unwrap()
            .spectral
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![130. / 135.], vec![1.]]
    );
    assert_eq!(s.export_project().unwrap(), before);
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    let frozen = s
        .samples
        .iter()
        .find(|s| s.id == recipient)
        .unwrap()
        .compensation_state
        .clone();
    transition(&mut s, &donor, &group);
    for command in ["undo_edit", "redo_edit"] {
        s.dispatch(command, json!({})).unwrap();
        assert_eq!(
            s.samples
                .iter()
                .find(|s| s.id == recipient)
                .unwrap()
                .compensation_state,
            frozen
        );
    }
}

#[test]
fn paired_batch_refit_computes_distinct_height_and_area_reference_units() {
    let (mut s, group) = fixture();
    let owner = s.active_id.clone().unwrap();
    let mut input = recipe(&s, true);
    let raw = &mut s.samples[0].original;
    raw.columns[2] = raw.columns[0].iter().map(|v| 2. * v).collect();
    raw.channels.push(Channel {
        name: "D2-H".into(),
        label: "D2-H".into(),
        range: 3000.,
    });
    raw.columns
        .push(raw.columns[1].iter().map(|v| 3. * v).collect());
    input.paired = true;
    input.background_enabled = false;
    input.detectors.extend(["D1-H".into(), "D2-H".into()]);
    let mut height = input.controls[0].clone();
    height.source.name = "Dye-H".into();
    height.normalization = ReferenceNormalization::Detector {
        detector: "D1-H".into(),
    };
    input.controls.push(height);
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    let req = request(&s, &owner, &group);
    let before = s.export_project().unwrap();
    let plan = s.prepare_emission_batch(&[req]).unwrap();
    let report = &plan
        .compensation
        .iter()
        .find(|c| c.sample_id == owner)
        .unwrap()
        .reference
        .as_ref()
        .unwrap()
        .report;
    assert_eq!(report["valid"], true);
    for (family, expected) in [("area", 130. / 135.), ("height", 260. / 405.)] {
        let basis = &report["basis_reports"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["basis"] == family)
            .unwrap()["report"];
        assert_eq!(
            basis["controls"][0]["estimate"]["spectrum"],
            json!([expected, 1.])
        );
        assert_eq!(basis["controls"][0]["quality_channel"], "D2-A");
    }
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn specimen_staging_preserves_initiator_ranges_and_refits_propagated_stain_only() {
    let mut s = Session::default();
    let mut owners = Vec::new();
    for _ in 0..2 {
        let group = add_stain_control(&mut s);
        let id = s.active_id.clone().unwrap();
        let raw = &mut s.samples.last_mut().unwrap().original;
        for column in &mut raw.columns {
            *column = column.repeat(250);
        }
        raw.channels[1].range = 262144.;
        raw.columns[1] = (0..2000)
            .map(|i| {
                if i % 8 >= 4 {
                    100000. + (i % 17) as f32 * 20.
                } else {
                    100. + (i % 13) as f32 * 2.
                }
            })
            .collect();
        let mut input = recipe(&s, true);
        input.background_enabled = false;
        s.dispatch(
            "apply_reference_spectra",
            json!({"input":input,"unmixing":{"method":"ls"}}),
        )
        .unwrap();
        owners.push((id, group));
    }
    s.dispatch("configure_spectral_specimen",json!({"name":"Propagated gates","detectors":["D1-A","D2-A"],
        "sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":owners[0].0},"role":"dye"}],
        "members":owners.iter().map(|(id,_)|json!({"sample_id":id,"own_sources":["Dye-A"]})).collect::<Vec<_>>(),
        "solver":{"method":"ls"}})).unwrap();
    let before = s.export_project().unwrap();
    let plan = s
        .prepare_specimen_emission(&owners[0].0, &owners[0].1, "D2-A", &Transform::Linear)
        .unwrap();
    let first = plan
        .controls
        .iter()
        .find(|c| c.sample_id == owners[0].0)
        .unwrap();
    assert_eq!(
        first.ranges.iter().map(|r| r.raw_range).collect::<Vec<_>>(),
        vec![[10., 20.], [100., 200.]]
    );
    assert_eq!(first.groups[0].manual_gate_ids.len(), 2);
    let propagated = plan
        .controls
        .iter()
        .find(|c| c.sample_id == owners[1].0)
        .unwrap();
    assert_eq!(propagated.groups[0].report["stain"]["status"], "fitted");
    assert_eq!(propagated.groups[0].auto_snap_gate_ids.len(), 2);
    assert!(propagated.groups[0].manual_gate_ids.is_empty());
    let pos = propagated.ranges[1].raw_range;
    assert!(pos[0] > 200. && pos[1] >= 100000.);
    assert_ne!(propagated.ranges[0].raw_range, [10., 20.]);
    let original = &s
        .samples
        .iter()
        .find(|s| s.id == owners[1].0)
        .unwrap()
        .plots;
    let inspection = &propagated.groups[0].plot_ids[1];
    assert_eq!(
        propagated
            .plots
            .iter()
            .find(|p| &p.id == inspection)
            .unwrap(),
        original.iter().find(|p| &p.id == inspection).unwrap()
    );
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn propagated_emission_auto_fit_keeps_existing_main_gate_and_its_manual_flag() {
    let mut s = Session::default();
    s.add_dataset(
        flow_core::fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-auto-gate-fl1.fcs"),
            "Control",
        )
        .unwrap(),
    )
    .unwrap();
    s.dispatch(
        "apply_control_gates",
        json!({"sample_id":s.active_id,"source_parameter":"FL1-A","purpose":"spectral_stain"}),
    )
    .unwrap();
    let sample = s.active().unwrap();
    let group = sample.control_gate_groups[0].clone();
    let main = sample
        .gates
        .iter()
        .find(|g| Some(&g.id) == group.main_gate_id.as_ref())
        .unwrap()
        .clone();
    s.samples[0].control_gate_groups[0]
        .auto_snap_gate_ids
        .retain(|id| id != &main.id);
    s.samples[0].control_gate_groups[0]
        .manual_gate_ids
        .push(main.id.clone());
    let before = s.export_project().unwrap();
    let req = ControlEmissionRequest {
        sample_id: s.samples[0].id.clone(),
        group_id: group.id,
        detector: "FL2-A".into(),
        histogram_transform: Transform::Linear,
        range_policy: EmissionRangePolicy::AutoFitStain,
    };
    let plan = s.prepare_emission_batch(&[req]).unwrap();
    assert_eq!(
        plan.controls[0].gates.iter().find(|g| g.id == main.id),
        Some(&main)
    );
    assert!(plan.controls[0].groups[0]
        .manual_gate_ids
        .contains(&main.id));
    assert!(!plan.controls[0].groups[0]
        .auto_snap_gate_ids
        .contains(&main.id));
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn propagated_stain_uses_current_rectangle_axes_and_ancestor_population() {
    use flow_core::gates::Shape;
    let mut s = Session::default();
    s.add_dataset(
        flow_core::fcs::parse_fcs(
            include_bytes!("../../../fixtures/mock-auto-gate-fl1.fcs"),
            "Control",
        )
        .unwrap(),
    )
    .unwrap();
    s.dispatch(
        "apply_control_gates",
        json!({"sample_id":s.active_id,"source_parameter":"FL1-A","purpose":"spectral_stain"}),
    )
    .unwrap();
    let sample = &mut s.samples[0];
    let group = sample.control_gate_groups[0].clone();
    let fsc = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FSC-A")
        .unwrap();
    let fl1 = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL1-A")
        .unwrap();
    let fl2 = sample
        .original
        .channels
        .iter()
        .position(|c| c.name == "FL2-A")
        .unwrap();
    let mut a = sample.original.columns[fsc].clone();
    a.sort_by(f32::total_cmp);
    let cutoff = a[a.len() / 2] as f64;
    let mut b = sample.original.columns[fl1].clone();
    b.sort_by(f32::total_cmp);
    let ceiling = b[b.len() * 3 / 4] as f64;
    let mut ancestor = sample
        .gates
        .iter()
        .find(|g| Some(&g.id) == group.negative_gate_id.as_ref())
        .unwrap()
        .clone();
    ancestor.id = "emission-ancestor".into();
    ancestor.name = "Ancestor".into();
    ancestor.parent_id = None;
    let geometry = ancestor.geometry_mut().unwrap();
    geometry.x = fsc;
    geometry.x_transform = Transform::Linear;
    geometry.dynamic_axes = false;
    geometry.owner_plot_id = None;
    geometry.shape = Shape::Range {
        min: cutoff,
        max: 1e12,
    };
    sample.gates.push(ancestor);
    let main = sample
        .gates
        .iter_mut()
        .find(|g| Some(&g.id) == group.main_gate_id.as_ref())
        .unwrap();
    main.parent_id = Some("emission-ancestor".into());
    let geometry = main.geometry_mut().unwrap();
    geometry.dynamic_axes = false;
    geometry.x = fl1;
    geometry.y = fl2;
    geometry.x_transform = Transform::Linear;
    geometry.y_transform = Transform::Linear;
    geometry.shape = Shape::Rectangle {
        x_min: -1e12,
        x_max: ceiling,
        y_min: -1e12,
        y_max: 1e12,
    };
    let main = main.clone();
    let expected = (0..sample.original.events())
        .filter(|i| {
            sample.original.columns[fsc][*i] as f64 >= cutoff
                && sample.original.columns[fl1][*i] as f64 <= ceiling
        })
        .count();
    assert!(expected > 10 && expected < sample.original.events());
    let req = ControlEmissionRequest {
        sample_id: sample.id.clone(),
        group_id: group.id,
        detector: "FL2-A".into(),
        histogram_transform: Transform::Linear,
        range_policy: EmissionRangePolicy::AutoFitStain,
    };
    let before = s.export_project().unwrap();
    let plan = s.prepare_emission_batch(&[req]).unwrap();
    assert_eq!(
        plan.controls[0].groups[0].report["parent_events"],
        json!(expected)
    );
    assert_eq!(
        plan.controls[0].gates.iter().find(|g| g.id == main.id),
        Some(&main)
    );
    assert_eq!(s.export_project().unwrap(), before);
}

#[test]
fn propagated_static_range_gates_keep_raw_units_after_auto_scaling() {
    use flow_core::gates::Shape;
    let (mut s, group) = fixture();
    let sample = &mut s.samples[0];
    for gate in &mut sample.gates {
        gate.geometry_mut().unwrap().dynamic_axes = false;
    }
    let mut req = request(&s, &s.samples[0].id, &group);
    req.range_policy = EmissionRangePolicy::AutoFitStain;
    let before = s.export_project().unwrap();
    let plan = s.prepare_emission_batch(&[req]).unwrap();
    for range in &plan.controls[0].ranges {
        let g = plan.controls[0]
            .gates
            .iter()
            .find(|g| g.id == range.gate_id)
            .unwrap()
            .geometry()
            .unwrap();
        assert!(!g.dynamic_axes);
        assert_ne!(g.x_transform, Transform::Linear);
        let Shape::Range { min, max } = g.shape else {
            panic!("Expected range")
        };
        assert!((g.x_transform.inverse(min).unwrap() - range.raw_range[0]).abs() < 1e-7);
        assert!((g.x_transform.inverse(max).unwrap() - range.raw_range[1]).abs() < 1e-7);
    }
    assert_eq!(s.export_project().unwrap(), before);
}

fn emission_workspace() -> (Session, String, String, String, String) {
    let (mut s, group) = fixture();
    let donor = s.active_id.clone().unwrap();
    let mut input = recipe(&s, true);
    input.background_enabled = false;
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    let data = s.samples[0].original.clone();
    s.add_dataset(data.clone()).unwrap();
    let other = s.active_id.clone().unwrap();
    s.dispatch(
        "compensate",
        json!({"channels":[0,1],"matrix":[[0.1],[1.]],"method":"ls",
        "source_channels":[{"name":"Other-A","label":"Other","range":1000.}]}),
    )
    .unwrap();
    let mut members = vec![
        json!({"sample_id":donor,"own_sources":["Dye-A"]}),
        json!({"sample_id":other,"own_sources":["Other-A"]}),
    ];
    let mut targets = Vec::new();
    for auto in [true, false] {
        s.add_dataset(data.clone()).unwrap();
        let id = s.active_id.clone().unwrap();
        members.push(json!({"sample_id":id,"auto_update":auto}));
        targets.push(id);
    }
    s.dispatch("configure_spectral_specimen",json!({"name":"Emission transactions","detectors":["D1-A","D2-A"],
        "sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":donor},"role":"dye"},
        {"source_name":"Other-A","selection":{"kind":"control","sample_id":other},"role":"dye"}],
        "members":members,"solver":{"method":"ls"}})).unwrap();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    s.dispatch(
        "quick_compensate",
        json!({"source":4,"target":5,"percent":7.}),
    )
    .unwrap();
    (s, group, donor, targets[0].clone(), targets[1].clone())
}

fn transition(s: &mut Session, donor: &str, group: &str) {
    s.dispatch(
        "set_control_emission",
        json!({"sample_id":donor,"group_id":group,"detector":"D2-A"}),
    )
    .unwrap();
}

#[test]
fn emission_replay_restores_origin_histogram_display_ranges() {
    let (mut s, group, donor, _, _) = emission_workspace();
    let sample = s.samples.iter().find(|s| s.id == donor).unwrap();
    let h = sample
        .control_gate_groups
        .iter()
        .find(|g| g.id == group)
        .unwrap()
        .plot_ids[0]
        .clone();
    let settings = sample
        .plots
        .iter()
        .find(|p| p.id == h)
        .unwrap()
        .settings
        .clone();
    s.dispatch(
        "set_plot_axes",
        json!({"plot_id":h,"settings":settings,"axis_ranges":{"x":[5.,250.],"y":[0.,8.]}}),
    )
    .unwrap();
    let original = s
        .samples
        .iter()
        .find(|s| s.id == donor)
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == h)
        .unwrap()
        .axis_ranges
        .clone();
    transition(&mut s, &donor, &group);
    let applied = s
        .samples
        .iter()
        .find(|s| s.id == donor)
        .unwrap()
        .plots
        .iter()
        .find(|p| p.id == h)
        .unwrap()
        .axis_ranges
        .clone();
    assert!(applied.x.is_none());
    assert_eq!(applied.y, Some([0., 8.]));
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        s.samples
            .iter()
            .find(|s| s.id == donor)
            .unwrap()
            .plots
            .iter()
            .find(|p| p.id == h)
            .unwrap()
            .axis_ranges,
        original
    );
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(
        s.samples
            .iter()
            .find(|s| s.id == donor)
            .unwrap()
            .plots
            .iter()
            .find(|p| p.id == h)
            .unwrap()
            .axis_ranges,
        applied
    );
}

#[test]
fn emission_replay_restores_origin_parameter_settings_including_source_magnitude() {
    let (mut s, group, donor, _, _) = emission_workspace();
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    let histogram = s.samples[0].control_gate_groups[0].plot_ids[0].clone();
    let mut settings = s.samples[0]
        .plots
        .iter()
        .find(|p| p.id == histogram)
        .unwrap()
        .settings
        .clone();
    settings.x_transform = Transform::Logicle {
        t: 1000.,
        m: 3.,
        w: 0.5,
        a: 0.,
    };
    s.dispatch("set_plot_axes",json!({"plot_id":histogram,"settings":settings,"logicle":{"axis":"x","mode":"below_zero","magnitude":100.}})).unwrap();
    let cache = |s: &Session| {
        s.samples[0]
            .plots
            .iter()
            .find(|p| p.id == histogram)
            .unwrap()
            .logicle_settings
            .clone()
    };
    let before = cache(&s);
    let minima = |s: &Session| {
        s.samples[0]
            .plots
            .iter()
            .find(|p| p.id == histogram)
            .unwrap()
            .axis_minima
            .clone()
    };
    let before_minima = minima(&s);
    assert!(!before_minima.x.is_empty());
    assert_eq!(before[&0].source.as_ref().unwrap().below_zero, 100.);
    transition(&mut s, &donor, &group);
    let after = cache(&s);
    let after_minima = minima(&s);
    assert!(after_minima.is_empty());
    for command in ["undo_edit", "redo_edit", "undo_edit"] {
        s.dispatch(command, json!({})).unwrap();
        assert_eq!(
            cache(&s),
            if command == "undo_edit" {
                before.clone()
            } else {
                after.clone()
            }
        );
        assert_eq!(
            minima(&s),
            if command == "undo_edit" {
                before_minima.clone()
            } else {
                after_minima.clone()
            }
        );
    }
}

#[test]
fn ordinary_specimen_recipient_restores_logicle_memory_despite_spectral_state() {
    let (mut s, _, _, recipient, _) = emission_workspace();
    let index = s.samples.iter().position(|s| s.id == recipient).unwrap();
    assert!(s.samples[index].spectral_control.is_some());
    s.dispatch(
        "set_emission_axis_preferences",
        json!({"reuse_across_populations":false}),
    )
    .unwrap();
    let p = &s.samples[index].plots[0];
    let id = p.id.clone();
    let mut settings = p.settings.clone();
    settings.x = 0;
    settings.x_transform = Transform::Logicle {
        t: 1000.,
        m: 3.,
        w: 0.5,
        a: 0.,
    };
    s.dispatch("set_plot_axes",json!({"plot_id":id,"settings":settings,"logicle":{"axis":"x","mode":"below_zero","magnitude":100.}})).unwrap();
    let expected = s.samples[index].plots[0].settings.x_transform.clone();
    for channel in [1, 0] {
        let mut settings = s.samples[index].plots[0].settings.clone();
        settings.x = channel;
        s.dispatch(
            "set_plot_axes",
            json!({"plot_id":id,"settings":settings,"logicle":{"axis":"x","mode":"restore"}}),
        )
        .unwrap();
    }
    assert_eq!(s.samples[index].plots[0].settings.x_transform, expected);
    assert_eq!(
        s.samples[index].plots[0].logicle_settings[&0]
            .source
            .as_ref()
            .unwrap()
            .below_zero,
        100.
    );
}

#[test]
fn emission_command_commits_shared_outputs_in_one_edit_and_replays_current_domain() {
    let (mut s, group, donor, auto, manual) = emission_workspace();
    let edits = s.edit_history.len();
    let comps = s.compensation_history.len();
    let raw: Vec<_> = s
        .samples
        .iter()
        .map(|s| serde_json::to_value(&s.original).unwrap())
        .collect();
    let manual_model = s
        .samples
        .iter()
        .find(|s| s.id == manual)
        .unwrap()
        .compensation_state
        .clone();
    transition(&mut s, &donor, &group);
    assert_eq!(s.edit_history.len(), edits + 1);
    assert_eq!(s.compensation_history.len(), comps);
    assert_eq!(s.edit_history.last().unwrap().label, "set_control_emission");
    for command in ["undo_edit", "redo_edit", "undo_edit", "redo_edit"] {
        s.dispatch(command, json!({})).unwrap();
        let forward = command == "redo_edit";
        let d = s.samples.iter().find(|s| s.id == donor).unwrap();
        assert_eq!(
            d.control_gate_groups[0].source_parameter,
            if forward { "D2-A" } else { "D1-A" }
        );
        let m = s
            .samples
            .iter()
            .find(|s| s.id == auto)
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap();
        let expected = if forward {
            vec![vec![130. / 135., 0.1], vec![1., 1.]]
        } else {
            vec![vec![1., 0.1], vec![85. / 135., 1.]]
        };
        assert_eq!(m.matrix, expected);
        assert_eq!(m.residual_matrix, Some(vec![vec![1., 0.], vec![0.07, 1.]]));
        let target = s.samples.iter().find(|s| s.id == manual).unwrap();
        assert_eq!(target.compensation_state, manual_model);
        assert!(target.spectral_control.as_ref().unwrap().needs_update);
    }
    assert_eq!(s.compensation_history.len(), comps);
    assert_eq!(
        raw,
        s.samples
            .iter()
            .map(|s| serde_json::to_value(&s.original).unwrap())
            .collect::<Vec<_>>()
    );
    let encoded = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&encoded).unwrap();
    assert_eq!(
        serde_json::to_value(
            &reopened
                .samples
                .iter()
                .find(|s| s.id == auto)
                .unwrap()
                .working
        )
        .unwrap(),
        serde_json::to_value(&s.samples.iter().find(|s| s.id == auto).unwrap().working).unwrap()
    );
    assert!(
        reopened
            .samples
            .iter()
            .find(|s| s.id == manual)
            .unwrap()
            .spectral_control
            .as_ref()
            .unwrap()
            .needs_update
    );
}

#[test]
fn emission_undo_keeps_later_residual_edits_and_reference_policy() {
    let (mut s, group, donor, auto, _) = emission_workspace();
    transition(&mut s, &donor, &group);
    s.dispatch(
        "quick_compensate",
        json!({"source":4,"target":5,"percent":13.}),
    )
    .unwrap();
    // Change a later recipe policy through its public apply operation. Emission
    // history must use that policy, not restore its old fixed normalization.
    let mut input = s
        .samples
        .iter()
        .find(|s| s.id == donor)
        .unwrap()
        .reference_spectra
        .as_ref()
        .unwrap()
        .input
        .clone();
    input.controls[0].normalization = ReferenceNormalization::DataPeak;
    s.dispatch(
        "apply_reference_spectra",
        json!({"input":input,"unmixing":{"method":"ls"}}),
    )
    .unwrap();
    let comps = s.compensation_history.len();
    for command in ["undo_edit", "redo_edit"] {
        s.dispatch(command, json!({})).unwrap();
        let model = s
            .samples
            .iter()
            .find(|s| s.id == auto)
            .unwrap()
            .compensation_state
            .as_ref()
            .unwrap();
        assert_eq!(
            model.residual_matrix,
            Some(vec![vec![1., 0.], vec![0.13, 1.]])
        );
        assert_eq!(
            s.samples
                .iter()
                .find(|s| s.id == donor)
                .unwrap()
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .controls[0]
                .normalization,
            ReferenceNormalization::DataPeak
        );
        assert_eq!(s.compensation_history.len(), comps);
    }
}

#[test]
fn emission_history_conflict_and_invalid_target_are_atomic() {
    let (mut s, group, donor, _, _) = emission_workspace();
    for detector in ["missing", "D1-H", "FSC-A"] {
        let before = s.export_project().unwrap();
        let history = histories(&s);
        assert!(s
            .dispatch(
                "set_control_emission",
                json!({"sample_id":donor,"group_id":group,"detector":detector})
            )
            .is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(histories(&s), history);
    }
    let before = s.export_project().unwrap();
    let history = histories(&s);
    s.dispatch(
        "set_control_emission",
        json!({"sample_id":donor,"group_id":group,"detector":"D1-A"}),
    )
    .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(histories(&s), history);
    transition(&mut s, &donor, &group);
    // Remove scope authority as a later compensation/setup operation would do.
    s.spectral_specimens.clear();
    let before = s.export_project().unwrap();
    let history = histories(&s);
    assert!(s.dispatch("undo_edit", json!({})).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(histories(&s), history);
}

#[test]
fn emission_replay_preserves_later_plot_layout_and_visibility() {
    let (mut s, group, donor, _, _) = emission_workspace();
    transition(&mut s, &donor, &group);
    // Visibility history is intentionally discarded when switching sample.
    let inspect = s.samples[0].control_gate_groups[0].plot_ids[1].clone();
    s.dispatch(
        "set_plot_visible",
        json!({"plot_id":inspect,"visible":false}),
    )
    .unwrap();
    s.dispatch("select_sample", json!({"id":s.samples[1].id}))
        .unwrap();
    s.dispatch("select_sample", json!({"id":donor})).unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(
        !s.samples[0]
            .plots
            .iter()
            .find(|p| p.id == inspect)
            .unwrap()
            .visible
    );
    assert_eq!(s.samples[0].control_gate_groups[0].source_parameter, "D1-A");
}

#[test]
fn repeated_emission_commands_preserve_inclusive_observations_across_nonlinear_axes() {
    let (mut s, group, donor, auto, _) = emission_workspace();
    for _ in 0..8 {
        for detector in ["D2-A", "D1-A"] {
            s.dispatch(
                "set_control_emission",
                json!({"sample_id":donor,"group_id":group,"detector":detector}),
            )
            .unwrap();
            let expected = if detector == "D2-A" {
                vec![vec![130. / 135., 0.1], vec![1., 1.]]
            } else {
                vec![vec![1., 0.1], vec![85. / 135., 1.]]
            };
            assert_eq!(
                s.samples
                    .iter()
                    .find(|s| s.id == auto)
                    .unwrap()
                    .compensation_state
                    .as_ref()
                    .unwrap()
                    .matrix,
                expected
            );
            let sample = s.samples.iter().find(|s| s.id == donor).unwrap();
            let prepared =
                prepare_control_emission(sample, &group, detector, &Transform::Linear).unwrap();
            assert_eq!(
                prepared
                    .ranges
                    .iter()
                    .map(|r| r.raw_range)
                    .collect::<Vec<_>>(),
                vec![[10., 20.], [100., 200.]]
            );
        }
    }
}

#[test]
fn emission_does_not_round_arbitrary_between_observation_thresholds_to_f32() {
    let (mut s, group) = fixture();
    let transform = Transform::Asinh { cofactor: 10. };
    let bounds = [10.0000001, 19.9999999];
    let gate = s.samples[0].gates[0].geometry_mut().unwrap();
    gate.x_transform = transform.clone();
    gate.shape = flow_core::gates::Shape::Range {
        min: transform.forward(bounds[0]).unwrap(),
        max: transform.forward(bounds[1]).unwrap(),
    };
    let prepared =
        prepare_control_emission(&s.samples[0], &group, "D2-A", &Transform::Linear).unwrap();
    assert!(prepared.ranges[0].raw_range[0] > 10.);
    assert!(prepared.ranges[0].raw_range[1] < 20.);
    let masks = gate_masks(&s.samples[0].original, &prepared.gates).unwrap();
    assert_eq!(
        masks[0].as_slice().unwrap(),
        [false, false, false, true, false, false, false, false]
    );
}

fn recorded_controls() -> (Session, Vec<(String, String)>, String) {
    let mut s = Session::default();
    let mut owners = Vec::new();
    for _ in 0..2 {
        let group = add_stain_control(&mut s);
        let id = s.active_id.clone().unwrap();
        let mut input = recipe(&s, true);
        input.background_enabled = false;
        s.dispatch(
            "apply_reference_spectra",
            json!({"input":input,"unmixing":{"method":"ls"}}),
        )
        .unwrap();
        owners.push((id, group));
    }
    s.dispatch("configure_spectral_specimen",json!({"residual_sparse_publication":false,"name":"Recorded controls","detectors":["D1-A","D2-A"],
        "sources":[{"source_name":"Dye-A","selection":{"kind":"control","sample_id":owners[0].0},"role":"dye"}],
        "members":owners.iter().map(|(id,_)|json!({"sample_id":id,"own_sources":["Dye-A"]})).collect::<Vec<_>>(),
        "solver":{"method":"ls"}})).unwrap();
    let id = s.spectral_specimens[0].id.clone();
    s.dispatch("select_sample", json!({"id":owners[0].0}))
        .unwrap();
    (s, owners, id)
}

#[test]
fn setup_recording_changes_only_single_slot_metadata_and_replaces_on_next_record() {
    let (mut s, owners, id) = recorded_controls();
    let before: serde_json::Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let history = histories(&s);
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    let after: serde_json::Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(before["session"]["samples"], after["session"]["samples"]);
    assert_eq!(histories(&s), history);
    assert_eq!(after["version"], 21);
    assert_eq!(s.spectral_specimens[0].stain_gate_records.len(), 2);
    let recorded = s.spectral_specimens[0].stain_gate_records.clone();
    transition(&mut s, &owners[0].0, &owners[0].1);
    assert_eq!(
        s.spectral_specimens[0].stain_gate_records, recorded,
        "emission must not write records"
    );
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    let records = &s.spectral_specimens[0].stain_gate_records;
    assert_eq!(records.len(), 2);
    assert!(records.iter().all(|r| r.detector == "D2-A"));
    assert!(records.iter().all(|r| r.detector != "D1-A"));
}

#[test]
fn propagated_return_restores_recorded_ranges_but_keeps_current_auto_snap_flags() {
    let (mut s, owners, id) = recorded_controls();
    // The saved geometry came from manual gates; the record stores no flags.
    let source = &mut s.samples[1];
    let gates = source.control_gate_groups[0]
        .gate_ids()
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
    source.control_gate_groups[0].manual_gate_ids = gates;
    source.control_gate_groups[0].auto_snap_gate_ids.clear();
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    let recorded = s.spectral_specimens[0].stain_gate_records.clone();
    transition(&mut s, &owners[0].0, &owners[0].1);
    assert_eq!(
        s.samples[1].control_gate_groups[0].auto_snap_gate_ids.len(),
        2
    );
    // Later edits belong to the propagated owner's history. Origin undo uses
    // recorded geometry while retaining the propagated owner's current flags.
    s.dispatch("select_sample", json!({"id":owners[1].0}))
        .unwrap();
    let positive = s.samples[1].control_gate_groups[0]
        .positive_gate_id
        .clone()
        .unwrap();
    let transform = s.samples[1]
        .gates
        .iter()
        .find(|g| g.id == positive)
        .unwrap()
        .geometry()
        .unwrap()
        .x_transform
        .clone();
    s.dispatch("set_gate",json!({"id":positive,"shape":{"type":"range","min":transform.forward(110.).unwrap(),"max":transform.forward(190.).unwrap()}})).unwrap();
    s.dispatch("select_sample", json!({"id":owners[0].0}))
        .unwrap();
    s.dispatch("undo_edit", json!({})).unwrap();
    let restored =
        prepare_control_emission(&s.samples[1], &owners[1].1, "D1-A", &Transform::Linear).unwrap();
    assert_eq!(
        restored
            .ranges
            .iter()
            .map(|r| r.raw_range)
            .collect::<Vec<_>>(),
        vec![[10., 20.], [100., 200.]]
    );
    assert_eq!(
        s.samples[1].control_gate_groups[0].auto_snap_gate_ids.len(),
        1
    );
    assert_eq!(
        s.samples[1].control_gate_groups[0].manual_gate_ids,
        vec![positive]
    );
    assert_eq!(s.spectral_specimens[0].stain_gate_records, recorded);
    assert_eq!(
        s.samples[1].reference_spectra.as_ref().unwrap().report["controls"][0]["estimate"]
            ["spectrum"],
        json!([1., 85. / 135.])
    );
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.spectral_specimens[0].stain_gate_records, recorded);
}

#[test]
fn recorded_ranges_never_override_initiating_live_thresholds() {
    let (mut s, owners, id) = recorded_controls();
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    transition(&mut s, &owners[0].0, &owners[0].1);
    let positive = s.samples[0].control_gate_groups[0]
        .positive_gate_id
        .clone()
        .unwrap();
    let transform = s.samples[0]
        .gates
        .iter()
        .find(|g| g.id == positive)
        .unwrap()
        .geometry()
        .unwrap()
        .x_transform
        .clone();
    s.dispatch("set_gate",json!({"id":positive,"shape":{"type":"range","min":transform.forward(110.).unwrap(),"max":transform.forward(190.).unwrap()}})).unwrap();
    s.dispatch(
        "set_control_emission",
        json!({"sample_id":owners[0].0,"group_id":owners[0].1,"detector":"D1-A"}),
    )
    .unwrap();
    let origin =
        prepare_control_emission(&s.samples[0], &owners[0].1, "D1-A", &Transform::Linear).unwrap();
    assert_eq!(origin.ranges[1].raw_range, [110., 190.]);
    let other =
        prepare_control_emission(&s.samples[1], &owners[1].1, "D1-A", &Transform::Linear).unwrap();
    assert_eq!(other.ranges[1].raw_range, [100., 200.]);
}

#[test]
fn saved_stain_records_round_trip_and_reject_downgrade_duplicates_and_bad_ranges_atomically() {
    let (mut s, _, id) = recorded_controls();
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    let encoded = s.export_project().unwrap();
    let mut reader = Session::default();
    reader.import_project(&encoded).unwrap();
    assert_eq!(reader.spectral_specimens, s.spectral_specimens);
    for mutation in 0..4 {
        let mut bad: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        match mutation {
            0 => bad["version"] = json!(20),
            1 => {
                let records = bad["session"]["spectral_specimens"][0]["stain_gate_records"]
                    .as_array_mut()
                    .unwrap();
                records.push(records[0].clone());
            }
            2 => {
                bad["session"]["spectral_specimens"][0]["stain_gate_records"][0]["positive"] =
                    json!([200., 100.])
            }
            _ => {
                bad["session"]["spectral_specimens"][0]["stain_gate_records"][0]["detector"] =
                    json!("FSC-A")
            }
        }
        let before = reader.export_project().unwrap();
        assert!(reader.import_project(&bad.to_string()).is_err());
        assert_eq!(reader.export_project().unwrap(), before);
    }
}

#[test]
fn solver_change_records_current_geometry_while_other_setup_edits_preserve_the_slot() {
    let (mut s, owners, id) = recorded_controls();
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    let before = s.spectral_specimens[0].stain_gate_records.clone();
    transition(&mut s, &owners[0].0, &owners[0].1);
    let mut config = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    config["id"] = json!(id);
    config["name"] = json!("Renamed setup");
    s.dispatch("configure_spectral_specimen", config.clone())
        .unwrap();
    assert_eq!(s.spectral_specimens[0].stain_gate_records, before);
    config["solver"] = json!({"method":"wls","weights":[-1.,1.]});
    let unchanged = s.export_project().unwrap();
    let history = histories(&s);
    assert!(s
        .dispatch("configure_spectral_specimen", config.clone())
        .is_err());
    assert_eq!(s.export_project().unwrap(), unchanged);
    assert_eq!(histories(&s), history);
    config["solver"] = json!({"method":"wls","weights":[1.,1.]});
    s.dispatch("configure_spectral_specimen", config.clone())
        .unwrap();
    assert!(s.spectral_specimens[0]
        .stain_gate_records
        .iter()
        .all(|r| r.detector == "D2-A"));
    config["members"]
        .as_array_mut()
        .unwrap()
        .retain(|m| m["sample_id"] != owners[1].0);
    s.dispatch("configure_spectral_specimen", config).unwrap();
    assert_eq!(s.spectral_specimens[0].stain_gate_records.len(), 1);
    assert_eq!(
        s.spectral_specimens[0].stain_gate_records[0].sample_id,
        owners[0].0
    );
}

#[test]
fn propagated_saved_ranges_use_own_axis_default_not_origin_or_reference_plot() {
    let (mut s, owners, id) = recorded_controls();
    // A distinct detector range makes accidental origin/default reuse visible.
    s.samples[1].original.channels[0].range = 1_000_000.;
    s.dispatch("record_specimen_stain_ranges", json!({"id":id}))
        .unwrap();
    transition(&mut s, &owners[0].0, &owners[0].1);
    let before = s.export_project().unwrap();
    let expected = flow_core::auto_gate_histogram::source_auto_logicle(
        &s.samples[1].original.columns[0],
        1_000_000.,
    )
    .unwrap()
    .transform;
    for origin_transform in [Transform::Linear, Transform::Asinh { cofactor: 7. }] {
        let batch = s
            .prepare_specimen_emission(&owners[0].0, &owners[0].1, "D1-A", &origin_transform)
            .unwrap();
        let other = batch
            .controls
            .iter()
            .find(|c| c.sample_id == owners[1].0)
            .unwrap();
        let group = other.groups.iter().find(|g| g.id == owners[1].1).unwrap();
        let histogram = other
            .plots
            .iter()
            .find(|p| p.id == group.plot_ids[0])
            .unwrap();
        assert_eq!(histogram.settings.x_transform, expected);
        assert_ne!(histogram.settings.x_transform, origin_transform);
        assert_eq!(
            other.ranges.iter().map(|r| r.raw_range).collect::<Vec<_>>(),
            vec![[10., 20.], [100., 200.]]
        );
        let masks = gate_masks(&s.samples[1].original, &other.gates).unwrap();
        for (gate_id, expected_events) in [
            (group.negative_gate_id.as_ref().unwrap(), vec![1, 2, 3]),
            (group.positive_gate_id.as_ref().unwrap(), vec![4, 5, 6]),
        ] {
            let index = other.gates.iter().position(|g| &g.id == gate_id).unwrap();
            let actual: Vec<_> = masks[index]
                .as_slice()
                .unwrap()
                .iter()
                .enumerate()
                .filter_map(|(i, keep)| keep.then_some(i))
                .collect();
            assert_eq!(actual, expected_events);
        }
        assert_eq!(
            s.export_project().unwrap(),
            before,
            "preparation is read-only"
        );
    }
    s.dispatch("undo_edit", json!({})).unwrap();
    let histogram = &s.samples[1]
        .plots
        .iter()
        .find(|p| p.id == s.samples[1].control_gate_groups[0].plot_ids[0])
        .unwrap();
    assert_eq!(histogram.settings.x_transform, expected);
    assert_eq!(
        s.samples[1].reference_spectra.as_ref().unwrap().report["controls"][0]["estimate"]
            ["spectrum"],
        json!([1., 85. / 135.])
    );
    let saved = s.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
}

#[test]
fn initiating_reference_axis_prefers_y_when_both_axes_match() {
    let (mut s, group, donor, _, _) = emission_workspace();
    s.dispatch(
        "create_plot",
        json!({"name":"Both axes on target", "kind":"scatter", "settings":{
            "x":1,"y":1,"x_transform":{"type":"asinh","cofactor":7.},
            "y_transform":{"type":"asinh","cofactor":31.},"max_points":100
        }}),
    )
    .unwrap();
    transition(&mut s, &donor, &group);
    let sample = s.samples.iter().find(|s| s.id == donor).unwrap();
    let histogram = sample
        .plots
        .iter()
        .find(|p| p.id == sample.control_gate_groups[0].plot_ids[0])
        .unwrap();
    assert_eq!(
        histogram.settings.x_transform,
        Transform::Asinh { cofactor: 31. }
    );
    let recovered = prepare_control_emission(sample, &group, "D2-A", &Transform::Linear).unwrap();
    assert_eq!(
        recovered
            .ranges
            .iter()
            .map(|r| r.raw_range)
            .collect::<Vec<_>>(),
        vec![[10., 20.], [100., 200.]]
    );
}

#[test]
fn emission_other_population_reference_is_optional_and_has_distinct_axis_priority() {
    for enabled in [false, true] {
        let (mut s, group, donor, _, _) = emission_workspace();
        let sample = s.samples.iter().find(|s| s.id == donor).unwrap();
        let other_plots: Vec<_> = sample
            .plots
            .iter()
            .filter(|p| p.kind != "histogram" && p.kind != "spectrum")
            .map(|p| p.id.clone())
            .collect();
        let positive = sample.control_gate_groups[0]
            .positive_gate_id
            .clone()
            .unwrap();
        for inspection in other_plots {
            s.dispatch(
                "set_plot_population",
                json!({"plot_id":inspection,"population_gate_id":positive}),
            )
            .unwrap();
        }
        // The newer other-population reference has both axes on D2. Its X wins
        // as fallback, unlike the same-population Y precedence.
        s.dispatch(
            "create_plot",
            json!({"name":"Other population", "kind":"scatter","population_gate_id":positive,
            "settings":{"x":1,"y":1,"x_transform":{"type":"asinh","cofactor":17.},
            "y_transform":{"type":"asinh","cofactor":53.},"max_points":100}}),
        )
        .unwrap();
        s.dispatch(
            "set_emission_axis_preferences",
            json!({"reuse_across_populations":enabled}),
        )
        .unwrap();
        transition(&mut s, &donor, &group);
        let sample = s.samples.iter().find(|s| s.id == donor).unwrap();
        let histogram = sample
            .plots
            .iter()
            .find(|p| p.id == sample.control_gate_groups[0].plot_ids[0])
            .unwrap();
        if enabled {
            assert_eq!(
                histogram.settings.x_transform,
                Transform::Asinh { cofactor: 17. }
            );
        } else {
            assert!(matches!(
                histogram.settings.x_transform,
                Transform::Logicle { .. }
            ));
        }
        let recovered =
            prepare_control_emission(sample, &group, "D2-A", &Transform::Linear).unwrap();
        assert_eq!(
            recovered
                .ranges
                .iter()
                .map(|r| r.raw_range)
                .collect::<Vec<_>>(),
            vec![[10., 20.], [100., 200.]]
        );
    }
}

#[test]
fn emission_same_population_reference_beats_newer_cross_population_reference() {
    let (mut s, group, donor, _, _) = emission_workspace();
    assert!(s.emission_axis_preferences.reuse_across_populations);
    let positive = s
        .samples
        .iter()
        .find(|s| s.id == donor)
        .unwrap()
        .control_gate_groups[0]
        .positive_gate_id
        .clone()
        .unwrap();
    s.dispatch(
        "create_plot",
        json!({"name":"Newer other population", "kind":"histogram","population_gate_id":positive,
        "settings":{"x":1,"y":1,"x_transform":{"type":"asinh","cofactor":71.},
        "y_transform":{"type":"linear"},"max_points":100}}),
    )
    .unwrap();
    transition(&mut s, &donor, &group);
    let sample = s.samples.iter().find(|s| s.id == donor).unwrap();
    let histogram = sample
        .plots
        .iter()
        .find(|p| p.id == sample.control_gate_groups[0].plot_ids[0])
        .unwrap();
    assert_eq!(
        histogram.settings.x_transform,
        Transform::Asinh { cofactor: 10. }
    );
}

#[test]
fn emission_axis_preference_changes_no_project_or_history_and_survives_import() {
    let (mut s, _, _, _, _) = emission_workspace();
    let saved = s.export_project().unwrap();
    let history = histories(&s);
    let view = s
        .dispatch(
            "set_emission_axis_preferences",
            json!({"reuse_across_populations":false}),
        )
        .unwrap();
    assert_eq!(
        view["emission_axis_preferences"]["reuse_across_populations"],
        false
    );
    assert_eq!(s.export_project().unwrap(), saved);
    assert_eq!(histories(&s), history);
    let view = s.import_project(&saved).unwrap();
    assert_eq!(
        view["emission_axis_preferences"]["reuse_across_populations"],
        false
    );
    let imported = s.export_project().unwrap();
    for invalid in [
        json!({}),
        json!({"reuse_across_populations":"false"}),
        json!({"reuse_across_populations":true,"unknown":1}),
    ] {
        assert!(s
            .dispatch("set_emission_axis_preferences", invalid)
            .is_err());
        assert!(!s.emission_axis_preferences.reuse_across_populations);
        assert_eq!(s.export_project().unwrap(), imported);
    }
    let mut forged: serde_json::Value = serde_json::from_str(&saved).unwrap();
    forged["session"]["emission_axis_preferences"] = json!({"reuse_across_populations":true});
    s.import_project(&forged.to_string()).unwrap();
    assert!(
        !s.emission_axis_preferences.reuse_across_populations,
        "project data cannot override a user preference"
    );
}
