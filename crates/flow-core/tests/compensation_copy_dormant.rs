//! A pasted model must not be replaced by an existing automatic recipe.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};

fn data(source: usize) -> Dataset {
    let columns = (0..3)
        .map(|column| {
            (0..12)
                .map(|event| {
                    if column == 0 {
                        return (event / 4) as f32 + 0.5 + (event % 4) as f32 * 0.01;
                    }
                    let signal = match (source, event / 4) {
                        (_, 0) => [0., 0.],
                        (0, 1) => [100., 20.],
                        (0, _) => [200., 80.],
                        (_, 1) => [10., 100.],
                        (_, _) => [40., 200.],
                    };
                    signal[column - 1] + [9., 10., 11., 12.][event % 4]
                })
                .collect()
        })
        .collect();
    Dataset {
        name: format!("Control {source}"),
        channels: ["Selector", "FL1-A", "FL2-A"]
            .iter()
            .map(|name| Channel {
                name: (*name).into(),
                label: (*name).into(),
                range: 10000.,
            })
            .collect(),
        columns,
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload).unwrap()
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|sample| sample.id == id).unwrap()
}
fn setup(spectral_member: bool) -> (Session, String, String, Value) {
    let mut s = Session::default();
    let mut controls = Vec::new();
    for source in 0..2 {
        s.add_dataset(data(source)).unwrap();
        let id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
        );
        let mut gates = Vec::new();
        for (name, min, max) in [("negative", 0, 1), ("positive", 1, 2)] {
            call(
                &mut s,
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            );
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"parameter":format!("FL{}-A",source+1),"sample_id":id,"positive_gate_id":gates[1],"negative_gate_id":gates[0],"statistic":"median"}));
    }
    let mut target_data = data(0);
    target_data.name = "Target with automatic recipe".into();
    target_data.columns = vec![vec![0.5], vec![104.], vec![60.]];
    s.add_dataset(target_data.clone()).unwrap();
    let target = s.active_id.clone().unwrap();
    let recipe = json!({"target_sample_id":target,"controls":controls});
    call(&mut s, "apply_auto_compensation", recipe.clone());
    if spectral_member {
        let references=recipe["controls"].as_array().unwrap().iter().enumerate().map(|(i,c)|json!({"source":{"name":format!("Dye{i}"),"label":format!("Dye{i}"),"range":10000.},"sample_id":c["sample_id"],"positive_gate_id":c["positive_gate_id"],"negative":{"sample_id":c["sample_id"],"gate_id":c["negative_gate_id"]}})).collect::<Vec<_>>();
        call(
            &mut s,
            "apply_reference_spectra",
            json!({"input":{"target_sample_id":target,"detectors":["FL1-A","FL2-A"],"controls":references},"unmixing":{"method":"ls"}}),
        );
        s.add_dataset(target_data.clone()).unwrap();
        let donor = s.active_id.clone().unwrap();
        call(
            &mut s,
            "compensate",
            json!({"channels":[1,2],"matrix":[[1.,0.15],[0.3,1.]],"method":"ls","source_channels":[{"name":"Dye0","label":"Dye0","range":10000.},{"name":"Dye1","label":"Dye1","range":10000.}]}),
        );
        call(
            &mut s,
            "configure_spectral_specimen",
            json!({"name":"Previous spectral assembly","detectors":["FL1-A","FL2-A"],"sources":[{"source_name":"Dye0","donor_id":donor,"role":"dye"},{"source_name":"Dye1","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["Dye0","Dye1"]},{"sample_id":target}],"solver":{"method":"ls"}}),
        );
        assert_eq!(
            sample(&s, &target)
                .compensation_state
                .as_ref()
                .unwrap()
                .method,
            "ls"
        );
    }
    target_data.name = "Independent pasted model".into();
    s.add_dataset(target_data).unwrap();
    let source = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[1,2],"matrix":[[1.,0.3],[0.25,1.]],"method":"compensation"}),
    );
    assert!(sample(&s, &target).auto_compensation.is_some());
    (s, target, source, recipe)
}
fn check_pasted(s: &Session, target: &str) {
    let sample = sample(s, target);
    let model = sample.compensation_state.as_ref().unwrap();
    assert_eq!(
        model.matrix,
        vec![vec![1., 0.3], vec![0.25, 1.]],
        "automatic recipe must not overwrite accepted paste"
    );
    assert_eq!(model.channels, vec![1, 2]);
    let expected = [
        (104. - 0.3 * 60.) / (1. - 0.3 * 0.25),
        (60. - 0.25 * 104.) / (1. - 0.3 * 0.25),
    ];
    for (i, value) in expected.into_iter().enumerate() {
        assert!((sample.data().columns[i + 1][0] as f64 - value).abs() < 1e-5);
    }
}
fn paste_lifecycle(spectral_member: bool) {
    let (mut s, target, source, recipe) = setup(spectral_member);
    let before = sample(&s, &target).compensation_state.clone();
    let groups = s.spectral_specimens.clone();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    check_pasted(&s, &target);
    assert!(sample(&s, &target).spectral_control.is_none());
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(sample(&s, &target).compensation_state, before);
    assert_eq!(s.spectral_specimens, groups);
    call(&mut s, "redo_compensation", json!({}));
    check_pasted(&s, &target);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    check_pasted(&reopened, &target);
    for control in recipe["controls"].as_array().unwrap() {
        call(
            &mut reopened,
            "select_sample",
            json!({"id":control["sample_id"]}),
        );
        call(
            &mut reopened,
            "set_gate",
            json!({"id":control["positive_gate_id"],"shape":{"type":"range","min":2,"max":3}}),
        );
    }
    check_pasted(&reopened, &target);
    call(
        &mut reopened,
        "resume_auto_compensation",
        json!({"target_sample_id":target}),
    );
    let sample = sample(&reopened, &target);
    let model = sample.compensation_state.as_ref().unwrap();
    for (actual, expected) in model.matrix.iter().flatten().zip([1., 0.2, 0.4, 1.]) {
        assert!((actual - expected).abs() < 1e-6);
    }
    assert!((sample.data().columns[1][0] - 100.).abs() < 1e-5);
    assert!((sample.data().columns[2][0] - 20.).abs() < 1e-5);
}

