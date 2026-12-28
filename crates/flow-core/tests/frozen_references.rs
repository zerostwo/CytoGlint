//! Frozen reference choices remain executable without their originating specimen.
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
            vec![50., 100., 0.0],
            vec![20., 40., -0.0],
            vec![40., 80., 0.0],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, cmd: &str, payload: Value) -> Value {
    s.dispatch(cmd, payload)
        .unwrap_or_else(|e| panic!("{cmd}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn context(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id)).unwrap()["compensation_palette"].clone()
}
fn bits(s: &Session, id: &str) -> Vec<Vec<u32>> {
    sample(s, id)
        .original
        .columns
        .iter()
        .map(|c| c.iter().map(|x| x.to_bits()).collect())
        .collect()
}
fn reopen(s: &Session) -> Session {
    let mut next = Session::default();
    next.import_project(&s.export_project().unwrap()).unwrap();
    next
}
fn library(
    id: &str,
    title: &str,
    source: &str,
    values: [f64; 4],
    material: &str,
    role: &str,
) -> Value {
    let mut entry = json!({"setup_id":id,"entry":{"id":format!("entry-{id}"),"revision":1,"title":title,"role":role,"material":material,"detectors":["D0-A","D1-A","D2-A","D3-A"],"spectra":[{"source":channel(source),"values":values,"normalization":"peak"}]}});
    if role == "unstained" {
        entry["entry"]["background"] = json!([1., 2., 3., 4.]);
    }
    entry
}
struct Fixture {
    s: Session,
    group: String,
    donors: Vec<String>,
    target: String,
}
fn setup(scope: &str, kind: &str) -> Fixture {
    let mut s = Session::default();
    let mut donors = vec![];
    for (name, a) in [("Selected donor", 0.2), ("Alternative donor", 0.35)] {
        s.add_dataset(data(name)).unwrap();
        donors.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[a,1.],[0.,0.],[0.,0.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.07],[0.15,1.]]}),
        );
    }
    let mut cfg = json!({"residual_sparse_publication":false,"name":"Frozen controls","detectors":["D0-A","D1-A","D2-A","D3-A"],"sources":[{"source_name":"A","donor_id":donors[0],"role":"dye"},{"source_name":"B","donor_id":donors[0],"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}},{"source_name":"AF-beads","selection":{"kind":"library","setup_id":"beads"},"role":"af","unstained_owner":{"kind":"library","setup_id":"beads"}}],"members":donors.iter().map(|id|json!({"sample_id":id,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}})).collect::<Vec<_>>(),"solver":{"method":"wls","weights":[1.,2.,3.,4.]},"local_library":[library("cells","Cells","AF-cells",[0.,0.,1.,0.],"cells","unstained"),library("beads","Beads","AF-beads",[0.,0.,0.,1.],"beads","unstained"),library("alternate-a","Alternative A","A",[1.,0.5,0.,0.],"cells","dye")]});
    cfg["local_library"].as_array_mut().unwrap().push(json!({"setup_id":"unavailable-a","entry":{"id":"unavailable-entry","revision":1,"title":"Missing detector context","role":"dye","material":"cells","detectors":["Missing"],"spectra":[{"source":channel("A"),"values":[1.],"normalization":"peak"}]}}));
    call(&mut s, "configure_spectral_specimen", cfg);
    let group = s.spectral_specimens[0].id.clone();
    s.add_dataset(data("Independent target")).unwrap();
    let target = s.active_id.clone().unwrap();
    // Reference-only paste preserves this bidirectional residual instead of the donor's.
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[0.2,1.],[0.,0.],[0.,0.]],"method":"ls","source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.11],[0.19,1.]]}),
    );
    if kind == "specimen" {
        call(
            &mut s,
            "copy_specimen_compensation",
            json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":scope}),
        );
    } else {
        call(
            &mut s,
            "share_compensation",
            json!({"source_id":donors[0],"target_ids":[target],"mode":"copy","scope":scope}),
        );
    }
    Fixture {
        s,
        group,
        donors,
        target,
    }
}
fn option(s: &Session, id: &str, name: &str, kind: &str, origin_id: &str) -> String {
    let p = context(s, id);
    let sources = p["frozen"]["sources"]
        .as_array()
        .expect("Executable frozen options");
    let source = sources.iter().find(|x| x["name"] == name).unwrap();
    source["options"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| {
            o["origin"]["kind"] == kind
                && (o["origin"]["setup_id"] == origin_id || o["origin"]["sample_id"] == origin_id)
        })
        .unwrap_or_else(|| panic!("No option {name}/{kind}/{origin_id}: {source}"))
        .get("id")
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}
fn apply(s: &mut Session, id: &str, owner: Option<&str>, disabled: &[&str], selections: Value) {
    call(
        s,
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":owner,"disabled_sources":disabled,"selections":selections}),
    );
}
fn check(s: &Session, id: &str, a: f64, rab: f64, rba: f64, af: Option<(&str, f64)>) {
    let t = sample(s, id);
    let m = t.compensation_state.as_ref().unwrap();
    assert_eq!(m.method, "wls");
    assert_eq!(m.weights, Some(vec![1., 2., 3., 4.]));
    for event in 0..2 {
        let scale = (event + 1) as f64;
        let unmixed_a = (100. - 0.1 * 50.) / (1. - 0.1 * a) * scale;
        let unmixed_b = (50. - a * 100.) / (1. - 0.1 * a) * scale;
        for (name, expected) in [
            ("A", (unmixed_a - rab * unmixed_b) / (1. - rab * rba)),
            ("B", (unmixed_b - rba * unmixed_a) / (1. - rab * rba)),
        ] {
            let col = t
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap();
            let actual = t.data().columns[col][event] as f64;
            assert!(
                (actual - expected).abs() < 2e-5,
                "{name}: actual {actual}, expected {expected}"
            );
        }
        if let Some((name, value)) = af {
            let col = t
                .data()
                .channels
                .iter()
                .position(|c| c.name == name)
                .unwrap();
            assert!((t.data().columns[col][event] as f64 - value * scale).abs() < 1e-5);
        }
    }
}

#[test]
fn copied_library_and_control_choices_work_after_source_group_removal_and_donor_clear() {
    for scope in ["all", "reference"] {
        for kind in ["specimen", "sample"] {
            let mut f = setup(scope, kind);
            let raw = bits(&f.s, &f.target);
            let lib = option(&f.s, &f.target, "A", "library", "alternate-a");
            let ctrl = option(&f.s, &f.target, "A", "control", &f.donors[1]);
            let (rab, rba) = if scope == "all" {
                (0.07, 0.15)
            } else {
                (0.11, 0.19)
            };
            call(&mut f.s, "remove_spectral_specimen", json!({"id":f.group}));
            for id in &f.donors {
                call(&mut f.s, "select_sample", json!({"id":id}));
                call(&mut f.s, "reset_compensation", json!({}));
            }
            f.s = reopen(&f.s);
            apply(
                &mut f.s,
                &f.target,
                Some("Cells"),
                &[],
                json!([{"source_name":"A","option_id":lib}]),
            );
            check(&f.s, &f.target, 0.5, rab, rba, Some(("AF-cells", 20.)));
            let accepted = sample(&f.s, &f.target).compensation_state.clone();
            let palette = context(&f.s, &f.target);
            apply(
                &mut f.s,
                &f.target,
                Some("Cells"),
                &[],
                json!([{"source_name":"A","option_id":ctrl}]),
            );
            check(&f.s, &f.target, 0.35, rab, rba, Some(("AF-cells", 20.)));
            call(&mut f.s, "undo_compensation", json!({}));
            assert_eq!(sample(&f.s, &f.target).compensation_state, accepted);
            assert_eq!(context(&f.s, &f.target), palette);
            call(&mut f.s, "redo_compensation", json!({}));
            check(&f.s, &f.target, 0.35, rab, rba, Some(("AF-cells", 20.)));
            f.s = reopen(&f.s);
            check(&f.s, &f.target, 0.35, rab, rba, Some(("AF-cells", 20.)));
            assert_eq!(bits(&f.s, &f.target), raw);
        }
    }
}

#[test]
fn owner_and_enable_switches_preserve_latent_residuals_solver_and_partial_source_selection() {
    let mut f = setup("all", "specimen");
    let lib = option(&f.s, &f.target, "A", "library", "alternate-a");
    let raw = bits(&f.s, &f.target);
    apply(
        &mut f.s,
        &f.target,
        Some("Cells"),
        &[],
        json!([{"source_name":"A","option_id":lib}]),
    );
    apply(&mut f.s, &f.target, Some("Beads"), &["B"], json!([]));
    let t = sample(&f.s, &f.target);
    let model = t.compensation_state.as_ref().unwrap();
    assert_eq!(
        model
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["A", "AF-beads"]
    );
    // One retained non-axis column under WLS: (x + 2*.5*y)/(1+2*.5^2).
    assert!((t.data().columns[4][0] as f64 - 100.).abs() < 1e-5);
    assert_eq!(t.data().columns[5][0], 40.);
    f.s = reopen(&f.s);
    apply(&mut f.s, &f.target, Some("Beads"), &[], json!([]));
    check(&f.s, &f.target, 0.5, 0.07, 0.15, Some(("AF-beads", 40.)));
    apply(&mut f.s, &f.target, None, &[], json!([]));
    check(&f.s, &f.target, 0.5, 0.07, 0.15, None);
    apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
    check(&f.s, &f.target, 0.5, 0.07, 0.15, Some(("AF-cells", 20.)));
    assert_eq!(bits(&f.s, &f.target), raw);
}

#[test]
fn onward_copy_keeps_independent_options_and_does_not_mutate_source() {
    let mut f = setup("all", "specimen");
    let lib = option(&f.s, &f.target, "A", "library", "alternate-a");
    apply(
        &mut f.s,
        &f.target,
        Some("Beads"),
        &[],
        json!([{"source_name":"A","option_id":lib}]),
    );
    let source = context(&f.s, &f.target);
    let source_model = sample(&f.s, &f.target).compensation_state.clone();
    f.s.add_dataset(data("Second generation copy")).unwrap();
    let target = f.s.active_id.clone().unwrap();
    call(
        &mut f.s,
        "share_compensation",
        json!({"source_id":f.target,"target_ids":[target],"scope":"all","mode":"copy"}),
    );
    f.s = reopen(&f.s);
    let ctrl = option(&f.s, &target, "A", "control", &f.donors[0]);
    apply(
        &mut f.s,
        &target,
        Some("Cells"),
        &[],
        json!([{"source_name":"A","option_id":ctrl}]),
    );
    check(&f.s, &target, 0.2, 0.07, 0.15, Some(("AF-cells", 20.)));
    assert_eq!(context(&f.s, &f.target), source);
    assert_eq!(sample(&f.s, &f.target).compensation_state, source_model);
}

#[test]
fn disabling_owner_af_uses_frozen_background_before_solve_and_addback_before_residual() {
    let mut f = setup("all", "specimen");
    let lib = option(&f.s, &f.target, "A", "library", "alternate-a");
    call(&mut f.s, "remove_spectral_specimen", json!({"id":f.group}));
    f.s = reopen(&f.s);
    apply(
        &mut f.s,
        &f.target,
        Some("Beads"),
        &["AF-beads"],
        json!([{"source_name":"A","option_id":lib}]),
    );
    let t = sample(&f.s, &f.target);
    let m = t.compensation_state.as_ref().unwrap();
    assert_eq!(
        m.spectral_background.as_ref().unwrap().detector_values,
        vec![1., 2., 3., 4.]
    );
    for event in 0..2 {
        let scale = (event + 1) as f64;
        // Fixed WLS uses source-normalization detector centers for addback.
        let a = (((100. * scale - 1.) - 0.1 * (50. * scale - 2.)) / 0.95 + 1.) as f32 as f64;
        let b = (((50. * scale - 2.) - 0.5 * (100. * scale - 1.)) / 0.95 + 2.) as f32 as f64;
        let expected = [
            (a - 0.07 * b) / (1. - 0.07 * 0.15),
            (b - 0.15 * a) / (1. - 0.07 * 0.15),
        ];
        for (index, value) in expected.into_iter().enumerate() {
            assert!((t.data().columns[4 + index][event] as f64 - value).abs() < 2e-5);
        }
    }
    let accepted = t.compensation_state.clone();
    f.s = reopen(&f.s);
    assert_eq!(sample(&f.s, &f.target).compensation_state, accepted);
    apply(&mut f.s, &f.target, Some("Beads"), &[], json!([]));
    assert!(sample(&f.s, &f.target)
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .is_none());
    check(&f.s, &f.target, 0.5, 0.07, 0.15, Some(("AF-beads", 40.)));
}

#[test]
fn invalid_choices_reject_atomically_and_version32_context_is_read_only() {
    let mut f = setup("all", "specimen");
    let lib = option(&f.s, &f.target, "A", "library", "alternate-a");
    for payload in [
        json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":[],"selections":[{"source_name":"A","option_id":"missing"}]}),
        json!({"sample_id":f.target,"active_owner":"Missing owner","disabled_sources":[],"selections":[]}),
        json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":["Unknown"],"selections":[]}),
        json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":[],"selections":[{"source_name":"B","option_id":lib}]}),
    ] {
        let before = f.s.export_project().unwrap();
        assert!(f.s.dispatch("apply_copied_references", payload).is_err());
        assert_eq!(f.s.export_project().unwrap(), before);
    }
    let mut old: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    assert_eq!(old["version"], 33);
    old["version"] = json!(32);
    for row in old["session"]["samples"].as_array_mut().unwrap() {
        if let Some(p) = row["compensation_palette"].as_object_mut() {
            p.remove("frozen");
        }
    }
    let mut legacy = Session::default();
    legacy.import_project(&old.to_string()).unwrap();
    let before = legacy.export_project().unwrap();
    assert!(legacy.dispatch("apply_copied_references",json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":[],"selections":[]})).is_err());
    assert_eq!(legacy.export_project().unwrap(), before);
    check(&legacy, &f.target, 0.2, 0.07, 0.15, Some(("AF-cells", 20.)));
}

#[test]
fn paired_choice_couples_same_dye_by_origin_and_preserves_independent_family_residuals() {
    let mut s = Session::default();
    let detector_names = ["D0-H", "D1-H", "D0-A", "D1-A"];
    let output_names = ["A-H", "B-H", "A-A", "B-A"];
    let mut donors = vec![];
    for (name, h, a) in [
        ("Selected paired donor", 0.2, 0.3),
        ("Alternate paired donor", 0.4, 0.6),
    ] {
        let mut raw = data(name);
        raw.channels = detector_names.map(channel).to_vec();
        s.add_dataset(raw).unwrap();
        donors.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1,2,3],"matrix":[[1.,0.1,0.,0.],[h,1.,0.,0.],[0.,0.,1.,0.2],[0.,0.,a,1.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":output_names.map(channel),"residual_matrix":[[1.,0.,0.,0.],[0.1,1.,0.,0.],[0.,0.,1.,0.],[0.,0.,0.2,1.]],"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0,1]},{"basis":"area","detector_indices":[2,3],"source_indices":[2,3]}]}),
        );
    }
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Paired frozen options","paired":true,"detectors":detector_names,"sources":output_names.iter().map(|name|json!({"source_name":name,"donor_id":donors[0],"role":"dye"})).collect::<Vec<_>>(),"members":donors.iter().map(|id|json!({"sample_id":id,"own_sources":output_names})).collect::<Vec<_>>(),"solver":{"method":"wls","weights":[1.,2.,3.,4.]}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    let mut raw = data("Paired independent recipient");
    raw.channels = detector_names.map(channel).to_vec();
    s.add_dataset(raw).unwrap();
    let target = s.active_id.clone().unwrap();
    let before = bits(&s, &target);
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":"all"}),
    );
    let alt = option(&s, &target, "A-H", "control", &donors[1]);
    let prior = context(&s, &target);
    apply(
        &mut s,
        &target,
        None,
        &[],
        json!([{"source_name":"A-H","option_id":alt}]),
    );
    let after = context(&s, &target);
    assert_eq!(
        after["frozen"]["selected"]["A-H"],
        after["frozen"]["selected"]["A-A"]
    );
    assert_ne!(
        after["frozen"]["selected"]["A-A"],
        prior["frozen"]["selected"]["A-A"]
    );
    assert_eq!(
        after["frozen"]["selected"]["B-H"],
        prior["frozen"]["selected"]["B-H"]
    );
    assert_eq!(
        after["frozen"]["selected"]["B-A"],
        prior["frozen"]["selected"]["B-A"]
    );
    s = reopen(&s);
    let m = sample(&s, &target).compensation_state.as_ref().unwrap();
    assert_eq!(
        m.matrix,
        vec![
            vec![1., 0.1, 0., 0.],
            vec![0.4, 1., 0., 0.],
            vec![0., 0., 1., 0.2],
            vec![0., 0., 0.6, 1.]
        ]
    );
    assert_eq!(
        m.residual_matrix,
        Some(vec![
            vec![1., 0., 0., 0.],
            vec![0.1, 1., 0., 0.],
            vec![0., 0., 1., 0.],
            vec![0., 0., 0.2, 1.]
        ])
    );
    for event in 0..2 {
        let scale = (event + 1) as f64;
        let h_a = (100. - 0.1 * 50.) / 0.96 * scale;
        let h_b = (50. - 0.4 * 100.) / 0.96 * scale;
        let a_a = (20. - 0.2 * 40.) / 0.88 * scale;
        let a_b = (40. - 0.6 * 20.) / 0.88 * scale;
        for (index, expected) in [h_a, h_b - 0.1 * h_a, a_a, a_b - 0.2 * a_a]
            .into_iter()
            .enumerate()
        {
            assert!(
                (sample(&s, &target).data().columns[4 + index][event] as f64 - expected).abs()
                    < 2e-5
            );
        }
    }
    assert_eq!(bits(&s, &target), before);
}

