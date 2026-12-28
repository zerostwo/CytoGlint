use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::{json, Value};
fn data(reorder: bool) -> Dataset {
    let names = if reorder {
        ["D2", "D0", "D1"]
    } else {
        ["D0", "D1", "D2"]
    };
    let values = if reorder {
        [20., 104., 40.]
    } else {
        [104., 40., 20.]
    };
    Dataset {
        unavailable_channels: Default::default(),
        name: "Specimen sample".into(),
        channels: names
            .iter()
            .map(|n| Channel {
                name: n.to_string(),
                label: n.to_string(),
                range: 1000.,
            })
            .collect(),
        columns: values.iter().map(|v| vec![*v]).collect(),
        metadata: Default::default(),
    }
}
fn local(name: &str, vector: [f64; 3]) -> Value {
    json!({"channels":[0,1,2],"matrix":vector.iter().map(|v|vec![*v]).collect::<Vec<_>>(),"method":"ls","weights":null,"source_channels":[{"name":name,"label":name,"range":1000}]})
}
fn setup() -> (Session, Value, Vec<String>) {
    let mut s = Session::default();
    let mut ids = vec![];
    for (name, v) in [
        ("A", [1., 0.2, 0.1]),
        ("A", [1., 0.4, 0.2]),
        ("B", [0.2, 1., 0.5]),
    ] {
        s.add_dataset(data(false)).unwrap();
        s.dispatch("compensate", local(name, v)).unwrap();
        ids.push(s.active_id.clone().unwrap());
    }
    s.add_dataset(data(true)).unwrap();
    ids.push(s.active_id.clone().unwrap());
    let config = json!({"name":"Panel","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[2],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["A"],"auto_update":true,"disabled_sources":[]},{"sample_id":ids[1],"own_sources":["A"],"auto_update":true,"disabled_sources":[]},{"sample_id":ids[2],"own_sources":["B"],"auto_update":true,"disabled_sources":[]},{"sample_id":ids[3],"own_sources":[],"auto_update":true,"disabled_sources":[]}],"solver":{"method":"ls"}});
    (s, config, ids)
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a flow_core::session::Sample {
    s.samples.iter().find(|s| s.id == id).unwrap()
}
fn configure(s: &mut Session, c: &mut Value) -> Value {
    let view = s
        .dispatch("configure_spectral_specimen", c.clone())
        .unwrap();
    c["id"] = view["spectral_specimens"][0]["id"].clone();
    view
}
fn select(s: &mut Session, id: &str) {
    s.dispatch("select_sample", json!({"id":id})).unwrap();
}
#[test]
fn selected_donors_own_overrides_and_local_models_never_feedback() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![1, 2, 0]
    );
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        vec![vec![1., 0.2], vec![0.2, 1.], vec![0.1, 0.5]]
    );
    assert_eq!(
        sample(&s, &ids[1])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    for id in ids.iter().take(3) {
        assert_eq!(
            sample(&s, id)
                .spectral_control
                .as_ref()
                .unwrap()
                .source_model
                .as_ref()
                .unwrap()
                .matrix[0]
                .len(),
            1
        );
    }
    assert!(sample(&s, &ids[3])
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .is_none());
    c["members"][0]["overrides"] = json!([{"source_name":"A","donor_id":ids[1]}]);
    c["members"][1]["overrides"] = json!([{"source_name":"A","donor_id":ids[0]}]);
    configure(&mut s, &mut c);
    assert_eq!(
        sample(&s, &ids[0])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    assert_eq!(
        sample(&s, &ids[1])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.2
    );
    assert_eq!(
        sample(&s, &ids[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.2
    );
    let before = s.export_project().unwrap();
    c["members"][0]["overrides"] = json!([{"source_name":"B","donor_id":ids[2]}]);
    assert_eq!(
        s.dispatch("configure_spectral_specimen", c).unwrap_err(),
        "Spectral overrides are restricted to the member's owned sources"
    );
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn source_changes_fan_out_manual_recipient_pending_and_refresh() {
    let (mut s, mut c, ids) = setup();
    c["members"][3]["auto_update"] = json!(false);
    configure(&mut s, &mut c);
    assert!(sample(&s, &ids[3]).compensation_state.is_none());
    assert!(sample(&s, &ids[3])
        .spectral_control
        .as_ref()
        .unwrap()
        .pending_model
        .is_some());
    s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    select(&mut s, &ids[0]);
    s.dispatch("compensate", local("A", [1., 0.3, 0.15]))
        .unwrap();
    assert_eq!(
        sample(&s, &ids[2])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.3
    );
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.2
    );
    assert_eq!(
        sample(&s, &ids[3])
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.3
    );
    assert_eq!(
        sample(&s, &ids[1])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    s.dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.3
    );
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.2
    );
}
#[test]
fn owned_residual_column_orientation_and_nonowned_rejection() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    select(&mut s, &ids[0]);
    s.dispatch(
        "quick_compensate",
        json!({"source":3,"target":4,"percent":20}),
    )
    .unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.], vec![0.2, 1.]])
    );
    assert_eq!(
        sample(&s, &ids[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["A"]["B"],
        0.2
    );
    let outputs = &sample(&s, &ids[3]).data().columns;
    assert!((outputs[3][0] - 100.).abs() < 1e-4);
    assert!(outputs[4][0].abs() < 1e-4);
    let before = s.export_project().unwrap();
    assert!(s
        .dispatch(
            "quick_compensate",
            json!({"source":4,"target":3,"percent":10})
        )
        .is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn project_rebuilds_aggregate_and_pending_and_removal_retains_applied() {
    let (mut s, mut c, ids) = setup();
    c["residual_sparse_publication"] = json!(false);
    configure(&mut s, &mut c);
    let mut p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(p["version"], 14);
    p["session"]["samples"][3]["compensation_state"]["matrix"] =
        json!([[2, 0.2], [0.2, 2], [0.1, 0.5]]);
    let mut read = Session::default();
    read.import_project(&p.to_string()).unwrap();
    assert_eq!(
        sample(&read, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix,
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix
    );
    let before = read.export_project().unwrap();
    p["session"]["spectral_specimens"][0]["config"]["sources"][0]["donor_id"] = json!(ids[3]);
    assert!(read.import_project(&p.to_string()).is_err());
    assert_eq!(read.export_project().unwrap(), before);
    let applied = sample(&s, &ids[3]).compensation_state.clone();
    s.dispatch("remove_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    assert_eq!(sample(&s, &ids[3]).compensation_state, applied);
    assert!(s.spectral_specimens.is_empty());
    assert!(s.samples.iter().all(|s| s.spectral_control.is_none()));
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.spectral_specimens.len(), 1);
    assert_eq!(
        sample(&s, &ids[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix[0]
            .len(),
        1
    );
}
#[test]
fn reference_gate_fit_updates_local_source_not_aggregate_and_metadata_undo_replays() {
    let (mut s, mut c, ids) = setup();
    let mut d = data(false);
    d.columns = vec![
        vec![
            9., 10., 11., 12., 109., 110., 111., 112., 209., 210., 211., 212.,
        ],
        vec![9., 10., 11., 12., 29., 30., 31., 32., 89., 90., 91., 92.],
        vec![9., 10., 11., 12., 19., 20., 21., 22., 69., 70., 71., 72.],
    ];
    s.add_dataset(d).unwrap();
    let raw = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    let mut gates = vec![];
    for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
        s.dispatch(
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        )
        .unwrap();
        gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    s.dispatch("apply_reference_spectra",json!({"input":{"target_sample_id":ids[0],"detectors":["D0","D1","D2"],"controls":[{"source":{"name":"A","label":"A","range":1000},"sample_id":raw,"positive_gate_id":gates[1],"negative":{"sample_id":raw,"gate_id":gates[0]}}]}})).unwrap();
    configure(&mut s, &mut c);
    select(&mut s, &raw);
    s.dispatch(
        "set_gate",
        json!({"id":gates[1],"shape":{"type":"range","min":200,"max":220}}),
    )
    .unwrap();
    let local = sample(&s, &ids[0])
        .spectral_control
        .as_ref()
        .unwrap()
        .source_model
        .as_ref()
        .unwrap();
    assert_eq!(local.matrix[0].len(), 1);
    assert_eq!(local.matrix[1][0], 0.4);
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    assert_eq!(
        sample(&s, &ids[0])
            .reference_spectra
            .as_ref()
            .unwrap()
            .status,
        flow_core::auto_compensation_live::FitStatus::Valid
    );
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.2
    );
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["samples"][0]["spectral_control"]["source_model"]["matrix"] =
        json!([[1], [0.7], [0.8]]);
    let mut read = Session::default();
    read.import_project(&project.to_string()).unwrap();
    assert_eq!(
        sample(&read, &ids[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    assert_eq!(
        sample(&read, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[1][0],
        0.4
    );
    // Detachment retains the applied panel while pausing the narrower local recipe.
    let applied = sample(&read, &ids[0]).compensation_state.clone();
    read.dispatch("remove_spectral_specimen", json!({"id":c["id"]}))
        .unwrap();
    let plan = sample(&read, &ids[0]).reference_spectra.as_ref().unwrap();
    assert!(plan.detached_from_specimen && plan.needs_update && !plan.input.auto_update);
    assert!(plan.error.as_ref().unwrap().contains("standalone Apply"));
    let recipe = serde_json::to_value(&plan.input).unwrap();
    assert_eq!(sample(&read, &ids[0]).compensation_state, applied);
    let detached = read.export_project().unwrap();
    let mut reopened = Session::default();
    reopened.import_project(&detached).unwrap();
    assert_eq!(sample(&reopened, &ids[0]).compensation_state, applied);
    assert!(
        sample(&reopened, &ids[0])
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    select(&mut reopened, &ids[0]);
    reopened.dispatch("reset_residual", json!({})).unwrap();
    reopened
        .dispatch("apply_reference_spectra", json!({"input":recipe}))
        .unwrap();
    assert!(
        !sample(&reopened, &ids[0])
            .reference_spectra
            .as_ref()
            .unwrap()
            .detached_from_specimen
    );
    assert_eq!(
        sample(&reopened, &ids[0])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[0]
            .len(),
        1
    );
}
#[test]
fn disabled_output_keeps_named_gate_unavailable_after_specimen_configuration() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    select(&mut s, &ids[3]);
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":4,"y":4,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"B population","shape":{"type":"range","min":0,"max":1000}}),
    )
    .unwrap();
    let before: Vec<_> = s
        .samples
        .iter()
        .map(|s| serde_json::to_value(&s.original).unwrap())
        .collect();
    let gate_id = s.active().unwrap().gates.last().unwrap().id.clone();
    c["sources"][0]["donor_id"] = json!(ids[1]);
    c["members"][3]["disabled_sources"] = json!(["B"]);
    s.dispatch("configure_spectral_specimen", c).unwrap();
    let member = sample(&s, &ids[3]);
    let g = member.gates.iter().find(|g| g.id == gate_id).unwrap();
    let axis = g.geometry().unwrap().x;
    assert_eq!(member.data().channels[axis].name, "B");
    assert!(member.data().unavailable_channels.contains_key(&axis));
    assert!(member.data().columns[axis].is_empty());
    select(&mut s, &ids[3]);
    let view = s.view().unwrap();
    let gate = view["gates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["id"] == gate_id)
        .unwrap();
    assert_eq!(gate["available"], false);
    assert!(gate["count"].is_null());
    assert_eq!(
        s.samples
            .iter()
            .map(|s| serde_json::to_value(&s.original).unwrap())
            .collect::<Vec<_>>(),
        before
    );
}
#[test]
fn active_af_suppresses_only_matching_background_and_disabled_source_restores_it() {
    let (mut s, mut c, mut ids) = setup();
    let mut bg = data(false);
    bg.columns = vec![vec![2., 4.], vec![3., 5.], vec![6., 8.]];
    s.add_dataset(bg).unwrap();
    let owner = s.active_id.clone().unwrap();
    s.dispatch("compensate", local("AF", [0.1, 0.2, 1.]))
        .unwrap();
    ids.push(owner.clone());
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    s.dispatch("set_plot",json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
    s.dispatch(
        "add_gate",
        json!({"plot_id":plot,"name":"Background","shape":{"type":"range","min":0,"max":10}}),
    )
    .unwrap();
    let gate = s.active().unwrap().gates.last().unwrap().id.clone();
    c["sources"]
        .as_array_mut()
        .unwrap()
        .push(json!({"source_name":"AF","donor_id":owner,"role":"af","unstained_sample_id":owner}));
    c["members"].as_array_mut().unwrap().push(json!({"sample_id":owner,"own_sources":["AF"],"auto_update":true,"active_unstained_sample_id":owner,"disabled_sources":[]}));
    c["members"][3]["active_unstained_sample_id"] = json!(owner);
    c["backgrounds"] = json!([{"sample_id":owner,"gate_id":gate}]);
    configure(&mut s, &mut c);
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[0]
            .len(),
        3
    );
    assert!(sample(&s, &ids[3])
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .is_none());
    assert_eq!(
        sample(&s, &ids[0])
            .compensation_state
            .as_ref()
            .unwrap()
            .matrix[0]
            .len(),
        2
    );
    c["members"][3]["disabled_sources"] = json!(["AF"]);
    configure(&mut s, &mut c);
    let background = sample(&s, &ids[3])
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .as_ref()
        .unwrap();
    assert_eq!(background.detector_values, vec![3., 4., 7.]);
    select(&mut s, &owner);
    s.dispatch(
        "set_gate",
        json!({"id":gate,"shape":{"type":"range","min":3,"max":5}}),
    )
    .unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![4., 5., 8.]
    );
    assert!(sample(&s, &owner)
        .compensation_state
        .as_ref()
        .unwrap()
        .spectral_background
        .is_none());
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(
        sample(&s, &ids[3])
            .compensation_state
            .as_ref()
            .unwrap()
            .spectral_background
            .as_ref()
            .unwrap()
            .detector_values,
        vec![3., 4., 7.]
    );
}
#[test]
fn corrupt_local_authority_is_rejected_before_fitting_and_v5_cannot_smuggle_membership() {
    let (mut s, mut c, _) = setup();
    configure(&mut s, &mut c);
    let before = s.export_project().unwrap();
    let mut p: Value = serde_json::from_str(&before).unwrap();
    p["session"]["samples"][0]["spectral_control"]["source_model"]["residual_matrix"] = json!([]);
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    p = serde_json::from_str(&before).unwrap();
    p["version"] = json!(5);
    assert!(s.import_project(&p.to_string()).is_err());
    assert_eq!(s.export_project().unwrap(), before);
}
#[test]
fn editing_visible_owned_residual_preserves_disabled_owned_source_column() {
    let (mut s, mut c, ids) = setup();
    select(&mut s, &ids[0]);
    s.dispatch("compensate",json!({"channels":[0,1,2],"matrix":[[1,0.2],[0.2,1],[0.1,0.5]],"method":"ls","weights":null,"source_channels":[{"name":"A","label":"A","range":1000},{"name":"B","label":"B","range":1000}],"residual_matrix":[[1,0.15],[0.25,1]]})).unwrap();
    s.add_dataset(data(false)).unwrap();
    let third = s.active_id.clone().unwrap();
    s.dispatch("compensate", local("C", [0., 0., 1.])).unwrap();
    c["members"][0]["own_sources"] = json!(["A", "B"]);
    c["members"][0]["disabled_sources"] = json!(["B"]);
    c["sources"][1]["donor_id"] = json!(ids[0]);
    c["sources"]
        .as_array_mut()
        .unwrap()
        .push(json!({"source_name":"C","donor_id":third,"role":"dye"}));
    c["members"].as_array_mut().unwrap().push(
        json!({"sample_id":third,"own_sources":["C"],"auto_update":true,"disabled_sources":[]}),
    );
    configure(&mut s, &mut c);
    select(&mut s, &ids[0]);
    s.dispatch(
        "quick_compensate",
        json!({"source":3,"target":4,"percent":20}),
    )
    .unwrap();
    let local = sample(&s, &ids[0]).spectral_control.as_ref().unwrap();
    assert_eq!(local.residual_columns["B"]["A"], 0.15);
    assert_eq!(local.residual_columns["A"]["C"], 0.2);
    assert_eq!(
        local
            .source_model
            .as_ref()
            .unwrap()
            .residual_matrix
            .as_ref()
            .unwrap()[0][1],
        0.15
    );
}
#[test]
fn imported_allocator_collisions_never_replace_specimens_or_reuse_sample_identity() {
    let (mut s, mut c, _) = setup();
    configure(&mut s, &mut c);
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["spectral_specimens"][0]["id"] = json!("specimen-1");
    for sample in project["session"]["samples"].as_array_mut().unwrap() {
        sample["spectral_control"]["specimen_id"] = json!("specimen-1");
    }
    project["session"]["next_id"] = json!(0);
    s.import_project(&project.to_string()).unwrap();
    s.add_dataset(data(false)).unwrap();
    let donor = s.active_id.clone().unwrap();
    s.dispatch("compensate", local("X", [1., 0.2, 0.3]))
        .unwrap();
    s.next_id = 0;
    let second = json!({"name":"Second","detectors":["D0","D1","D2"],"sources":[{"source_name":"X","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["X"],"auto_update":true,"disabled_sources":[]}],"solver":{"method":"ls"}});
    s.dispatch("configure_spectral_specimen", second.clone())
        .unwrap();
    assert_eq!(s.spectral_specimens.len(), 2);
    assert_eq!(s.spectral_specimens[0].id, "specimen-1");
    assert_eq!(s.spectral_specimens[1].id, "specimen-2");
    assert_eq!(s.next_id, 2);
    let before = s.export_project().unwrap();
    let mut explicit = second;
    explicit["id"] = json!("unknown explicit ID");
    assert!(s.dispatch("configure_spectral_specimen", explicit).is_err());
    assert_eq!(s.export_project().unwrap(), before);
    let mut imported: Value = serde_json::from_str(&before).unwrap();
    imported["session"]["spectral_specimens"][0]["id"] = json!("s9999");
    for sample in imported["session"]["samples"].as_array_mut().unwrap() {
        if sample["spectral_control"]["specimen_id"] == "specimen-1" {
            sample["spectral_control"]["specimen_id"] = json!("s9999");
        }
    }
    imported["session"]["next_id"] = json!(9998);
    s.import_project(&imported.to_string()).unwrap();
    s.add_dataset(data(false)).unwrap();
    assert_eq!(s.active_id.as_deref(), Some("s10000"));
    assert!(s.spectral_specimens.iter().any(|g| g.id == "s9999"));
}
#[test]
fn refreshing_unchanged_invalid_assembly_reports_failure_without_partial_commit() {
    let (mut s, mut c, ids) = setup();
    configure(&mut s, &mut c);
    let accepted = sample(&s, &ids[3]).compensation_state.clone();
    select(&mut s, &ids[0]);
    s.dispatch("compensate", local("A", [0.2, 1., 0.5]))
        .unwrap();
    assert_eq!(sample(&s, &ids[3]).compensation_state, accepted);
    assert_eq!(
        sample(&s, &ids[3])
            .spectral_control
            .as_ref()
            .unwrap()
            .status,
        flow_core::auto_compensation_live::FitStatus::Invalid
    );
    let before = s.export_project().unwrap();
    let history = s.compensation_history.len();
    assert!(s
        .dispatch("refresh_spectral_specimen", json!({"id":c["id"]}))
        .is_err());
    assert_eq!(before, s.export_project().unwrap());
    assert_eq!(history, s.compensation_history.len());
}
