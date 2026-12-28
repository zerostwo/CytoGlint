//! Independent owner-transition expectations and numerical checks, not vendor execution.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
    spectral_specimen::SpecimenConfig,
};
use serde_json::{json, Value};
fn library(
    id: &str,
    material: &str,
    source: &str,
    values: Vec<f64>,
    background: Vec<f64>,
) -> Value {
    json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":id,"role":"unstained","material":material,"detectors":["D0-A","D1-A","D2-A","D3-A"],"spectra":[{"source":{"name":source,"label":source,"range":1000.},"values":values,"normalization":"peak"}],"background":background,"calibration":null}})
}
fn config() -> Value {
    json!({"name":"Owner transitions","detectors":["D0-A","D1-A","D2-A","D3-A"],
        "sources":[{"source_name":"A","selection":{"kind":"control","sample_id":"donor"},"role":"dye"},
            {"source_name":"B","selection":{"kind":"control","sample_id":"donor"},"role":"dye"},
            {"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}},
            {"source_name":"AF-beads","selection":{"kind":"library","setup_id":"beads"},"role":"af","unstained_owner":{"kind":"library","setup_id":"beads"}}],
        "members":[{"sample_id":"donor","own_sources":["A"],"background_policy":"automatic","disabled_sources":["AF-cells","AF-beads","B"]}],
        "control_materials":{"donor":"cells"},"local_library":[library("cells","cells","AF-cells",vec![0.,1.,0.,0.],vec![1.,2.,3.,4.]),library("beads","beads","AF-beads",vec![0.,0.,1.,0.],vec![5.,6.,7.,8.])],"solver":{"method":"ls"}})
}
fn typed(v: &Value) -> SpecimenConfig {
    serde_json::from_value(v.clone()).unwrap()
}
fn persisted() -> SpecimenConfig {
    let mut c = typed(&config());
    c.normalize_owner_defaults(None).unwrap();
    c
}
fn owner(c: &SpecimenConfig) -> Value {
    serde_json::to_value(c.resolved_owner(&c.members[0]).unwrap()).unwrap()
}
#[test]
fn defaults_preserve_new_flags_and_retention_preserves_disabled_af_across_library_reorder() {
    let mut c = typed(&config());
    let first = c.normalize_owner_defaults(None).unwrap();
    assert!(first[0].reset);
    assert!(first[0].reenabled_sources.is_empty());
    assert_eq!(
        c.members[0].disabled_sources,
        vec!["AF-cells", "AF-beads", "B"]
    );
    let old = c.clone();
    c.local_library.reverse();
    c.local_library
        .iter_mut()
        .find(|l| l.setup_id == "cells")
        .unwrap()
        .entry
        .material = "beads".into();
    let result = c.normalize_owner_defaults(Some(&old)).unwrap();
    assert!(!result[0].reset);
    assert!(result[0].reenabled_sources.is_empty());
    assert_eq!(owner(&c), json!({"kind":"library","setup_id":"cells"}));
    assert_eq!(
        c.members[0].disabled_sources,
        old.members[0].disabled_sources
    );
}
#[test]
fn same_owner_dye_reset_reenables_only_existing_matching_af_and_rejects_duplicate_flags() {
    let old = persisted();
    let mut c = old.clone();
    c.members[0].own_sources = vec!["B".into()];
    let result = c.normalize_owner_defaults(Some(&old)).unwrap();
    assert!(result[0].reset);
    assert_eq!(result[0].reenabled_sources, vec!["AF-cells"]);
    assert_eq!(c.members[0].disabled_sources, vec!["AF-beads", "B"]);
    assert_eq!(owner(&c), owner(&old));
    let mut duplicate = old.clone();
    duplicate.members[0].own_sources = vec!["B".into()];
    duplicate.members[0]
        .disabled_sources
        .push("AF-cells".into());
    assert!(duplicate.normalize_owner_defaults(Some(&old)).is_err());
    // A newly added target has no old AF flags to overwrite.
    let mut new_member = old.members[0].clone();
    new_member.sample_id = "new".into();
    let mut c = old.clone();
    c.members.push(new_member);
    c.control_materials
        .insert("new".into(), flow_core::spectral_choices::Material::Cells);
    let result = c.normalize_owner_defaults(Some(&old)).unwrap();
    assert!(result[1].reset);
    assert!(result[1].reenabled_sources.is_empty());
    assert_eq!(
        c.members[1].disabled_sources,
        old.members[0].disabled_sources
    );
}
#[test]
fn library_material_transition_resets_even_when_default_returns_same_identity() {
    let old = persisted();
    let mut c = old.clone();
    c.control_materials
        .insert("donor".into(), flow_core::spectral_choices::Material::Beads);
    c.local_library[0].entry.material = "beads".into();
    let result = c.normalize_owner_defaults(Some(&old)).unwrap();
    assert!(result[0].reset);
    assert_eq!(owner(&c), owner(&old));
    assert_eq!(result[0].reenabled_sources, vec!["AF-cells"]);
    // Missing old owner chooses another owner and does not enable other-owner AF.
    let mut c = old.clone();
    c.local_library.remove(0);
    let result = c.normalize_owner_defaults(Some(&old)).unwrap();
    assert!(result[0].reset);
    assert_eq!(result[0].reenabled_sources, vec!["AF-beads"]);
    assert_eq!(c.members[0].disabled_sources, vec!["AF-cells", "B"]);
}
#[test]
fn real_owner_retention_uses_prior_and_new_control_and_owner_materials() {
    use flow_core::spectral_choices::Material::{Beads, Cells};
    let mut v = config();
    v["backgrounds"] = json!([{"sample_id":"real","gate_id":"g"}]);
    v["control_materials"]["real"] = json!("cells");
    let mut old = typed(&v);
    old.normalize_owner_defaults(None).unwrap();
    assert_eq!(owner(&old), json!({"kind":"sample","sample_id":"real"}));
    for (control, background, retained) in [
        (Cells, Cells, true),
        (Cells, Beads, false),
        (Beads, Beads, true),
        (Beads, Cells, false),
    ] {
        let mut c = old.clone();
        c.control_materials.insert("donor".into(), control);
        c.control_materials.insert("real".into(), background);
        let report = c.normalize_owner_defaults(Some(&old)).unwrap();
        assert_eq!(!report[0].reset, retained);
    }
    // A cell control keeps its existing bead owner when that owner did not change.
    old.control_materials.insert("real".into(), Beads);
    let mut c = old.clone();
    c.backgrounds.insert(
        0,
        serde_json::from_value(json!({"sample_id":"new-cells","gate_id":"g"})).unwrap(),
    );
    c.control_materials.insert("new-cells".into(), Cells);
    assert!(!c.normalize_owner_defaults(Some(&old)).unwrap()[0].reset);
    assert_eq!(owner(&c), owner(&old));
    // Bead->cell owner material can be retained if it now matches the same cell control.
    c.control_materials.insert("real".into(), Cells);
    assert!(!c.normalize_owner_defaults(Some(&old)).unwrap()[0].reset);
}
#[test]
fn none_explicit_and_legacy_automatic_reads_never_reenable_and_paired_dye_is_one_identity() {
    use flow_core::spectral_choices::BackgroundPolicy::{Explicit, None as NoBackground};
    let old = persisted();
    for policy in [NoBackground, Explicit] {
        let mut c = old.clone();
        c.members[0].background_policy = Some(policy);
        c.members[0].own_sources = vec!["B".into()];
        c.control_materials
            .insert("donor".into(), flow_core::spectral_choices::Material::Beads);
        let r = c.normalize_owner_defaults(Some(&old)).unwrap();
        assert!(!r[0].reset);
        assert!(r[0].reenabled_sources.is_empty());
        assert_eq!(
            c.members[0].disabled_sources,
            old.members[0].disabled_sources
        );
    }
    let mut legacy = old.clone();
    legacy.members[0].active_unstained_owner = None;
    let mut draft = legacy.clone();
    assert!(!draft.normalize_owner_defaults(Some(&legacy)).unwrap()[0].reset);
    assert_eq!(
        draft.members[0].disabled_sources,
        legacy.members[0].disabled_sources
    );
    let mut v = config();
    v["paired"] = json!(true);
    v["sources"][0]["source_name"] = json!("A-H");
    v["sources"][1]["source_name"] = json!("A-A");
    v["sources"][2]["source_name"] = json!("AF-H");
    v["sources"][3]["source_name"] = json!("AF-A");
    v["sources"][3]["unstained_owner"] = v["sources"][2]["unstained_owner"].clone();
    v["members"][0]["own_sources"] = json!(["A-H", "A-A"]);
    v["members"][0]["disabled_sources"] = json!(["AF-H", "AF-A"]);
    let mut pair = typed(&v);
    pair.normalize_owner_defaults(None).unwrap();
    let prior = pair.clone();
    pair.members[0].own_sources.reverse();
    assert!(!pair.normalize_owner_defaults(Some(&prior)).unwrap()[0].reset);
    pair.sources[0].source_name = "B-H".into();
    pair.sources[1].source_name = "B-A".into();
    pair.members[0].own_sources = vec!["B-H".into(), "B-A".into()];
    let reset = pair.normalize_owner_defaults(Some(&prior)).unwrap();
    assert_eq!(reset[0].reenabled_sources, vec!["AF-H", "AF-A"]);
}
fn setup(manual: bool) -> (Session, Value) {
    let mut s = Session::default();
    s.add_dataset(Dataset {
        name: "Control".into(),
        channels: ["D0-A", "D1-A", "D2-A", "D3-A"]
            .iter()
            .map(|n| Channel {
                name: (*n).into(),
                label: (*n).into(),
                range: 1000.,
            })
            .collect(),
        columns: vec![
            vec![10., 20.],
            vec![20., 30.],
            vec![30., 40.],
            vec![40., 50.],
        ],
        unavailable_channels: Default::default(),
        metadata: Default::default(),
    })
    .unwrap();
    s.dispatch("compensate",json!({"channels":[0,1,2,3],"matrix":[[1.,0.],[0.2,0.],[0.,0.],[0.,1.]],"method":"ls","source_channels":[{"name":"A","label":"A","range":1000.},{"name":"B","label":"B","range":1000.}]})).unwrap();
    let id = s.active_id.clone().unwrap();
    let mut c = config();
    for source in c["sources"].as_array_mut().unwrap().iter_mut().take(2) {
        source["selection"]["sample_id"] = json!(id);
    }
    // B is a separate library reference; the control still owns exactly one dye.
    let mut b = library("b-dye", "cells", "B", vec![0., 0., 0., 1.], vec![0.; 4]);
    b["entry"]["role"] = json!("dye");
    b["entry"]["background"] = Value::Null;
    c["local_library"].as_array_mut().unwrap().push(b);
    c["sources"][1]["selection"] = json!({"kind":"library","setup_id":"b-dye"});
    c["members"][0]["sample_id"] = json!(id);
    c["members"][0]["auto_update"] = json!(!manual);
    c["control_materials"] = json!({id:"cells"});
    let v = s
        .dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    c["id"] = v["spectral_specimens"][0]["id"].clone();
    s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    (s, c)
}
#[test]
fn preview_apply_reset_manual_refresh_history_and_project_preserve_raw_and_numeric_contract() {
    for manual in [false, true] {
        let (mut s, mut c) = setup(manual);
        let id = s.samples[0].id.clone();
        let raw = serde_json::to_value(&s.samples[0].original).unwrap();
        let old = s.samples[0].compensation_state.clone();
        let before = s.export_project().unwrap();
        // Changing control material invalidates library retention and selects beads.
        c["control_materials"][&id] = json!("beads");
        let preview = s.dispatch("preview_specimen_choices", c.clone()).unwrap();
        assert_eq!(preview["members"][0]["reset"], true);
        assert_eq!(
            preview["members"][0]["reenabled_sources"],
            json!(["AF-beads"])
        );
        assert_eq!(
            preview["members"][0]["disabled_sources"],
            json!(["AF-cells", "B"])
        );
        assert_eq!(s.export_project().unwrap(), before);
        s.dispatch("configure_spectral_specimen", c.clone())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&s.spectral_specimens[0].config.members[0].disabled_sources)
                .unwrap(),
            preview["members"][0]["disabled_sources"]
        );
        assert_eq!(
            serde_json::to_value(&s.spectral_specimens[0].config.members[0].active_unstained_owner)
                .unwrap(),
            preview["members"][0]["owner"]
        );
        if manual {
            assert_eq!(s.samples[0].compensation_state, old);
            assert!(s.samples[0].spectral_control.as_ref().unwrap().needs_update);
            let mut loaded = Session::default();
            loaded.import_project(&s.export_project().unwrap()).unwrap();
            assert!(
                loaded.samples[0]
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .needs_update
            );
            s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
                .unwrap();
        }
        let model = s.samples[0].compensation_state.as_ref().unwrap();
        assert!(model.spectral_background.is_none());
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
        // A=[1,.2,0,0], AF-beads=[0,0,1,0]: independent scalar LS for A.
        assert!((s.samples[0].data().columns[4][0] as f64 - (10. + 0.2 * 20.) / 1.04).abs() < 1e-5);
        let after = s.samples[0].compensation_state.clone();
        let mut reopened = Session::default();
        reopened
            .import_project(&s.export_project().unwrap())
            .unwrap();
        assert_eq!(reopened.samples[0].compensation_state, after);
        assert_eq!(
            serde_json::to_value(&reopened.samples[0].original).unwrap(),
            raw
        );
        s.dispatch("undo_compensation", json!({})).unwrap();
        if manual {
            s.dispatch("undo_compensation", json!({})).unwrap();
        }
        assert_eq!(s.samples[0].compensation_state, old);
        assert_eq!(
            s.spectral_specimens[0].config.members[0].disabled_sources,
            vec!["AF-cells", "AF-beads", "B"]
        );
        s.dispatch("redo_compensation", json!({})).unwrap();
        if manual {
            s.dispatch("redo_compensation", json!({})).unwrap();
        }
        assert_eq!(s.samples[0].compensation_state, after);
        assert_eq!(serde_json::to_value(&s.samples[0].original).unwrap(), raw);
    }
}

