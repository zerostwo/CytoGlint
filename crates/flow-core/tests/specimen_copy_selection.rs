//! Aggregate-copy palette and owner expectations use independent basis vectors.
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
            vec![100., 200.],
            vec![40., 80.],
            vec![60., 120.],
            vec![80., 160.],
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
    json!({"name":prefix,"detectors":["D0-A","D1-A","D2-A","D3-A"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":format!("{prefix}-cells")},"role":"af","unstained_owner":{"kind":"library","setup_id":format!("{prefix}-cells")}},{"source_name":"AF-beads","selection":{"kind":"library","setup_id":format!("{prefix}-beads")},"role":"af","unstained_owner":{"kind":"library","setup_id":format!("{prefix}-beads")}}],"members":members,"local_library":[library(prefix,"beads",if prefix=="src"{4.}else{14.}),library(prefix,"cells",if prefix=="src"{0.}else{10.})],"solver":{"method":"ls"}})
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

#[test]
fn matching_palette_preserves_disabled_dyes_and_maps_owner_by_name_across_setup_ids() {
    for scope in ["all", "reference"] {
        let mut f = setup();
        assert_eq!(names(&f.s, &f.target), vec!["A"]);
        assert_eq!(
            model(&f.s, &f.target)
                .spectral_background
                .unwrap()
                .detector_values,
            vec![15., 16., 17., 18.]
        );
        copy(&mut f, scope);
        assert_eq!(names(&f.s, &f.target), vec!["A"]);
        assert_eq!(
            model(&f.s, &f.target)
                .spectral_background
                .unwrap()
                .detector_values,
            vec![5., 6., 7., 8.]
        );
        // A is an isolated unit reference; subtract then source-workflow addback.
        assert_eq!(sample(&f.s, &f.target).data().columns[4], vec![100., 200.]);
        assert!(sample(&f.s, &f.target).spectral_control.is_none());
    }
}

#[test]
fn matching_palette_preserves_alternative_active_af_without_borrowing_first_member_flags() {
    let mut f = setup();
    f.target_config["members"][1]["disabled_sources"] = json!(["B"]);
    configure_target(&mut f);
    assert_eq!(names(&f.s, &f.source_donor), vec!["A"]);
    copy(&mut f, "all");
    assert_eq!(names(&f.s, &f.target), vec!["A", "AF-beads"]);
    assert!(model(&f.s, &f.target).spectral_background.is_none());
    assert_eq!(sample(&f.s, &f.target).data().columns[4], vec![100., 200.]);
    assert_eq!(sample(&f.s, &f.target).data().columns[5], vec![60., 120.]);
}

#[test]
fn different_owner_names_or_af_sets_reset_to_cells_and_reenable_dyes() {
    for difference in ["owner_name", "af_set", "dye_set"] {
        let mut f = setup();
        if difference == "owner_name" {
            f.target_config["local_library"][0]["entry"]["title"] = json!("Other beads");
        } else if difference == "af_set" {
            f.target_config["sources"][2]["source_name"] = json!("Other-cell-AF");
            f.target_config["local_library"][1]["entry"]["spectra"][0]["source"] =
                json!(channel("Other-cell-AF"));
        } else {
            f.target_config["sources"].as_array_mut().unwrap().remove(1);
            f.target_config["members"][0]["own_sources"] = json!(["A"]);
            for member in f.target_config["members"].as_array_mut().unwrap() {
                member["disabled_sources"] = json!(["AF-beads"]);
            }
        }
        configure_target(&mut f);
        copy(&mut f, "all");
        assert_eq!(
            names(&f.s, &f.target),
            vec!["A", "B", "AF-cells"],
            "{difference}"
        );
        assert!(model(&f.s, &f.target).spectral_background.is_none());
        // Source residual A spillover into B is .2, copied from aggregate columns.
        assert_eq!(sample(&f.s, &f.target).data().columns[4], vec![100., 200.]);
        assert_eq!(sample(&f.s, &f.target).data().columns[5], vec![60., 120.]);
        assert_eq!(sample(&f.s, &f.target).data().columns[6], vec![40., 80.]);
    }
}

#[test]
fn mismatched_palette_uses_beads_when_no_cell_owner_exists() {
    let mut f = setup();
    f.source_config["local_library"][1]["entry"]["material"] = json!("beads");
    call(
        &mut f.s,
        "configure_spectral_specimen",
        f.source_config.clone(),
    );
    f.target_config["local_library"][0]["entry"]["title"] = json!("Other beads");
    configure_target(&mut f);
    copy(&mut f, "all");
    assert_eq!(names(&f.s, &f.target), vec!["A", "B", "AF-beads"]);
    assert!(model(&f.s, &f.target).spectral_background.is_none());
}

#[test]
fn residual_only_keeps_alternative_owner_reference_and_background_through_reopen() {
    let mut f = setup();
    f.target_config["members"][1]["disabled_sources"] = json!(["AF-beads"]);
    configure_target(&mut f);
    let before = model(&f.s, &f.target);
    assert_eq!(
        before.spectral_background.as_ref().unwrap().detector_values,
        vec![15., 16., 17., 18.]
    );
    copy(&mut f, "residual");
    let after = model(&f.s, &f.target);
    assert_eq!(after.matrix, before.matrix);
    assert_eq!(after.source_channels, before.source_channels);
    assert_eq!(after.spectral_background, before.spectral_background);
    assert_eq!(
        after.residual_matrix,
        Some(vec![vec![1., 0.], vec![0.2, 1.]])
    );
    let mut reopened = Session::default();
    reopened
        .import_project(&f.s.export_project().unwrap())
        .unwrap();
    assert_eq!(model(&reopened, &f.target), after);
    assert_eq!(
        sample(&reopened, &f.target).data().columns[4],
        vec![100., 200.]
    );
    assert_eq!(
        sample(&reopened, &f.target).data().columns[5],
        vec![60., 120.]
    );
}

#[test]
fn paired_aggregate_residual_copy_keeps_families_separate_with_reordered_target_outputs() {
    let mut s = Session::default();
    let mut raw = data("Paired donor");
    raw.channels = ["D0-H", "D1-H", "D0-A", "D1-A"].map(channel).to_vec();
    s.add_dataset(raw.clone()).unwrap();
    let donor = s.active_id.clone().unwrap();
    let outputs = ["A-H", "B-H", "A-A", "B-A"];
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"method":"ls","matrix":[[1.,0.,0.,0.],[0.,1.,0.,0.],[0.,0.,1.,0.],[0.,0.,0.,1.]],"source_channels":outputs.map(channel),"residual_matrix":[[1.,0.,0.,0.],[0.2,1.,0.,0.],[0.,0.,1.,0.],[0.,0.,0.3,1.]],"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0,1]},{"basis":"area","detector_indices":[2,3],"source_indices":[2,3]}]}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Paired aggregate","paired":true,"detectors":["D0-H","D1-H","D0-A","D1-A"],"sources":outputs.iter().map(|name|json!({"source_name":name,"donor_id":donor,"role":"dye"})).collect::<Vec<_>>(),"members":[{"sample_id":donor,"own_sources":outputs}],"solver":{"method":"ls"}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    raw.name = "Reordered paired recipient".into();
    s.add_dataset(raw).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"method":"ls","matrix":[[0.,1.,0.,0.],[0.,0.,0.,1.],[0.,0.,1.,0.],[1.,0.,0.,0.]],"source_channels":(["B-A","A-H","A-A","B-H"].map(channel)),"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[1,3]},{"basis":"area","detector_indices":[2,3],"source_indices":[0,2]}]}),
    );
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":"residual"}),
    );
    assert_eq!(
        model(&s, &target).residual_matrix,
        Some(vec![
            vec![1., 0., 0.3, 0.],
            vec![0., 1., 0., 0.],
            vec![0., 0., 1., 0.],
            vec![0., 0.2, 0., 1.]
        ])
    );
    for (col, expected) in [(4, 62.), (5, 100.), (6, 60.), (7, 20.)] {
        assert_eq!(
            sample(&s, &target).data().columns[col],
            vec![expected, expected * 2.]
        );
    }
}

#[test]
fn valid_empty_fitted_source_is_omitted_from_aggregate_copy_without_reintroducing_old_column() {
    let mut s = Session::default();
    let raw = Dataset {
        name: "Fit omission".into(),
        channels: ["D0-A", "D1-A", "Time"].map(channel).to_vec(),
        columns: (0..3)
            .map(|d| {
                (0..12)
                    .map(|i| {
                        if d == 2 {
                            (i / 4) as f32 * 100. + [9., 10., 11., 12.][i % 4]
                        } else {
                            let signal = match i / 4 {
                                0 => [0., 0.],
                                1 => [100., 20.],
                                _ => [20., 100.],
                            };
                            signal[d] + [9., 10., 11., 12.][i % 4]
                        }
                    })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    };
    s.add_dataset(raw.clone()).unwrap();
    let donor = s.active_id.clone().unwrap();
    let plot = s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":2,"y":2,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    let mut gates = vec![];
    for (i, name) in ["negative", "X positive", "Y positive"].iter().enumerate() {
        call(
            &mut s,
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":i*100,"max":i*100+20}}),
        );
        gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
    }
    call(
        &mut s,
        "apply_reference_spectra",
        json!({"input":{"target_sample_id":donor,"detectors":["D0-A","D1-A"],"controls":[{"source":channel("X"),"sample_id":donor,"positive_gate_id":gates[1],"negative":{"sample_id":donor,"gate_id":gates[0]}},{"source":channel("Y"),"sample_id":donor,"positive_gate_id":gates[2],"negative":{"sample_id":donor,"gate_id":gates[0]}}]}}),
    );
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Partial aggregate","detectors":["D0-A","D1-A"],"sources":[{"source_name":"X","donor_id":donor,"role":"dye"},{"source_name":"Y","donor_id":donor,"role":"dye"}],"members":[{"sample_id":donor,"own_sources":["X","Y"]}],"solver":{"method":"ls"}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    call(
        &mut s,
        "set_gate",
        json!({"id":gates[1],"shape":{"type":"range","min":1000,"max":1020}}),
    );
    assert_eq!(names(&s, &donor), vec!["Y"]);
    assert!(
        !sample(&s, &donor)
            .reference_spectra
            .as_ref()
            .unwrap()
            .needs_update
    );
    s.add_dataset(raw).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":"all"}),
    );
    assert_eq!(names(&s, &target), vec!["Y"]);
    for event in 0..12 {
        let t = sample(&s, &target);
        let expected = (0.2 * t.original.columns[0][event] as f64
            + t.original.columns[1][event] as f64)
            / 1.04;
        assert!((t.data().columns[3][event] as f64 - expected).abs() < 1e-4);
    }
}
