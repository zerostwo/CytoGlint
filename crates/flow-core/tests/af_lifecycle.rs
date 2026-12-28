//! AF declaration removal is a structural edit, distinct from numerical omission.
use flow_core::{
    auto_compensation_live::FitStatus,
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn dataset(name: &str, columns: Vec<Vec<f32>>) -> Dataset {
    Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels: ["Quality", "D0-H", "D0-A", "D1-H", "D1-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 1000.,
            })
            .collect(),
        columns,
        metadata: Default::default(),
    }
}
fn gate(s: &mut Session, name: &str, min: f64, max: f64) -> String {
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
    )
    .unwrap();
    s.active().unwrap().gates.last().unwrap().id.clone()
}
fn setup(paired: bool, automatic: bool) -> (Session, Value, String, String) {
    let mut s = Session::default();
    let ordinary = (0..5)
        .map(|d| {
            (0..8)
                .map(|i| {
                    let noise = [9., 10., 11., 12.][i % 4];
                    noise
                        + if i < 4 {
                            0.
                        } else {
                            [100., 100., 40., 20., 200.][d]
                        }
                })
                .collect()
        })
        .collect();
    s.add_dataset(dataset("Ordinary control", ordinary))
        .unwrap();
    let control = s.active_id.clone().unwrap();
    let negative = gate(&mut s, "Ordinary negative", 0., 20.);
    let positive = gate(&mut s, "Ordinary positive", 100., 120.);
    let columns = vec![
        vec![9., 10., 11., 12., 109., 110., 111., 112.],
        vec![3., 3., 3., 3., 10., 10., 10., 10.],
        vec![5., 5., 5., 5., 60., 60., 60., 60.],
        vec![4., 4., 4., 4., 100., 100., 100., 100.],
        vec![6., 6., 6., 6., 30., 30., 30., 30.],
    ];
    s.add_dataset(dataset("Unstained owner", columns)).unwrap();
    let owner = s.active_id.clone().unwrap();
    let background = gate(&mut s, "Background population", 0., 20.);
    let af = gate(&mut s, "AF positive", 100., 120.);
    s.add_dataset(dataset(
        "AF lifecycle recipient",
        vec![
            vec![1., 2.],
            vec![21., -2.],
            vec![14., -3.],
            vec![14., 5.],
            vec![25., 10.],
        ],
    ))
    .unwrap();
    let families = if paired { vec!["H", "A"] } else { vec!["A"] };
    let controls=families.iter().map(|basis|json!({"source":{"name":format!("Dye-{basis}"),"label":format!("Dye-{basis}"),"range":1000},"sample_id":control,"positive_gate_id":positive,"negative":{"sample_id":control,"gate_id":negative}})).collect::<Vec<_>>();
    let autofluorescence=families.iter().map(|basis|json!({"source":{"name":format!("AF-{basis}"),"label":format!("AF-{basis}"),"range":1000},"sample_id":owner,"positive_gate_id":af})).collect::<Vec<_>>();
    let detectors = if paired {
        vec!["D0-H", "D0-A", "D1-H", "D1-A"]
    } else {
        vec!["D0-A", "D1-A"]
    };
    let r = json!({"input":{"paired":paired,"target_sample_id":s.active_id,"detectors":detectors,"controls":controls,"autofluorescence":autofluorescence,"active_unstained_sample_id":owner,"background":{"sample_id":owner,"gate_id":background},"auto_update":automatic},"unmixing":{"method":"ls"}});
    s.dispatch("apply_reference_spectra", r.clone()).unwrap();
    (s, r, owner, af)
}
fn target<'a>(s: &'a Session, r: &Value) -> &'a Sample {
    s.samples
        .iter()
        .find(|s| s.id == r["input"]["target_sample_id"].as_str().unwrap())
        .unwrap()
}
fn names(sample: &Sample) -> Vec<String> {
    sample
        .compensation_state
        .as_ref()
        .unwrap()
        .source_channels
        .as_ref()
        .unwrap()
        .iter()
        .map(|c| c.name.clone())
        .collect()
}
fn bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|s| {
            s.original
                .columns
                .iter()
                .map(|c| c.iter().map(|v| v.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn delete(s: &mut Session, owner: &str, af: &str) {
    s.dispatch("select_sample", json!({"id":owner})).unwrap();
    s.dispatch("delete_gate", json!({"id":af})).unwrap();
}
fn assert_ordinary_background(s: &Session, r: &Value, paired: bool) {
    let sample = target(s, r);
    let m = sample.compensation_state.as_ref().unwrap();
    assert_eq!(
        names(sample),
        if paired {
            vec!["Dye-H", "Dye-A"]
        } else {
            vec!["Dye-A"]
        }
    );
    let expected = if paired {
        vec![3., 5., 4., 6.]
    } else {
        vec![5., 6.]
    };
    assert_eq!(
        m.spectral_background.as_ref().unwrap().detector_values,
        expected
    );
    // Independent one-column LS on original y-b, followed by family normalizer addback.
    let area = (0.2 * (14. - 5.) + (25. - 6.)) / 1.04 + 6.;
    let height = ((21. - 3.) + 0.2 * (14. - 4.)) / 1.04 + 3.;
    let close = |actual: f32, expected: f64| {
        assert!(
            (actual as f64 - expected).abs() < 1e-5,
            "{actual} != {expected}"
        )
    };
    close(
        sample.data().columns[5][0],
        if paired { height } else { area },
    );
    if paired {
        close(sample.data().columns[6][0], area);
    }
    for (original, working) in sample.original.columns.iter().zip(&sample.data().columns) {
        assert_eq!(
            original.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            working.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
        );
    }
}

fn assert_no_numeric_outputs(sample: &Sample) {
    assert!(sample.compensation_state.is_none());
    let view = sample
        .working
        .as_ref()
        .expect("declared channels retain a projected view");
    assert!(view.channels.len() > sample.original.channels.len());
    for i in sample.original.channels.len()..view.channels.len() {
        assert!(view.unavailable_channels.contains_key(&i));
        assert!(view.columns[i].is_empty());
    }
    for (raw, projected) in sample.original.columns.iter().zip(&view.columns) {
        assert_eq!(
            raw.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            projected.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
        );
    }
}

#[test]
fn deleted_af_positive_gate_prunes_setup_restores_background_and_edit_history() {
    for paired in [false, true] {
        let (mut s, r, owner, af) = setup(paired, true);
        let raw = bits(&s);
        let before = target(&s, &r).compensation_state.clone();
        delete(&mut s, &owner, &af);
        let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
        assert!(plan.input.autofluorescence.is_empty());
        assert_eq!(plan.input.controls.len(), if paired { 2 } else { 1 });
        assert_eq!(plan.status, FitStatus::Valid);
        assert!(!plan.needs_update);
        assert_eq!(
            plan.report["excluded_sources"],
            json!([]),
            "structural deletion is not numeric omission"
        );
        assert_ordinary_background(&s, &r, paired);
        let deleted = target(&s, &r).compensation_state.clone();
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert!(target(&reopened, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_eq!(target(&reopened, &r).compensation_state, deleted);
        assert_ordinary_background(&reopened, &r, paired);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_eq!(target(&s, &r).compensation_state, deleted);
        assert!(s
            .samples
            .iter()
            .find(|s| s.id == owner)
            .unwrap()
            .gates
            .iter()
            .any(|g| g.id == af));
        s.dispatch("redo_edit", json!({})).unwrap();
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_eq!(target(&s, &r).compensation_state, deleted);
        // Geometry undo does not invent a deleted AF declaration. Explicitly
        // assigning the restored gate creates the reference again.
        s.dispatch("undo_edit", json!({})).unwrap();
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        assert_eq!(target(&s, &r).compensation_state, before);
        assert_eq!(bits(&s), raw);
        assert_eq!(bits(&reopened), raw);
    }
}

#[test]
fn manual_gate_deletion_prunes_immediately_but_defers_model_until_refresh() {
    for paired in [false, true] {
        let (mut s, r, owner, af) = setup(paired, false);
        let before = target(&s, &r).compensation_state.clone();
        delete(&mut s, &owner, &af);
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert!(
            target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        assert_eq!(target(&s, &r).compensation_state, before);
        // Edit history restores geometry only; it cannot resurrect an AF association.
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_eq!(target(&s, &r).compensation_state, before);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_eq!(target(&s, &r).compensation_state, before);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert!(target(&reopened, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert!(
            target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        assert_eq!(target(&reopened, &r).compensation_state, before);
        // Both the live transaction and an imported pending recipe must consume
        // their refresh request even when applying it removes output channels.
        s.dispatch(
            "refresh_reference_spectra",
            json!({"target_sample_id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
        assert_ordinary_background(&s, &r, paired);
        assert!(
            !target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        reopened
            .dispatch(
                "refresh_reference_spectra",
                json!({"target_sample_id":r["input"]["target_sample_id"]}),
            )
            .unwrap();
        assert_ordinary_background(&reopened, &r, paired);
        assert!(
            !target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        reopened.dispatch("undo_compensation", json!({})).unwrap();
        assert_eq!(target(&reopened, &r).compensation_state, before);
        assert!(target(&reopened, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        reopened.dispatch("redo_compensation", json!({})).unwrap();
        assert_ordinary_background(&reopened, &r, paired);
        assert_eq!(bits(&reopened), bits(&s));
    }
}

#[test]
fn empty_af_population_omits_numeric_source_without_pruning_structural_setup() {
    for paired in [false, true] {
        let (mut s, r, owner, af) = setup(paired, true);
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        s.dispatch(
            "set_gate",
            json!({"id":af,"shape":{"type":"range","min":300.,"max":320.}}),
        )
        .unwrap();
        let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
        assert_eq!(
            plan.input.autofluorescence.len(),
            if paired { 2 } else { 1 }
        );
        assert_eq!(
            plan.report["excluded_sources"].as_array().unwrap().len(),
            if paired { 2 } else { 1 }
        );
        assert_eq!(plan.status, FitStatus::Valid);
        assert_ordinary_background(&s, &r, paired);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(
            target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .autofluorescence
                .len(),
            if paired { 2 } else { 1 }
        );
        assert_ordinary_background(&reopened, &r, paired);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(target(&s, &r)
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .is_none());
        assert_eq!(names(target(&s, &r)).len(), if paired { 4 } else { 2 });
    }
}

#[test]
fn deleting_last_af_clears_outputs_automatically_or_after_explicit_manual_refresh() {
    for paired in [false, true] {
        for automatic in [false, true] {
            let (mut s, mut r, owner, af) = setup(paired, automatic);
            r["input"]["controls"] = json!([]);
            s.dispatch("apply_reference_spectra", r.clone()).unwrap();
            let before = target(&s, &r).compensation_state.clone();
            let raw = bits(&s);
            delete(&mut s, &owner, &af);
            assert!(target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .autofluorescence
                .is_empty());
            if !automatic {
                assert_eq!(target(&s, &r).compensation_state, before);
                assert!(
                    target(&s, &r)
                        .reference_spectra
                        .as_ref()
                        .unwrap()
                        .needs_update
                );
                let mut pending = Session::default();
                pending
                    .import_project(&s.export_project().unwrap())
                    .unwrap();
                assert_eq!(target(&pending, &r).compensation_state, before);
                assert!(pending.dispatch("undo_edit", json!({})).is_err());
                s.dispatch(
                    "refresh_reference_spectra",
                    json!({"target_sample_id":r["input"]["target_sample_id"]}),
                )
                .unwrap();
            }
            let sample = target(&s, &r);
            let plan = sample.reference_spectra.as_ref().unwrap();
            assert!(sample.compensation_state.is_none());
            assert_no_numeric_outputs(sample);
            assert_eq!(plan.status, FitStatus::Invalid);
            assert_eq!(
                plan.error.as_deref(),
                Some("No active reference sources remain after AF deletion")
            );
            assert!(!plan.needs_update);
            assert_eq!(plan.report["valid"], false);
            assert_eq!(plan.report["sources"], json!([]));
            let mut reopened = Session::default();
            reopened
                .import_project(&s.export_project().unwrap())
                .unwrap();
            assert!(target(&reopened, &r).compensation_state.is_none());
            assert!(target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .autofluorescence
                .is_empty());
            assert_eq!(bits(&reopened), raw);
            s.dispatch("undo_edit", json!({})).unwrap();
            assert!(s
                .samples
                .iter()
                .find(|s| s.id == owner)
                .unwrap()
                .gates
                .iter()
                .any(|g| g.id == af));
            assert!(target(&s, &r).compensation_state.is_none());
            assert!(target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .autofluorescence
                .is_empty());
        }
    }
}

#[test]
fn removing_last_af_preserves_downstream_gate_as_unavailable_without_numeric_filler() {
    for paired in [false, true] {
        let (mut s, mut r, owner, af) = setup(paired, true);
        r["input"]["controls"] = json!([]);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        s.dispatch(
            "select_sample",
            json!({"id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":5,"y":5,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        s.dispatch("add_gate",json!({"plot_id":plot,"name":"Dependent AF population","shape":{"type":"range","min":0.,"max":100.}})).unwrap();
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        let target_gates = target(&s, &r).gates.clone();
        let raw = bits(&s);
        s.dispatch("delete_gate", json!({"id":af})).unwrap();
        let retained = &target(&s, &r).gates[0];
        assert_eq!(retained.id, target_gates[0].id);
        assert_eq!(
            retained.geometry().unwrap().shape,
            target_gates[0].geometry().unwrap().shape
        );
        assert_eq!(
            target(&s, &r).data().channels[retained.geometry().unwrap().x].name,
            if paired { "AF-H" } else { "AF-A" }
        );
        assert_no_numeric_outputs(target(&s, &r));
        s.dispatch(
            "select_sample",
            json!({"id":r["input"]["target_sample_id"]}),
        )
        .unwrap();
        let view = s.view().unwrap();
        assert_eq!(view["gates"][0]["available"], false);
        assert!(view["gates"][0]["count"].is_null());
        assert_eq!(view["plot"]["available"], false);
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(s
            .samples
            .iter()
            .find(|s| s.id == owner)
            .unwrap()
            .gates
            .iter()
            .any(|g| g.id == af));
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_no_numeric_outputs(target(&s, &r));
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn shared_af_deletion_prunes_configuration_and_residual_authority_with_manual_pending() {
    for paired in [false, true] {
        let (mut s, r, owner, af) = setup(paired, true);
        let donor = r["input"]["target_sample_id"].as_str().unwrap().to_owned();
        let all = names(target(&s, &r));
        let ordinary = all
            .iter()
            .filter(|n| n.starts_with("Dye"))
            .cloned()
            .collect::<Vec<_>>();
        let mut recipients = vec![];
        for name in ["Automatic shared recipient", "Manual shared recipient"] {
            let mut d = target(&s, &r).original.clone();
            d.name = name.into();
            s.add_dataset(d).unwrap();
            recipients.push(s.active_id.clone().unwrap());
        }
        let sources=all.iter().map(|name| {
            if name.starts_with("AF") {json!({"source_name":name,"role":"af","selection":{"kind":"control","sample_id":donor},"unstained_owner":{"kind":"sample","sample_id":owner}})}
            else {json!({"source_name":name,"role":"dye","selection":{"kind":"control","sample_id":donor}})}
        }).collect::<Vec<_>>();
        let overrides = all
            .iter()
            .filter(|n| n.starts_with("AF"))
            .map(|n| json!({"source_name":n,"selection":{"kind":"control","sample_id":donor}}))
            .collect::<Vec<_>>();
        let config = json!({"name":"AF lifecycle specimen","paired":paired,"detectors":r["input"]["detectors"],"sources":sources,
            "members":[{"sample_id":donor,"own_sources":all,"overrides":overrides,"auto_update":true,"background_policy":"explicit","active_unstained_owner":{"kind":"sample","sample_id":owner}},
                {"sample_id":recipients[0],"own_sources":[],"auto_update":true,"background_policy":"explicit","active_unstained_owner":{"kind":"sample","sample_id":owner}},
                {"sample_id":recipients[1],"own_sources":[],"auto_update":false,"background_policy":"explicit","active_unstained_owner":{"kind":"sample","sample_id":owner}}],
            "backgrounds":[r["input"]["background"]],"solver":{"method":"ls"}});
        let view = s.dispatch("configure_spectral_specimen", config).unwrap();
        let specimen = view["spectral_specimens"][0]["id"].clone();
        s.dispatch("refresh_spectral_specimen", json!({"id":specimen}))
            .unwrap();
        s.dispatch("select_sample", json!({"id":donor})).unwrap();
        let af_index = if paired { 7 } else { 6 };
        s.dispatch(
            "quick_compensate",
            json!({"source":5,"target":af_index,"percent":15}),
        )
        .unwrap();
        s.dispatch(
            "quick_compensate",
            json!({"source":af_index,"target":5,"percent":20}),
        )
        .unwrap();
        s.dispatch("refresh_spectral_specimen", json!({"id":specimen}))
            .unwrap();
        let manual_before = s
            .samples
            .iter()
            .find(|s| s.id == recipients[1])
            .unwrap()
            .compensation_state
            .clone();
        let raw = bits(&s);
        delete(&mut s, &owner, &af);
        let group = &s.spectral_specimens[0];
        assert_eq!(
            group
                .config
                .sources
                .iter()
                .map(|x| x.source_name.clone())
                .collect::<Vec<_>>(),
            ordinary
        );
        let member = group
            .config
            .members
            .iter()
            .find(|m| m.sample_id == donor)
            .unwrap();
        assert_eq!(member.own_sources, ordinary);
        assert!(member.overrides.is_empty());
        let authority = &s
            .samples
            .iter()
            .find(|s| s.id == donor)
            .unwrap()
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns;
        assert_eq!(
            authority
                .keys()
                .cloned()
                .collect::<std::collections::BTreeSet<_>>(),
            ordinary.iter().cloned().collect()
        );
        assert!(authority
            .values()
            .all(|column| column.keys().all(|n| !n.starts_with("AF"))));
        let mut recipient_request = r.clone();
        recipient_request["input"]["target_sample_id"] = json!(recipients[0]);
        assert_ordinary_background(&s, &recipient_request, paired);
        let manual = s.samples.iter().find(|s| s.id == recipients[1]).unwrap();
        assert_eq!(manual.compensation_state, manual_before);
        let state = manual.spectral_control.as_ref().unwrap();
        assert!(state.needs_update);
        assert_eq!(
            state
                .pending_model
                .as_ref()
                .unwrap()
                .source_channels
                .as_ref()
                .unwrap()
                .iter()
                .map(|c| c.name.clone())
                .collect::<Vec<_>>(),
            ordinary
        );
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(
            reopened
                .samples
                .iter()
                .find(|s| s.id == recipients[1])
                .unwrap()
                .compensation_state,
            manual_before
        );
        assert!(
            reopened
                .samples
                .iter()
                .find(|s| s.id == recipients[1])
                .unwrap()
                .spectral_control
                .as_ref()
                .unwrap()
                .needs_update
        );
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":specimen}))
            .unwrap();
        recipient_request["input"]["target_sample_id"] = json!(recipients[1]);
        assert_ordinary_background(&reopened, &recipient_request, paired);
        assert!(
            !reopened
                .samples
                .iter()
                .find(|s| s.id == recipients[1])
                .unwrap()
                .spectral_control
                .as_ref()
                .unwrap()
                .needs_update
        );
        assert_eq!(bits(&reopened), raw);
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn shared_last_af_removal_persists_empty_group_and_defers_manual_output_clear() {
    for paired in [false, true] {
        let (mut s, mut r, owner, af) = setup(paired, true);
        r["input"]["controls"] = json!([]);
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let donor = r["input"]["target_sample_id"].as_str().unwrap().to_owned();
        let all = names(target(&s, &r));
        let mut recipients = vec![];
        for name in ["Empty automatic recipient", "Empty manual recipient"] {
            let mut d = target(&s, &r).original.clone();
            d.name = name.into();
            s.add_dataset(d).unwrap();
            recipients.push(s.active_id.clone().unwrap());
        }
        let sources=all.iter().map(|n|json!({"source_name":n,"role":"af","selection":{"kind":"control","sample_id":donor},"unstained_owner":{"kind":"sample","sample_id":owner}})).collect::<Vec<_>>();
        let cfg = json!({"name":"Last AF specimen","paired":paired,"detectors":r["input"]["detectors"],"sources":sources,
            "members":[{"sample_id":donor,"own_sources":all,"auto_update":true,"active_unstained_owner":{"kind":"sample","sample_id":owner}},
                {"sample_id":recipients[0],"own_sources":[],"auto_update":true,"active_unstained_owner":{"kind":"sample","sample_id":owner}},
                {"sample_id":recipients[1],"own_sources":[],"auto_update":false,"active_unstained_owner":{"kind":"sample","sample_id":owner}}],
            "backgrounds":[r["input"]["background"]],"solver":{"method":"ls"}});
        let view = s.dispatch("configure_spectral_specimen", cfg).unwrap();
        let specimen = view["spectral_specimens"][0]["id"].clone();
        s.dispatch("refresh_spectral_specimen", json!({"id":specimen}))
            .unwrap();
        let accepted = s
            .samples
            .iter()
            .find(|s| s.id == recipients[1])
            .unwrap()
            .compensation_state
            .clone();
        let raw = bits(&s);
        delete(&mut s, &owner, &af);
        assert!(s.spectral_specimens[0].config.sources.is_empty());
        assert!(s.spectral_specimens[0]
            .config
            .members
            .iter()
            .all(|m| m.own_sources.is_empty()));
        for id in [&donor, &recipients[0]] {
            let sample = s.samples.iter().find(|s| &s.id == id).unwrap();
            assert!(sample.compensation_state.is_none());
            assert_no_numeric_outputs(sample);
            assert!(!sample.spectral_control.as_ref().unwrap().needs_update);
            assert!(sample
                .spectral_control
                .as_ref()
                .unwrap()
                .residual_columns
                .is_empty());
        }
        let manual = s.samples.iter().find(|s| s.id == recipients[1]).unwrap();
        assert_eq!(manual.compensation_state, accepted);
        assert!(manual.spectral_control.as_ref().unwrap().needs_update);
        assert!(manual
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model
            .is_none());
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert!(reopened.spectral_specimens[0].config.sources.is_empty());
        assert_eq!(
            reopened
                .samples
                .iter()
                .find(|s| s.id == recipients[1])
                .unwrap()
                .compensation_state,
            accepted
        );
        reopened
            .dispatch("refresh_spectral_specimen", json!({"id":specimen}))
            .unwrap();
        let manual = reopened
            .samples
            .iter()
            .find(|s| s.id == recipients[1])
            .unwrap();
        assert!(manual.compensation_state.is_none());
        assert_no_numeric_outputs(manual);
        assert!(!manual.spectral_control.as_ref().unwrap().needs_update);
        let mut cleared = Session::default();
        cleared
            .import_project(&reopened.export_project().unwrap())
            .unwrap();
        assert!(cleared
            .samples
            .iter()
            .find(|s| s.id == recipients[1])
            .unwrap()
            .compensation_state
            .is_none());
        assert_eq!(bits(&cleared), raw);
    }
}

#[test]
fn deleted_positive_gate_prunes_disabled_and_inactive_af_declarations() {
    for paired in [false, true] {
        for disabled in [false, true] {
            let (mut s, mut r, owner, af) = setup(paired, true);
            if disabled {
                for row in r["input"]["autofluorescence"].as_array_mut().unwrap() {
                    row["enabled"] = json!(false);
                }
            } else {
                r["input"]["active_unstained_sample_id"] =
                    r["input"]["controls"][0]["sample_id"].clone();
            }
            s.dispatch("apply_reference_spectra", r.clone()).unwrap();
            let before = target(&s, &r).compensation_state.clone();
            let raw = bits(&s);
            delete(&mut s, &owner, &af);
            let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
            assert!(plan.input.autofluorescence.is_empty());
            assert_eq!(plan.status, FitStatus::Valid);
            assert_eq!(target(&s, &r).compensation_state, before);
            assert_eq!(bits(&s), raw);
        }
    }
}

#[test]
fn deleting_geometric_af_negative_clears_selection_and_refits_positive_only() {
    for paired in [false, true] {
        let (mut s, mut r, owner, af) = setup(paired, true);
        let negative = r["input"]["background"].clone();
        for row in r["input"]["autofluorescence"].as_array_mut().unwrap() {
            row["negative"] = negative.clone();
        }
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let before = target(&s, &r).compensation_state.clone();
        let mut declared = target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .clone();
        for row in &mut declared {
            row.negative = None;
        }
        let raw = bits(&s);
        delete(&mut s, &owner, negative["gate_id"].as_str().unwrap());
        let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
        assert_eq!(plan.input.autofluorescence, declared);
        assert_eq!(plan.status, FitStatus::Valid);
        assert!(s
            .samples
            .iter()
            .find(|s| s.id == owner)
            .unwrap()
            .gates
            .iter()
            .any(|g| g.id == af));
        assert_ne!(target(&s, &r).compensation_state, before);
        let m = target(&s, &r).compensation_state.as_ref().unwrap();
        // Positive-only AF: H=[10,100]/100, A=[60,30]/60.
        let names = m.source_channels.as_ref().unwrap();
        for (detector, source, expected) in [
            ("D0-H", "AF-H", 0.1),
            ("D1-H", "AF-H", 1.),
            ("D0-A", "AF-A", 1.),
            ("D1-A", "AF-A", 0.5),
        ] {
            if let Some(col) = names.iter().position(|c| c.name == source) {
                let row = m
                    .channels
                    .iter()
                    .position(|i| target(&s, &r).original.channels[*i].name == detector)
                    .unwrap();
                assert!((m.matrix[row][col] - expected).abs() < 1e-12);
            }
        }
        let applied = target(&s, &r).compensation_state.clone();
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(
            target(&s, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .autofluorescence,
            declared
        );
        assert_eq!(target(&s, &r).compensation_state, applied);
        s.dispatch("redo_edit", json!({})).unwrap();
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(target(&reopened, &r).compensation_state, applied);
        assert_eq!(
            target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .input
                .autofluorescence,
            declared
        );
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn deleting_plot_with_af_positive_gate_uses_same_structural_pruning() {
    for paired in [false, true] {
        let (mut s, mut r, owner, _) = setup(paired, true);
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        s.dispatch("create_plot", json!({})).unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        let af = gate(&mut s, "AF on dedicated plot", 100., 120.);
        for row in r["input"]["autofluorescence"].as_array_mut().unwrap() {
            row["positive_gate_id"] = json!(af);
        }
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let raw = bits(&s);
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        s.dispatch(
            "delete_plot",
            json!({"plot_id":plot,"dependency_policy":"reset_populations"}),
        )
        .unwrap();
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_ordinary_background(&s, &r, paired);
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn manual_af_negative_reset_holds_model_and_survives_reopen_until_refresh() {
    for paired in [false, true] {
        let (mut s, mut r, owner, _) = setup(paired, false);
        let negative = r["input"]["background"].clone();
        for af in r["input"]["autofluorescence"].as_array_mut().unwrap() {
            af["negative"] = negative.clone();
        }
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let accepted = target(&s, &r).compensation_state.clone();
        let raw = bits(&s);
        delete(&mut s, &owner, negative["gate_id"].as_str().unwrap());
        let plan = target(&s, &r).reference_spectra.as_ref().unwrap();
        assert!(plan.needs_update);
        assert!(plan
            .input
            .autofluorescence
            .iter()
            .all(|af| af.negative.is_none()));
        assert_eq!(target(&s, &r).compensation_state, accepted);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(target(&reopened, &r).compensation_state, accepted);
        reopened
            .dispatch(
                "refresh_reference_spectra",
                json!({"target_sample_id":r["input"]["target_sample_id"]}),
            )
            .unwrap();
        assert_ne!(target(&reopened, &r).compensation_state, accepted);
        assert!(
            !target(&reopened, &r)
                .reference_spectra
                .as_ref()
                .unwrap()
                .needs_update
        );
        assert_eq!(bits(&reopened), raw);
    }
}

#[test]
fn logical_af_negative_deletion_retires_reference_and_restores_background() {
    for paired in [false, true] {
        let (mut s, mut r, owner, positive) = setup(paired, true);
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        s.dispatch("create_logical_gate",json!({"name":"Logical AF negative","logic":{"op":"not","left_id":null,"right_id":positive}})).unwrap();
        let negative = s.active().unwrap().gates.last().unwrap().id.clone();
        for af in r["input"]["autofluorescence"].as_array_mut().unwrap() {
            af["negative"] = json!({"sample_id":owner,"gate_id":negative});
        }
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let raw = bits(&s);
        delete(&mut s, &owner, &negative);
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_ordinary_background(&s, &r, paired);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(target(&s, &r)
            .reference_spectra
            .as_ref()
            .unwrap()
            .input
            .autofluorescence
            .is_empty());
        assert_ordinary_background(&s, &r, paired);
        s.dispatch("redo_edit", json!({})).unwrap();
        assert_eq!(bits(&s), raw);
    }
}

#[test]
fn geometric_af_negative_reset_preserves_shared_source_and_residual_authority() {
    for paired in [false, true] {
        let (mut s, mut r, owner, _) = setup(paired, true);
        let negative = r["input"]["background"].clone();
        for af in r["input"]["autofluorescence"].as_array_mut().unwrap() {
            af["negative"] = negative.clone();
        }
        r["input"]["background"] = Value::Null;
        s.dispatch("apply_reference_spectra", r.clone()).unwrap();
        let donor = r["input"]["target_sample_id"].as_str().unwrap().to_owned();
        let all = names(target(&s, &r));
        let mut recipients = vec![];
        for name in ["Auto AF negative receiver", "Manual AF negative receiver"] {
            let mut data = target(&s, &r).original.clone();
            data.name = name.into();
            s.add_dataset(data).unwrap();
            recipients.push(s.active_id.clone().unwrap());
        }
        let sources=all.iter().map(|name|if name.starts_with("AF") {json!({"source_name":name,"role":"af","selection":{"kind":"control","sample_id":donor},"unstained_owner":{"kind":"sample","sample_id":owner}})} else {json!({"source_name":name,"role":"dye","selection":{"kind":"control","sample_id":donor}})}).collect::<Vec<_>>();
        let config = json!({"name":"AF negative panel","paired":paired,"detectors":r["input"]["detectors"],"sources":sources,"members":[{"sample_id":donor,"own_sources":all,"auto_update":true,"background_policy":"explicit","active_unstained_owner":{"kind":"sample","sample_id":owner}},{"sample_id":recipients[0],"auto_update":true,"background_policy":"explicit","active_unstained_owner":{"kind":"sample","sample_id":owner}},{"sample_id":recipients[1],"auto_update":false,"background_policy":"explicit","active_unstained_owner":{"kind":"sample","sample_id":owner}}],"solver":{"method":"ls"}});
        let view = s.dispatch("configure_spectral_specimen", config).unwrap();
        let id = view["spectral_specimens"][0]["id"].clone();
        s.dispatch("select_sample", json!({"id":donor})).unwrap();
        s.dispatch(
            "quick_compensate",
            json!({"source":5,"target":if paired{7}else{6},"percent":15}),
        )
        .unwrap();
        s.dispatch("refresh_spectral_specimen", json!({"id":id}))
            .unwrap();
        let groups = s.spectral_specimens.clone();
        let authority = target(&s, &r)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns
            .clone();
        let accepted = s
            .samples
            .iter()
            .find(|s| s.id == recipients[1])
            .unwrap()
            .compensation_state
            .clone();
        let raw = bits(&s);
        delete(&mut s, &owner, negative["gate_id"].as_str().unwrap());
        assert_eq!(s.spectral_specimens, groups);
        assert_eq!(
            target(&s, &r)
                .spectral_control
                .as_ref()
                .unwrap()
                .residual_columns,
            authority
        );
        let automatic = s.samples.iter().find(|s| s.id == recipients[0]).unwrap();
        let manual = s.samples.iter().find(|s| s.id == recipients[1]).unwrap();
        assert_ne!(automatic.compensation_state, accepted);
        assert_eq!(manual.compensation_state, accepted);
        assert!(manual.spectral_control.as_ref().unwrap().needs_update);
        assert_eq!(
            automatic
                .compensation_state
                .as_ref()
                .unwrap()
                .residual_matrix,
            accepted.as_ref().unwrap().residual_matrix
        );
        // Independently invert each two-detector family then apply 15% Dye -> AF residual.
        let model = automatic.compensation_state.as_ref().unwrap();
        for basis in if paired { vec!["H", "A"] } else { vec!["A"] } {
            let raw_index = |name: &str| {
                automatic
                    .original
                    .channels
                    .iter()
                    .position(|c| c.name == name)
                    .unwrap()
            };
            let out_index = |name: &str| {
                automatic
                    .data()
                    .channels
                    .iter()
                    .position(|c| c.name == name)
                    .unwrap()
            };
            let (a, b, c, d) = if basis == "H" {
                (1., 0.1, 0.2, 1.)
            } else {
                (0.2, 1., 1., 0.5)
            };
            for i in 0..automatic.original.events() {
                let x = automatic.original.columns[raw_index(&format!("D0-{basis}"))][i] as f64;
                let y = automatic.original.columns[raw_index(&format!("D1-{basis}"))][i] as f64;
                let dye = (d * x - b * y) / (a * d - b * c);
                let af = (a * y - c * x) / (a * d - b * c)
                    - if !paired || basis == "H" {
                        0.15 * dye
                    } else {
                        0.
                    };
                assert!(
                    (automatic.data().columns[out_index(&format!("Dye-{basis}"))][i] as f64 - dye)
                        .abs()
                        < 1e-5
                );
                assert!(
                    (automatic.data().columns[out_index(&format!("AF-{basis}"))][i] as f64 - af)
                        .abs()
                        < 1e-5
                );
            }
        }
        assert!(model
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .any(|c| c.name.starts_with("AF")));
        assert_eq!(bits(&s), raw);
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(reopened.spectral_specimens, groups);
        assert_eq!(
            reopened
                .samples
                .iter()
                .find(|s| s.id == recipients[1])
                .unwrap()
                .compensation_state,
            accepted
        );
    }
}

#[test]
fn batch_preview_warns_about_reference_loss_and_undo_restores_both_drawings() {
    for paired in [false, true] {
        let (mut s, r, owner, af) = setup(paired, true);
        s.dispatch("select_sample", json!({"id":owner})).unwrap();
        let extra = gate(&mut s, "Other population", 8., 12.);
        let req = json!({"sample_id":owner,"ids":[extra,af]});
        let raw = bits(&s);
        let snapshot = s.export_project().unwrap();
        let preview = s.dispatch("gate_delete_impact", req.clone()).unwrap();
        assert_eq!(preview["affected_reference_gate_ids"], json!([af]));
        assert_eq!(preview["can_delete"], true);
        assert_eq!(s.export_project().unwrap(), snapshot);
        let deleted = s.dispatch("delete_gate", req).unwrap();
        assert_ordinary_background(&s, &r, paired);
        assert!(!s.active().unwrap().gates.iter().any(|g| g.id == extra || g.id == af));
        s.dispatch("undo_edit", json!({})).unwrap();
        assert!(s.active().unwrap().gates.iter().any(|g| g.id == extra));
        assert!(s.active().unwrap().gates.iter().any(|g| g.id == af));
        // A history replay restores the two drawings without declaring a new AF.
        assert!(target(&s, &r).reference_spectra.as_ref().unwrap().input.autofluorescence.is_empty());
        assert_eq!(s.dispatch("redo_edit", json!({})).unwrap()["gates"], deleted["gates"]);
        assert_eq!(bits(&s), raw);
    }
}
