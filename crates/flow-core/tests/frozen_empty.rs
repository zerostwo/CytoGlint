//! Empty active spectral selections keep executable setup and unavailable axes.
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
    assert!(["wls", "wls_event"].contains(&m.method.as_str()));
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

const ALL: &[&str] = &["A", "B", "AF-cells", "AF-beads"];
fn empty(s: &mut Session, id: &str) {
    apply(s, id, Some("Cells"), ALL, json!([]));
}
fn is_empty(s: &Session, id: &str) {
    let t = sample(s, id);
    let m = t
        .compensation_state
        .as_ref()
        .expect("Empty selection retains a model");
    assert_eq!(m.source_channels.as_ref().unwrap().len(), 0);
    assert_eq!(m.channels, vec![0, 1, 2, 3]);
    assert_eq!(m.matrix, vec![Vec::<f64>::new(); 4]);
    assert!(m.spectral_background.is_none());
    // Reset may use the equivalent implicit identity representation.
    assert!(m.residual_matrix.as_ref().is_none_or(Vec::is_empty));
    assert_eq!(context(s, id)["available_sources"], json!([]));
    assert!(!context(s, id)["frozen"].is_null());
}
fn version(s: &Session) -> u64 {
    let p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    p["version"].as_u64().unwrap()
}