#[test]
fn unavailable_option_has_reason_and_nested_frozen_tampering_rejects_atomically() {
    let mut f = setup("all", "specimen");
    let unavailable = option(&f.s, &f.target, "A", "library", "unavailable-a");
    let p = context(&f.s, &f.target);
    let source = p["frozen"]["sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["name"] == "A")
        .unwrap();
    let option = source["options"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == unavailable)
        .unwrap();
    assert!(option["unavailable_reason"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    assert!(option["values"].is_null());
    let before = f.s.export_project().unwrap();
    let error=f.s.dispatch("apply_copied_references",json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":[],"selections":[{"source_name":"A","option_id":unavailable}]})).unwrap_err();
    assert!(error.to_lowercase().contains("unavailable"));
    assert_eq!(f.s.export_project().unwrap(), before);
    let baseline: Value = serde_json::from_str(&before).unwrap();
    for defect in [
        "old_schema",
        "duplicate_detector",
        "unknown_detector",
        "duplicate_source",
        "bad_role",
        "missing_selection",
        "duplicate_option",
        "wrong_values",
        "zero_values",
        "wrong_normalization",
        "bad_residual",
        "bad_background",
        "unknown_field",
    ] {
        let mut wire = baseline.clone();
        if defect == "old_schema" {
            wire["version"] = json!(32);
        }
        let sample = wire["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|row| row["id"] == f.target)
            .unwrap();
        let frozen = &mut sample["compensation_palette"]["frozen"];
        match defect {
            "duplicate_detector" => frozen["detectors"][0] = frozen["detectors"][1].clone(),
            "unknown_detector" => frozen["detectors"][0] = json!("Unknown detector"),
            "duplicate_source" => {
                frozen["sources"][0]["name"] = frozen["sources"][1]["name"].clone()
            }
            "bad_role" => frozen["sources"][0]["role"] = json!("af"),
            "missing_selection" => frozen["selected"]["A"] = json!("missing"),
            "duplicate_option" => {
                let duplicate = frozen["sources"][0]["options"][0].clone();
                frozen["sources"][0]["options"]
                    .as_array_mut()
                    .unwrap()
                    .push(duplicate);
            }
            "wrong_values" => frozen["sources"][0]["options"][0]["values"] = json!([1.]),
            "zero_values" => frozen["sources"][0]["options"][0]["values"] = json!([0., 0., 0., 0.]),
            "wrong_normalization" => {
                frozen["sources"][0]["options"][0]["normalization_index"] = json!(99)
            }
            "bad_residual" => frozen["residual_matrix"][0] = json!([1.]),
            "bad_background" => {
                frozen["backgrounds"][0]["families"][0]["detector_indices"][0] = json!(99)
            }
            "unknown_field" => frozen["sources"][0]["options"][0]["unrecognized"] = json!(true),
            "old_schema" => {}
            _ => unreachable!(),
        }
        let mut target = Session::default();
        target.add_dataset(data("Existing session")).unwrap();
        let original = target.export_project().unwrap();
        assert!(
            target.import_project(&wire.to_string()).is_err(),
            "accepted {defect}"
        );
        assert_eq!(target.export_project().unwrap(), original, "{defect}");
    }
}

#[test]
fn disabled_dye_keeps_plot_and_gate_identity_until_reenabled() {
    let mut f = setup("all", "specimen");
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    let plot = sample(&f.s, &f.target).active_plot_id.clone().unwrap();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":5,"y":5,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    call(
        &mut f.s,
        "add_gate",
        json!({"plot_id":plot,"name":"B gate survives omission","shape":{"type":"range","min":-1000,"max":1000}}),
    );
    let gate = sample(&f.s, &f.target).gates.last().unwrap().id.clone();
    apply(&mut f.s, &f.target, Some("Cells"), &["B"], json!([]));
    f.s = reopen(&f.s);
    let t = sample(&f.s, &f.target);
    let b = t
        .data()
        .channels
        .iter()
        .position(|c| c.name == "B")
        .expect("Disabled identity retained");
    assert!(t.data().unavailable_channels.contains_key(&b));
    let retained = t
        .gates
        .iter()
        .find(|g| g.id == gate)
        .unwrap()
        .geometry()
        .unwrap();
    assert_eq!(retained.x, b);
    assert_eq!(t.plots.iter().find(|p| p.id == plot).unwrap().settings.x, b);
    let view = f.s.view().unwrap();
    let summary = view["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == gate)
        .unwrap();
    assert_eq!(summary["available"], false);
    assert!(summary["count"].is_null());
    apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
    let t = sample(&f.s, &f.target);
    assert!(!t.data().unavailable_channels.contains_key(&b));
    let restored_axis = t
        .gates
        .iter()
        .find(|g| g.id == gate)
        .unwrap()
        .geometry()
        .unwrap()
        .x;
    assert_eq!(t.data().channels[restored_axis].name, "B");
    let view = f.s.view().unwrap();
    let summary = view["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == gate)
        .unwrap();
    assert_eq!(summary["available"], true);
    assert_eq!(summary["count"], 3);
}

#[test]
fn manual_residual_edit_updates_active_axes_preserving_hidden_coefficients_and_reference_edit_freezes_metadata_only(
) {
    let mut f = setup("all", "specimen");
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    apply(&mut f.s, &f.target, Some("Cells"), &["B"], json!([]));
    let mut edited =
        serde_json::to_value(sample(&f.s, &f.target).compensation_state.as_ref().unwrap()).unwrap();
    edited["residual_matrix"] = json!([[1., 0.], [0.2, 1.]]);
    call(&mut f.s, "compensate", edited);
    assert!(!context(&f.s, &f.target)["frozen"].is_null());
    f.s = reopen(&f.s);
    apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
    let m = sample(&f.s, &f.target).compensation_state.as_ref().unwrap();
    assert_eq!(
        m.residual_matrix,
        Some(vec![
            vec![1., 0.07, 0.],
            vec![0.15, 1., 0.],
            vec![0.2, 0., 1.]
        ])
    );
    let a = (100. - 0.1 * 50.) / 0.98;
    let b = (50. - 0.2 * 100.) / 0.98;
    let corrected_a = (a - 0.07 * b) / (1. - 0.07 * 0.15);
    assert!(
        (sample(&f.s, &f.target).data().columns[6][0] as f64 - (20. - 0.2 * corrected_a)).abs()
            < 2e-5
    );
    let before = context(&f.s, &f.target);
    let mut edit = serde_json::to_value(m).unwrap();
    edit["matrix"][0][0] = json!(2.);
    call(&mut f.s, "compensate", edit);
    let after = context(&f.s, &f.target);
    assert!(!after.is_null());
    assert!(after["frozen"].is_null());
    for key in [
        "origin",
        "owners",
        "dyes",
        "active_owner",
        "disabled_sources",
        "available_sources",
    ] {
        assert_eq!(after[key], before[key], "{key}");
    }
    let saved = f.s.export_project().unwrap();
    assert!(f.s.dispatch("apply_copied_references",json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":[],"selections":[]})).is_err());
    assert_eq!(f.s.export_project().unwrap(), saved);
    call(&mut f.s, "undo_compensation", json!({}));
    assert!(!context(&f.s, &f.target)["frozen"].is_null());
}

#[test]
fn reordered_target_detector_arrays_preserve_captured_basis_through_switch_and_roundtrip() {
    for kind in ["specimen", "sample"] {
        let mut f = setup("all", "specimen");
        let mut raw = data("Reordered independent recipient");
        raw.channels = ["D3-A", "D1-A", "D0-A", "D2-A"].map(channel).to_vec();
        raw.columns = vec![
            raw.columns[3].clone(),
            raw.columns[1].clone(),
            raw.columns[0].clone(),
            raw.columns[2].clone(),
        ];
        f.s.add_dataset(raw).unwrap();
        let target = f.s.active_id.clone().unwrap();
        let original = bits(&f.s, &target);
        if kind == "specimen" {
            call(
                &mut f.s,
                "copy_specimen_compensation",
                json!({"source_kind":"spectral_specimen","specimen_id":f.group,"target_ids":[target],"scope":"all"}),
            );
        } else {
            call(
                &mut f.s,
                "share_compensation",
                json!({"source_id":f.target,"target_ids":[target],"mode":"copy","scope":"all"}),
            );
        }
        f.s = reopen(&f.s);
        let alt = option(&f.s, &target, "A", "library", "alternate-a");
        apply(
            &mut f.s,
            &target,
            Some("Beads"),
            &[],
            json!([{"source_name":"A","option_id":alt}]),
        );
        assert_eq!(
            sample(&f.s, &target)
                .compensation_state
                .as_ref()
                .unwrap()
                .channels,
            vec![2, 1, 3, 0]
        );
        check(&f.s, &target, 0.5, 0.07, 0.15, Some(("AF-beads", 40.)));
        f.s = reopen(&f.s);
        check(&f.s, &target, 0.5, 0.07, 0.15, Some(("AF-beads", 40.)));
        assert_eq!(bits(&f.s, &target), original);
    }
}

fn set_active_residual(s: &mut Session, id: &str, rab: f64, rba: f64) {
    call(s, "select_sample", json!({"id":id}));
    let mut m = serde_json::to_value(sample(s, id).compensation_state.as_ref().unwrap()).unwrap();
    m["residual_matrix"] = json!([[1., rab, 0.], [rba, 1., 0.], [0., 0., 1.]]);
    call(s, "compensate", m);
}
fn assert_context_except_residual(before: &Value, after: &Value) {
    let mut before = before.clone();
    let mut after = after.clone();
    before["frozen"]
        .as_object_mut()
        .unwrap()
        .remove("residual_matrix");
    after["frozen"]
        .as_object_mut()
        .unwrap()
        .remove("residual_matrix");
    assert_eq!(after, before);
}
fn latent(p: &Value, row: &str, col: &str) -> f64 {
    let names = p["frozen"]["residual_names"].as_array().unwrap();
    let i = names.iter().position(|v| v == row).unwrap();
    let j = names.iter().position(|v| v == col).unwrap();
    p["frozen"]["residual_matrix"][i][j].as_f64().unwrap()
}

#[test]
fn residual_paste_between_copied_samples_transfers_disabled_source_columns_and_preserves_choices() {
    let mut f = setup("all", "specimen");
    let source = f.target.clone();
    f.s.add_dataset(data("Independent residual target"))
        .unwrap();
    let target = f.s.active_id.clone().unwrap();
    call(
        &mut f.s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    set_active_residual(&mut f.s, &target, 0.21, 0.31);
    apply(&mut f.s, &source, Some("Cells"), &["B"], json!([]));
    apply(&mut f.s, &target, Some("Cells"), &["B"], json!([]));
    let source_before = context(&f.s, &source);
    let before = context(&f.s, &target);
    let raw = bits(&f.s, &target);
    call(
        &mut f.s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"residual"}),
    );
    let after = context(&f.s, &target);
    assert_context_except_residual(&before, &after);
    assert_eq!(latent(&after, "A", "B"), 0.07);
    assert_eq!(latent(&after, "B", "A"), 0.15);
    assert_eq!(context(&f.s, &source), source_before);
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(context(&f.s, &target), before);
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(context(&f.s, &target), after);
    f.s = reopen(&f.s);
    apply(&mut f.s, &target, Some("Cells"), &[], json!([]));
    check(&f.s, &target, 0.2, 0.07, 0.15, Some(("AF-cells", 20.)));
    assert_eq!(bits(&f.s, &target), raw);
    assert_eq!(context(&f.s, &source), source_before);
}

#[test]
fn native_sample_and_specimen_residual_paste_replace_hidden_target_columns() {
    for source_kind in ["sample", "specimen"] {
        let mut f = setup("all", "specimen");
        set_active_residual(&mut f.s, &f.target, 0.21, 0.31);
        apply(&mut f.s, &f.target, Some("Cells"), &["B"], json!([]));
        let before = context(&f.s, &f.target);
        let source_model = sample(&f.s, &f.donors[0]).compensation_state.clone();
        if source_kind == "sample" {
            call(
                &mut f.s,
                "share_compensation",
                json!({"source_id":f.donors[0],"target_ids":[f.target],"mode":"copy","scope":"residual"}),
            );
        } else {
            call(
                &mut f.s,
                "copy_specimen_compensation",
                json!({"source_kind":"spectral_specimen","specimen_id":f.group,"target_ids":[f.target],"scope":"residual"}),
            );
        }
        let after = context(&f.s, &f.target);
        assert_context_except_residual(&before, &after);
        assert_eq!(latent(&after, "A", "B"), 0.07, "{source_kind}");
        assert_eq!(latent(&after, "B", "A"), 0.15, "{source_kind}");
        assert_eq!(sample(&f.s, &f.donors[0]).compensation_state, source_model);
        f.s = reopen(&f.s);
        apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
        check(&f.s, &f.target, 0.2, 0.07, 0.15, Some(("AF-cells", 20.)));
    }
}

#[test]
fn residual_reset_while_dye_disabled_clears_all_latent_axes_and_undo_restores_them() {
    let mut f = setup("all", "specimen");
    apply(&mut f.s, &f.target, Some("Beads"), &[], json!([]));
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    let mut model =
        serde_json::to_value(sample(&f.s, &f.target).compensation_state.as_ref().unwrap()).unwrap();
    model["residual_matrix"] = json!([[1., 0.07, 0.], [0.15, 1., 0.], [0.23, 0., 1.]]);
    call(&mut f.s, "compensate", model);
    apply(&mut f.s, &f.target, Some("Cells"), &["B"], json!([]));
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    let before = context(&f.s, &f.target);
    assert_eq!(latent(&before, "AF-beads", "A"), 0.23);
    let raw = bits(&f.s, &f.target);
    call(&mut f.s, "reset_residual", json!({}));
    let after = context(&f.s, &f.target);
    assert_context_except_residual(&before, &after);
    let matrix = after["frozen"]["residual_matrix"].as_array().unwrap();
    for (i, row) in matrix.iter().enumerate() {
        for (j, v) in row.as_array().unwrap().iter().enumerate() {
            assert_eq!(*v, json!(if i == j { 1. } else { 0. }));
        }
    }
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(context(&f.s, &f.target), before);
    call(&mut f.s, "redo_compensation", json!({}));
    assert_eq!(context(&f.s, &f.target), after);
    f.s = reopen(&f.s);
    apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
    check(&f.s, &f.target, 0.2, 0., 0., Some(("AF-cells", 20.)));
    assert_eq!(bits(&f.s, &f.target), raw);
}