#[test]
fn failed_rank_deficient_reset_rolls_back_owner_flags_models_history_and_raw() {
    let (mut s, mut c) = setup(false);
    let id = s.samples[0].id.clone();
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    let next = s.next_id;
    c["control_materials"][&id] = json!("beads");
    // Reenabled AF-beads becomes collinear with ordinary A.
    c["local_library"][1]["entry"]["spectra"][0]["values"] = json!([1., 0.2, 0., 0.]);
    let preview = s.dispatch("preview_specimen_choices", c.clone()).unwrap();
    assert_eq!(
        preview["members"][0]["reenabled_sources"],
        json!(["AF-beads"])
    );
    assert!(s.dispatch("configure_spectral_specimen", c).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
    assert_eq!(s.next_id, next);
}

#[test]
fn removing_library_owner_resets_automatic_but_preserves_explicit_none_policy() {
    use flow_core::spectral_choices::BackgroundPolicy;
    for automatic in [false, true] {
        let (mut s, c) = setup(false);
        let mut draft = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
        draft["id"] = c["id"].clone();
        // Remove the selected AF definition first, as required by library deletion.
        draft["sources"]
            .as_array_mut()
            .unwrap()
            .retain(|row| row["source_name"] != "AF-cells");
        draft["members"][0]["disabled_sources"] = json!(["AF-beads", "B"]);
        if !automatic {
            draft["members"][0]["background_policy"] = json!("explicit");
        }
        s.dispatch("configure_spectral_specimen", draft).unwrap();
        s.dispatch(
            "remove_specimen_library",
            json!({"id":c["id"],"setup_id":"cells"}),
        )
        .unwrap();
        let m = &s.spectral_specimens[0].config.members[0];
        if automatic {
            assert_eq!(m.background_policy(), BackgroundPolicy::Automatic);
            assert_eq!(
                serde_json::to_value(&m.active_unstained_owner).unwrap(),
                json!({"kind":"library","setup_id":"beads"})
            );
            assert_eq!(m.disabled_sources, vec!["B"]);
        } else {
            assert_eq!(m.background_policy(), BackgroundPolicy::None);
            assert!(m.active_unstained_owner.is_none());
            assert_eq!(m.disabled_sources, vec!["AF-beads", "B"]);
        }
    }
}

#[test]
fn declared_sources_can_exceed_detectors_but_too_many_active_sources_fail_atomically() {
    let (mut s, mut c) = setup(false);
    let id = s.samples[0].id.clone();
    c["detectors"] = json!(["D0-A", "D1-A"]);
    c["members"][0]["disabled_sources"] = json!(["B"]);
    c["local_library"][1]["entry"]["spectra"][0]["values"] = json!([0., 1., 0., 0.]);
    c["local_library"][2]["entry"]["spectra"][0]["values"] = json!([0.5, 1., 0., 0.]);
    s.dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    assert_eq!(s.spectral_specimens[0].config.sources.len(), 4);
    assert_eq!(s.spectral_specimens[0].config.detectors.len(), 2);
    assert_eq!(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["A", "AF-cells"]
    );
    c["control_materials"][&id] = json!("beads");
    s.dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    assert_eq!(
        s.samples[0]
            .compensation_state
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        vec!["A", "AF-beads"]
    );
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    c["members"][0]["disabled_sources"] = json!([]);
    assert!(s.dispatch("configure_spectral_specimen", c).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    assert_eq!(s.compensation_history.len(), history);
}

#[test]
fn resetting_one_control_preserves_another_members_owner_flags_model_and_events() {
    let (mut s, _) = setup(false);
    let first_id = s.samples[0].id.clone();
    let mut second = s.samples[0].original.clone();
    second.name = "Independent second control".into();
    second.columns = vec![vec![15., 25.], vec![7., 11.], vec![3., 9.], vec![60., 80.]];
    s.add_dataset(second).unwrap();
    let second_id = s.active_id.clone().unwrap();
    s.dispatch(
        "compensate",
        json!({
            "channels":[0,1,2,3],"matrix":[[1.],[0.4],[0.1],[0.]],"method":"ls",
            "source_channels":[{"name":"A","label":"Second control A","range":1000.}]
        }),
    )
    .unwrap();
    let mut draft = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    draft["id"] = json!(s.spectral_specimens[0].id);
    draft["members"].as_array_mut().unwrap().push(json!({
        "sample_id":second_id,"own_sources":["A"],"background_policy":"automatic",
        "disabled_sources":["AF-cells","AF-beads","B"],"auto_update":true
    }));
    draft["control_materials"][&second_id] = json!("cells");
    s.dispatch("configure_spectral_specimen", draft).unwrap();
    let second_snapshot = |session: &Session| {
        let sample = session
            .samples
            .iter()
            .find(|sample| sample.id == second_id)
            .unwrap();
        let member = session.spectral_specimens[0]
            .config
            .members
            .iter()
            .find(|member| member.sample_id == second_id)
            .unwrap();
        json!({"member":member,"model":sample.compensation_state,"working":sample.working,
            "source_model":sample.spectral_control.as_ref().unwrap().source_model,
            "raw":sample.original})
    };
    let untouched = second_snapshot(&s);
    assert_eq!(
        untouched["source_model"]["matrix"],
        json!([[1.], [0.4], [0.1], [0.]])
    );
    assert_eq!(
        untouched["member"]["active_unstained_owner"],
        json!({"kind":"library","setup_id":"cells"})
    );
    let before_first = s
        .samples
        .iter()
        .find(|sample| sample.id == first_id)
        .unwrap()
        .compensation_state
        .clone();
    let raw: Vec<_> = s
        .samples
        .iter()
        .map(|sample| serde_json::to_value(&sample.original).unwrap())
        .collect();
    let mut reset = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    reset["id"] = json!(s.spectral_specimens[0].id);
    reset["control_materials"][&first_id] = json!("beads");
    let preview = s
        .dispatch("preview_specimen_choices", reset.clone())
        .unwrap();
    let member_review = |id: &str| {
        preview["members"]
            .as_array()
            .unwrap()
            .iter()
            .find(|member| member["sample_id"] == id)
            .unwrap()
    };
    assert_eq!(member_review(&first_id)["reset"], true);
    assert_eq!(
        member_review(&first_id)["reenabled_sources"],
        json!(["AF-beads"])
    );
    assert_eq!(member_review(&second_id)["reset"], false);
    assert_eq!(member_review(&second_id)["reenabled_sources"], json!([]));
    assert_eq!(
        member_review(&second_id)["owner"],
        untouched["member"]["active_unstained_owner"]
    );
    assert_eq!(
        member_review(&second_id)["disabled_sources"],
        untouched["member"]["disabled_sources"]
    );
    assert_eq!(
        second_snapshot(&s),
        untouched,
        "preview cannot mutate another member"
    );
    s.dispatch("configure_spectral_specimen", reset).unwrap();
    let first_member = s.spectral_specimens[0]
        .config
        .members
        .iter()
        .find(|member| member.sample_id == first_id)
        .unwrap();
    assert_eq!(first_member.disabled_sources, vec!["AF-cells", "B"]);
    assert_eq!(
        serde_json::to_value(&first_member.active_unstained_owner).unwrap(),
        member_review(&first_id)["owner"]
    );
    assert_ne!(
        s.samples
            .iter()
            .find(|sample| sample.id == first_id)
            .unwrap()
            .compensation_state,
        before_first
    );
    assert_eq!(
        second_snapshot(&s),
        untouched,
        "reset must be isolated to the first member"
    );
    assert_eq!(
        s.samples
            .iter()
            .map(|sample| serde_json::to_value(&sample.original).unwrap())
            .collect::<Vec<_>>(),
        raw
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        s.samples
            .iter()
            .find(|sample| sample.id == first_id)
            .unwrap()
            .compensation_state,
        before_first
    );
    assert_eq!(
        s.spectral_specimens[0]
            .config
            .members
            .iter()
            .find(|member| member.sample_id == first_id)
            .unwrap()
            .disabled_sources,
        vec!["AF-cells", "AF-beads", "B"]
    );
    assert_eq!(
        second_snapshot(&s),
        untouched,
        "undo must also preserve the other member"
    );
    assert_eq!(
        s.samples
            .iter()
            .map(|sample| serde_json::to_value(&sample.original).unwrap())
            .collect::<Vec<_>>(),
        raw
    );
}