#[test]
fn all_disabled_has_unavailable_axes_and_can_change_sources_owners_offline_then_reenable() {
    let mut f = setup("all", "specimen");
    let raw = bits(&f.s, &f.target);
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
        json!({"plot_id":plot,"name":"Unavailable B","shape":{"type":"range","min":-1000,"max":1000}}),
    );
    let gate = sample(&f.s, &f.target).gates.last().unwrap().id.clone();
    let before = sample(&f.s, &f.target).compensation_state.clone();
    empty(&mut f.s, &f.target);
    is_empty(&f.s, &f.target);
    assert_eq!(version(&f.s), 34);
    let t = sample(&f.s, &f.target);
    assert_eq!(
        t.data().columns[..4]
            .iter()
            .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
            .collect::<Vec<_>>(),
        raw
    );
    for (i, c) in t.data().channels.iter().enumerate().skip(4) {
        assert!(t.data().unavailable_channels.contains_key(&i), "{}", c.name);
        assert!(t.data().columns[i].is_empty());
    }
    let view = f.s.view().unwrap();
    let g = view["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == gate)
        .unwrap();
    assert_eq!(g["available"], false);
    assert!(g["count"].is_null());
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(sample(&f.s, &f.target).compensation_state, before);
    call(&mut f.s, "redo_compensation", json!({}));
    is_empty(&f.s, &f.target);
    let lib = option(&f.s, &f.target, "A", "library", "alternate-a");
    call(&mut f.s, "remove_spectral_specimen", json!({"id":f.group}));
    for id in &f.donors {
        call(&mut f.s, "select_sample", json!({"id":id}));
        call(&mut f.s, "reset_compensation", json!({}));
    }
    apply(
        &mut f.s,
        &f.target,
        Some("Beads"),
        ALL,
        json!([{"source_name":"A","option_id":lib}]),
    );
    f.s = reopen(&f.s);
    is_empty(&f.s, &f.target);
    assert_eq!(
        sample(&f.s, &f.target)
            .compensation_state
            .as_ref()
            .unwrap()
            .weights,
        Some(vec![1., 2., 3., 4.])
    );
    apply(&mut f.s, &f.target, Some("Beads"), &[], json!([]));
    check(&f.s, &f.target, 0.5, 0.07, 0.15, Some(("AF-beads", 40.)));
    assert_eq!(version(&f.s), 33);
    assert_eq!(bits(&f.s, &f.target), raw);
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    let view = f.s.view().unwrap();
    assert_eq!(
        view["gates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["id"] == gate)
            .unwrap()["count"],
        3
    );
}

#[test]
fn all_copy_scopes_support_empty_source_or_target_without_losing_latent_residuals() {
    for scope in ["all", "reference", "residual"] {
        for (empty_source, empty_target) in [(true, false), (false, true), (true, true)] {
            let mut f = setup("all", "specimen");
            let source = f.target.clone();
            f.s.add_dataset(data("Empty copy target")).unwrap();
            let target = f.s.active_id.clone().unwrap();
            call(
                &mut f.s,
                "share_compensation",
                json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":"all"}),
            );
            let mut m =
                serde_json::to_value(sample(&f.s, &target).compensation_state.as_ref().unwrap())
                    .unwrap();
            m["residual_matrix"] = json!([[1., 0.21, 0.], [0.31, 1., 0.], [0., 0., 1.]]);
            call(&mut f.s, "compensate", m);
            if empty_source {
                empty(&mut f.s, &source);
            }
            if empty_target {
                empty(&mut f.s, &target);
            }
            let source_model = sample(&f.s, &source).compensation_state.clone();
            let source_context = context(&f.s, &source);
            call(
                &mut f.s,
                "share_compensation",
                json!({"source_id":source,"target_ids":[target],"mode":"copy","scope":scope}),
            );
            if if scope == "residual" {
                empty_target
            } else {
                empty_source
            } {
                is_empty(&f.s, &target);
            }
            f.s = reopen(&f.s);
            apply(&mut f.s, &target, Some("Cells"), &[], json!([]));
            let (rab, rba) = if scope == "reference" {
                (0.21, 0.31)
            } else {
                (0.07, 0.15)
            };
            assert_eq!(
                sample(&f.s, &target)
                    .compensation_state
                    .as_ref()
                    .unwrap()
                    .residual_matrix,
                Some(vec![vec![1., rab, 0.], vec![rba, 1., 0.], vec![0., 0., 1.]]),
                "scope={scope}, empty_source={empty_source}, empty_target={empty_target}"
            );
            check(&f.s, &target, 0.2, rab, rba, Some(("AF-cells", 20.)));
            assert_eq!(sample(&f.s, &source).compensation_state, source_model);
            assert_eq!(context(&f.s, &source), source_context);
        }
    }
}

#[test]
fn empty_residual_reset_and_undo_operate_on_full_latent_matrix() {
    let mut f = setup("all", "specimen");
    empty(&mut f.s, &f.target);
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    let before = context(&f.s, &f.target);
    call(&mut f.s, "reset_residual", json!({}));
    is_empty(&f.s, &f.target);
    let after = context(&f.s, &f.target);
    for (i, row) in after["frozen"]["residual_matrix"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        for (j, v) in row.as_array().unwrap().iter().enumerate() {
            assert_eq!(*v, json!(if i == j { 1. } else { 0. }));
        }
    }
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(context(&f.s, &f.target), before);
    call(&mut f.s, "redo_compensation", json!({}));
    f.s = reopen(&f.s);
    apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
    check(&f.s, &f.target, 0.2, 0., 0., Some(("AF-cells", 20.)));
}

#[test]
fn empty_event_weighted_model_keeps_detector_noise_models_and_resumes_numerically() {
    let mut f = setup("all", "specimen");
    let mut m =
        serde_json::to_value(sample(&f.s, &f.target).compensation_state.as_ref().unwrap()).unwrap();
    m["method"] = json!("wls_event");
    m["weights"] = Value::Null;
    let events = json!([{"mfi0":0.,"sd0":2.,"cv_limit":0.,"alpha":1.,"beta":0.5},null,{"mfi0":0.,"sd0":3.,"cv_limit":0.,"alpha":1.,"beta":0.5},null]);
    m["event_weight_models"] = events.clone();
    call(&mut f.s, "select_sample", json!({"id":f.target}));
    call(&mut f.s, "compensate", m);
    empty(&mut f.s, &f.target);
    f.s = reopen(&f.s);
    is_empty(&f.s, &f.target);
    let state =
        serde_json::to_value(sample(&f.s, &f.target).compensation_state.as_ref().unwrap()).unwrap();
    assert_eq!(state["method"], "wls_event");
    assert_eq!(state["event_weight_models"], events);
    assert!(state["weights"].is_null());
    apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
    check(&f.s, &f.target, 0.2, 0.07, 0.15, Some(("AF-cells", 20.)));
}

#[test]
fn malformed_empty_models_and_downgraded_schema_reject_atomically() {
    let mut f = setup("all", "specimen");
    empty(&mut f.s, &f.target);
    let baseline: Value = serde_json::from_str(&f.s.export_project().unwrap()).unwrap();
    assert_eq!(baseline["version"], 34);
    for defect in [
        "old_schema",
        "missing_outputs",
        "wrong_rows",
        "nonempty_row",
        "residual",
        "weights",
        "background",
        "ordinary",
        "event_noise",
    ] {
        let mut wire = baseline.clone();
        if defect == "old_schema" {
            wire["version"] = json!(33);
        }
        let row = wire["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|r| r["id"] == f.target)
            .unwrap();
        let m = &mut row["compensation_state"];
        match defect {
            "missing_outputs" => m["source_channels"] = Value::Null,
            "wrong_rows" => m["matrix"] = json!([[], [], []]),
            "nonempty_row" => m["matrix"][0] = json!([1.]),
            "residual" => m["residual_matrix"] = json!([[1.]]),
            "weights" => m["weights"] = json!([1.]),
            "background" => {
                m["spectral_background"] = json!({"detector_values":[1.,2.,3.,4.],"addback":{"mode":"explicit","values":[]}})
            }
            "ordinary" => m["method"] = json!("compensation"),
            "event_noise" => {
                m["method"] = json!("wls_event");
                m["weights"] = Value::Null;
                m["event_weight_models"] = json!([null]);
            }
            "old_schema" => {}
            _ => unreachable!(),
        }
        let mut target = Session::default();
        target.add_dataset(data("Prior project")).unwrap();
        let before = target.export_project().unwrap();
        assert!(
            target.import_project(&wire.to_string()).is_err(),
            "accepted {defect}"
        );
        assert_eq!(target.export_project().unwrap(), before);
    }
}

#[test]
fn paired_empty_model_keeps_both_detector_bases_and_reenables_same_dye_together() {
    let mut s = Session::default();
    let mut raw = data("Paired donor");
    raw.channels = ["D-H", "D-A"].map(channel).to_vec();
    raw.columns.truncate(2);
    s.add_dataset(raw.clone()).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"ls","source_channels":[channel("A-H"),channel("A-A")],"spectral_bases":[{"basis":"height","detector_indices":[0],"source_indices":[0]},{"basis":"area","detector_indices":[1],"source_indices":[1]}]}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Paired empty","paired":true,"detectors":["D-H","D-A"],"sources":[{"source_name":"A-H","donor_id":donor,"role":"dye"},{"source_name":"A-A","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["A-H","A-A"]}],"solver":{"method":"ls"}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    raw.name = "Paired empty recipient".into();
    s.add_dataset(raw).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":"all"}),
    );
    apply(&mut s, &target, None, &["A-H"], json!([]));
    s = reopen(&s);
    let m = serde_json::to_value(sample(&s, &target).compensation_state.as_ref().unwrap()).unwrap();
    assert_eq!(m["source_channels"], json!([]));
    assert_eq!(
        m["spectral_bases"],
        json!([{"basis":"height","detector_indices":[0],"source_indices":[]},{"basis":"area","detector_indices":[1],"source_indices":[]} ])
    );
    apply(&mut s, &target, None, &[], json!([]));
    assert_eq!(sample(&s, &target).data().columns[2], vec![100., 200., 0.]);
    assert_eq!(sample(&s, &target).data().columns[3], vec![50., 100., 0.]);
}