#[test]
fn ordinary_target_copy_protects_saved_auto_recipe_until_explicit_return_to_automatic() {
    paste_lifecycle(false);
}

#[test]
fn native_spectral_recipient_ordinary_copy_does_not_resume_dormant_automatic_recipe() {
    paste_lifecycle(true);
}

#[test]
fn copied_rows_equal_to_automatic_baseline_stay_fixed_when_control_populations_change() {
    let (mut s, target, source, recipe) = setup(false);
    let baseline = sample(&s, &target).compensation_state.clone().unwrap();
    call(&mut s, "select_sample", json!({"id":source}));
    call(
        &mut s,
        "compensate",
        serde_json::to_value(&baseline).unwrap(),
    );
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    assert_eq!(
        sample(&s, &target).compensation_state.as_ref(),
        Some(&baseline)
    );
    for control in recipe["controls"].as_array().unwrap() {
        call(&mut s, "select_sample", json!({"id":control["sample_id"]}));
        call(
            &mut s,
            "set_gate",
            json!({"id":control["positive_gate_id"],"shape":{"type":"range","min":2,"max":3}}),
        );
    }
    assert_eq!(
        sample(&s, &target).compensation_state.as_ref(),
        Some(&baseline),
        "coincident baseline coefficients are still part of the accepted snapshot"
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    assert_eq!(
        sample(&reopened, &target).compensation_state.as_ref(),
        Some(&baseline)
    );
    call(
        &mut reopened,
        "resume_auto_compensation",
        json!({"target_sample_id":target}),
    );
    let model = sample(&reopened, &target)
        .compensation_state
        .as_ref()
        .unwrap();
    assert!((model.matrix[1][0] - 0.4).abs() < 1e-6);
    assert!((model.matrix[0][1] - 0.2).abs() < 1e-6);
}

#[test]
fn smaller_copied_channel_domain_does_not_expand_from_a_fully_manual_old_recipe() {
    let (mut s, target, source, recipe) = setup(false);
    let before = sample(&s, &target).compensation_state.clone();
    call(&mut s, "select_sample", json!({"id":source}));
    call(
        &mut s,
        "compensate",
        json!({"channels":[1],"matrix":[[1.]],"method":"compensation"}),
    );
    let copied = sample(&s, &source).compensation_state.clone();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    let check = |s: &Session| {
        let target = sample(s, &target);
        assert_eq!(
            target.compensation_state, copied,
            "a complete manual snapshot keeps the source-selected domain exactly"
        );
        assert_eq!(
            target.compensation_state.as_ref().unwrap().channels,
            vec![1]
        );
        assert_eq!(target.data().columns[1], vec![104.]);
        assert_eq!(target.data().columns[2], vec![60.]);
    };
    check(&s);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(sample(&s, &target).compensation_state, before);
    call(&mut s, "redo_compensation", json!({}));
    check(&s);
    let mut reopened = Session::default();
    reopened
        .import_project(&s.export_project().unwrap())
        .unwrap();
    check(&reopened);
    for control in recipe["controls"].as_array().unwrap() {
        call(
            &mut reopened,
            "select_sample",
            json!({"id":control["sample_id"]}),
        );
        call(
            &mut reopened,
            "set_gate",
            json!({"id":control["positive_gate_id"],"shape":{"type":"range","min":2,"max":3}}),
        );
    }
    check(&reopened);
    call(
        &mut reopened,
        "resume_auto_compensation",
        json!({"target_sample_id":target}),
    );
    assert_eq!(
        sample(&reopened, &target)
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![1, 2]
    );
}

#[test]
fn published_auto_control_checks_all_donor_acquisitions_on_fcs_import() {
    let (mut s, source, recipient, recipe) = setup(false);
    call(
        &mut s,
        "create_experiment_node",
        json!({"kind":"group","name":"Published"}),
    );
    let h = s.resolved_experiment_hierarchy();
    let group = &h.nodes.iter().find(|n| n.name == "Published").unwrap().id;
    call(
        &mut s,
        "create_experiment_node",
        json!({"parent_id":group,"kind":"specimen","name":"Input"}),
    );
    let h = s.resolved_experiment_hierarchy();
    let input = &h.nodes.iter().find(|n| n.name == "Input").unwrap().id;
    for id in [&source, &recipient] {
        call(
            &mut s,
            "move_experiment_sample",
            json!({"sample_id":id,"specimen_id":input}),
        );
    }
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":source}),
    );
    call(
        &mut s,
        "set_compensation_scope",
        json!({"source_id":source,"enabled":true}),
    );
    call(&mut s, "select_sample", json!({"id":recipient}));
    let mut data = data(0);
    data.metadata.insert("$P2V".into(), "437".into());
    let bytes = flow_core::fcs::write_fcs(&data, None).unwrap();
    for donor in recipe["controls"].as_array().unwrap() {
        let mut candidate = s.clone();
        let provider = candidate
            .samples
            .iter_mut()
            .find(|p| p.id == donor["sample_id"])
            .unwrap();
        provider
            .original
            .metadata
            .insert("$P2N".into(), "FL1-A".into());
        provider
            .original
            .metadata
            .insert("$P2V".into(), "478".into());
        let v = candidate.import_fcs("new", &bytes).unwrap();
        assert_eq!(v["compensation_inheritance"][0]["reason"], "gain");
        assert!(candidate.active().unwrap().compensation_source_id.is_none());
    }
    let mut stale = s.clone();
    let authority = stale.samples.iter_mut().find(|s| s.id == source).unwrap();
    authority.auto_compensation.as_mut().unwrap().status =
        flow_core::auto_compensation_live::FitStatus::Invalid;
    let skipped = stale.import_fcs("stale", &bytes).unwrap();
    assert_eq!(skipped["compensation_inheritance"][0]["reason"], "source");
    assert!(stale.active().unwrap().compensation_source_id.is_none());
    let v = s.import_fcs("linked", &bytes).unwrap();
    assert_eq!(v["compensation_inheritance"][0]["source_id"], source);
    assert_eq!(v["compensation_inheritance"][0]["status"], "linked");
    assert_eq!(
        s.active().unwrap().compensation_state,
        sample(&s, &source).compensation_state
    );
}