#[test]
fn specimen_copy_into_matching_empty_palette_preserves_empty_selection_and_scope_residual() {
    for scope in ["all", "reference", "residual"] {
        let mut f = setup("all", "specimen");
        let mut m =
            serde_json::to_value(sample(&f.s, &f.target).compensation_state.as_ref().unwrap())
                .unwrap();
        m["residual_matrix"] = json!([[1., 0.21, 0.], [0.31, 1., 0.], [0., 0., 1.]]);
        call(&mut f.s, "select_sample", json!({"id":f.target}));
        call(&mut f.s, "compensate", m);
        empty(&mut f.s, &f.target);
        call(
            &mut f.s,
            "copy_specimen_compensation",
            json!({"source_kind":"spectral_specimen","specimen_id":f.group,"target_ids":[f.target],"scope":scope}),
        );
        is_empty(&f.s, &f.target);
        f.s = reopen(&f.s);
        apply(&mut f.s, &f.target, Some("Cells"), &[], json!([]));
        let (rab, rba) = if scope == "reference" {
            (0.21, 0.31)
        } else {
            (0.07, 0.15)
        };
        check(&f.s, &f.target, 0.2, rab, rba, Some(("AF-cells", 20.)));
    }
}

#[test]
fn primitive_empty_models_validate_detectors_solver_parameters_and_partitions_before_raw_passthrough(
) {
    use flow_core::compensation::CompensationState;
    let raw = data("Primitive empty model");
    let base = json!({"channels":[0,1,2,3],"matrix":[[],[],[],[]],"source_channels":[],"method":"ls","residual_matrix":[]});
    for method in ["ls", "wls", "wls_event"] {
        let mut wire = base.clone();
        wire["method"] = json!(method);
        if method == "wls" {
            wire["weights"] = json!([1., 2., 3., 4.]);
        }
        if method == "wls_event" {
            wire["event_weight_models"] =
                json!([{"mfi0":0.,"sd0":2.,"cv_limit":0.,"alpha":1.,"beta":0.5},null,null,null]);
        }
        let valid: CompensationState = serde_json::from_value(wire.clone()).unwrap();
        valid.validate(4).unwrap();
        let (applied, _) = valid.apply(&raw).unwrap();
        assert_eq!(applied.channels, raw.channels);
        assert_eq!(
            applied
                .columns
                .iter()
                .map(|c| c.iter().map(|x| x.to_bits()).collect::<Vec<_>>())
                .collect::<Vec<_>>(),
            raw.columns
                .iter()
                .map(|c| c.iter().map(|x| x.to_bits()).collect::<Vec<_>>())
                .collect::<Vec<_>>()
        );
        for defect in [
            "no_detectors",
            "duplicate_detector",
            "out_of_range_detector",
            "weight_nan",
            "weight_zero",
            "weight_negative",
            "weight_missing",
            "noise_invalid",
            "noise_wrong_method",
            "paired_overlap",
            "paired_uncovered",
            "paired_source_index",
        ] {
            if defect == "weight_missing" && method != "wls" {
                continue;
            }
            let mut broken = wire.clone();
            match defect {
                "no_detectors" => {
                    broken["channels"] = json!([]);
                    broken["matrix"] = json!([]);
                }
                "duplicate_detector" => broken["channels"] = json!([0, 0, 2, 3]),
                "out_of_range_detector" => broken["channels"] = json!([0, 1, 2, 4]),
                "weight_nan" | "weight_zero" | "weight_negative" => {
                    broken["weights"] = json!([1., 2., 3., 4.]);
                    broken["weights"][0] =
                        json!(if defect == "weight_negative" { -1. } else { 0. });
                }
                "weight_missing" => broken["weights"] = Value::Null,
                "noise_invalid" => {
                    broken["method"] = json!("wls_event");
                    broken["weights"] = Value::Null;
                    broken["event_weight_models"] = json!([{"mfi0":0.,"sd0":-1.,"cv_limit":0.,"alpha":1.,"beta":0.5},null,null,null]);
                }
                "noise_wrong_method" => {
                    broken["method"] = json!("ls");
                    broken["event_weight_models"] = json!([null, null, null, null]);
                }
                "paired_overlap" => {
                    broken["spectral_bases"] = json!([{"basis":"height","detector_indices":[0,1],"source_indices":[]},{"basis":"area","detector_indices":[1,2,3],"source_indices":[]}])
                }
                "paired_uncovered" => {
                    broken["spectral_bases"] =
                        json!([{"basis":"height","detector_indices":[0,1],"source_indices":[]}])
                }
                "paired_source_index" => {
                    broken["spectral_bases"] = json!([{"basis":"height","detector_indices":[0,1,2,3],"source_indices":[0]}])
                }
                _ => unreachable!(),
            }
            let mut invalid: CompensationState = serde_json::from_value(broken).unwrap();
            if defect == "weight_nan" {
                invalid.weights.as_mut().unwrap()[0] = f64::NAN;
            }
            assert!(invalid.validate(4).is_err(), "accepted {method}/{defect}");
            assert!(
                invalid.apply(&raw).is_err(),
                "apply bypassed {method}/{defect}"
            );
        }
    }
}
