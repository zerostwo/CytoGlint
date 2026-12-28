//! Independent gain-ratio and least-squares oracles for frozen source choices.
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
fn calibration(g: [f64; 3]) -> Value {
    json!({"instrument_type":"test-instrument","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D0":g[0],"D1":g[1],"D2":g[2]}})
}
fn dataset(name: &str, order: [usize; 3]) -> Dataset {
    let values = [81., 104., 20.];
    Dataset {
        name: name.into(),
        channels: order.iter().map(|i| channel(&format!("D{i}"))).collect(),
        columns: order.iter().map(|i| vec![values[*i], -0.0]).collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, command: &str, payload: Value) -> Value {
    s.dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|p| p.id == id).unwrap()
}
fn palette(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id)).unwrap()["compensation_palette"].clone()
}
fn option(s: &Session, id: &str, setup: &str) -> Value {
    palette(s, id)["frozen"]["sources"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "A")
        .unwrap()["options"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["origin"]["setup_id"] == setup)
        .unwrap()
        .clone()
}
fn apply(s: &mut Session, id: &str, owner: &str, choice: Option<&str>) {
    let choices = choice
        .map(|id| json!([{"source_name":"A","option_id":id}]))
        .unwrap_or(json!([]));
    call(
        s,
        "apply_copied_references",
        json!({"sample_id":id,"active_owner":owner,"disabled_sources":[],"selections":choices}),
    );
}
fn reopen(s: &Session) -> Session {
    let mut r = Session::default();
    r.import_project(&s.export_project().unwrap()).unwrap();
    r
}
fn close(a: f64, b: f64) {
    assert!((a - b).abs() < 3e-5, "actual {a}, expected {b}");
}
fn background(id: &str, title: &str, material: &str, values: [f64; 3], gains: [f64; 3]) -> Value {
    json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":title,"role":"unstained","material":material,"detectors":["D0","D1","D2"],"spectra":[],"background":values,"calibration":calibration(gains)}})
}
struct Fixture {
    s: Session,
    target: String,
    group: String,
}
fn setup() -> Fixture {
    let mut s = Session::default();
    let mut donors = vec![];
    for (name, vector) in [("A", [1., 0.2, 0.1]), ("B", [0.1, 1., 0.2])] {
        s.add_dataset(dataset(name, [0, 1, 2])).unwrap();
        let id = s.active_id.clone().unwrap();
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1,2],"matrix":vector.map(|v|vec![v]),"method":"ls","source_channels":[channel(name)]}),
        );
        donors.push(id);
    }
    s.add_dataset(dataset("Reordered recipient", [2, 0, 1]))
        .unwrap();
    let target = s.active_id.clone().unwrap();
    let alt = json!({"setup_id":"alternate","entry":{"id":"alternate","revision":1,"title":"Fixed D2 alternate","role":"dye","material":"cells","detectors":["D2","D0","D1"],"spectra":[{"source":channel("A"),"values":[0.25,1.,0.5],"normalization":"fixed","normalization_detector":"D2"}],"calibration":calibration([100.,100.,100.])}});
    let mut invalid = alt.clone();
    invalid["setup_id"] = json!("incompatible");
    invalid["entry"]["id"] = json!("incompatible");
    invalid["entry"]["calibration"]["laser_powers"]["blue"] = json!(99.);
    let cfg = json!({"name":"Calibrated frozen panel","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":donors[0],"role":"dye"},{"source_name":"B","donor_id":donors[1],"role":"dye"}],"members":[{"sample_id":donors[0],"own_sources":["A"],"background_policy":"none"},{"sample_id":donors[1],"own_sources":["B"],"background_policy":"none"},{"sample_id":target,"own_sources":[],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"ls"},"target_calibration":calibration([400.,100.,200.]),"calibration_workflow":{"samples":{donors[0].clone():calibration([100.,100.,100.]),donors[1].clone():calibration([100.,100.,100.]),target.clone():calibration([100.,400.,200.])},"qc_sources":{},"qc_backgrounds":[]},"local_library":[alt,invalid,background("cells","Cells","cells",[1.,2.,3.],[50.,100.,200.]),background("beads","Beads","beads",[2.,1.,4.],[100.,200.,100.])]});
    call(&mut s, "configure_spectral_specimen", cfg);
    let group = s.spectral_specimens[0].id.clone();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[target],"scope":"all"}),
    );
    Fixture { s, target, group }
}
fn check_alternate(s: &Session, id: &str, bg: [f64; 3]) {
    let t = sample(s, id);
    let m = t.compensation_state.as_ref().unwrap();
    let want = [[2., 0.025], [4., 1.], [1., 0.1]];
    for (row, expected) in m.matrix.iter().zip(want) {
        for (a, b) in row.iter().zip(expected) {
            close(*a, b);
        }
    }
    for (a, b) in m
        .spectral_background
        .as_ref()
        .unwrap()
        .detector_values
        .iter()
        .zip(bg)
    {
        close(*a, b);
    }
    // Independent two-column normal-equation solve after detector background.
    let a = [2., 4., 1.];
    let b = [0.025, 1., 0.1];
    let y = [81. - bg[0], 104. - bg[1], 20. - bg[2]];
    let dot = |x: [f64; 3], y: [f64; 3]| x.into_iter().zip(y).map(|(a, b)| a * b).sum::<f64>();
    let (aa, ab, bb, ay, by) = (dot(a, a), dot(a, b), dot(b, b), dot(a, y), dot(b, y));
    let det = aa * bb - ab * ab;
    // A's fixed normalization detector is D2, although its maximum is D1.
    let expected = [
        (ay * bb - by * ab) / det + bg[2],
        (by * aa - ay * ab) / det + bg[1],
    ];
    for (name, value) in ["A", "B"].iter().zip(expected) {
        let index = t
            .data()
            .channels
            .iter()
            .position(|c| c.name == *name)
            .unwrap();
        close(t.data().columns[index][0] as f64, value);
    }
}
#[test]
fn calibrated_alternative_and_owner_backgrounds_survive_detach_reopen_and_reordered_onward_copy() {
    let mut f = setup();
    let raw = sample(&f.s, &f.target).original.clone();
    let alt = option(&f.s, &f.target, "alternate");
    assert_eq!(alt["normalization_index"], 2);
    assert!(alt["unavailable_reason"].is_null());
    let id = alt["id"].as_str().unwrap().to_string();
    call(&mut f.s, "remove_spectral_specimen", json!({"id":f.group}));
    f.s = reopen(&f.s);
    apply(&mut f.s, &f.target, "Cells", Some(&id));
    check_alternate(&f.s, &f.target, [2., 8., 3.]);
    apply(&mut f.s, &f.target, "Beads", None);
    check_alternate(&f.s, &f.target, [2., 2., 8.]);
    let source_palette = palette(&f.s, &f.target);
    let source_model = sample(&f.s, &f.target).compensation_state.clone();
    f.s.add_dataset(dataset("Onward differently ordered recipient", [1, 2, 0]))
        .unwrap();
    let onward = f.s.active_id.clone().unwrap();
    call(
        &mut f.s,
        "share_compensation",
        json!({"source_id":f.target,"target_ids":[onward],"scope":"all","mode":"copy"}),
    );
    f.s = reopen(&f.s);
    apply(&mut f.s, &onward, "Cells", None);
    check_alternate(&f.s, &onward, [2., 8., 3.]);
    assert_eq!(
        sample(&f.s, &onward)
            .compensation_state
            .as_ref()
            .unwrap()
            .channels,
        vec![2, 0, 1]
    );
    assert_eq!(palette(&f.s, &f.target), source_palette);
    assert_eq!(sample(&f.s, &f.target).compensation_state, source_model);
    assert_eq!(
        sample(&f.s, &f.target)
            .original
            .columns
            .iter()
            .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
            .collect::<Vec<_>>(),
        raw.columns
            .iter()
            .map(|c| c.iter().map(|v| v.to_bits()).collect::<Vec<_>>())
            .collect::<Vec<_>>()
    );
}
#[test]
fn incompatible_unused_calibration_is_recorded_and_selection_rejects_atomically() {
    let mut f = setup();
    let invalid = option(&f.s, &f.target, "incompatible");
    assert!(invalid["values"].is_null());
    assert!(invalid["unavailable_reason"]
        .as_str()
        .unwrap()
        .to_lowercase()
        .contains("laser"));
    let before = f.s.export_project().unwrap();
    let err=f.s.dispatch("apply_copied_references",json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":[],"selections":[{"source_name":"A","option_id":invalid["id"]}]})).unwrap_err();
    assert!(!err.is_empty());
    assert_eq!(f.s.export_project().unwrap(), before);
    f.s = reopen(&f.s);
    assert_eq!(option(&f.s, &f.target, "incompatible"), invalid);
}

#[test]
fn aggregate_capture_retains_donor_residuals_for_disabled_outputs_until_reenabled() {
    let mut f = setup();
    let cfg = f.s.spectral_specimens[0].config.clone();
    for (source, target, percent, selection) in [
        (3, 4, 20., cfg.sources[0].selection.clone()),
        (4, 3, 30., cfg.sources[1].selection.clone()),
    ] {
        let flow_core::spectral_specimen::SourceSelection::Control { sample_id } = selection else {
            panic!("control fixture")
        };
        call(&mut f.s, "select_sample", json!({"id":sample_id}));
        call(
            &mut f.s,
            "quick_compensate",
            json!({"source":source,"target":target,"percent":percent}),
        );
    }
    call(
        &mut f.s,
        "apply_copied_references",
        json!({"sample_id":f.target,"active_owner":"Cells","disabled_sources":["B"],"selections":[]}),
    );
    call(
        &mut f.s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":f.group,"target_ids":[f.target],"scope":"all"}),
    );
    let p = palette(&f.s, &f.target);
    assert_eq!(p["disabled_sources"], json!(["B"]));
    assert_eq!(p["frozen"]["residual_names"], json!(["A", "B"]));
    assert_eq!(
        p["frozen"]["residual_matrix"],
        json!([[1., 0.3], [0.2, 1.]])
    );
    f.s = reopen(&f.s);
    apply(&mut f.s, &f.target, "Cells", None);
    assert_eq!(
        sample(&f.s, &f.target)
            .compensation_state
            .as_ref()
            .unwrap()
            .residual_matrix,
        Some(vec![vec![1., 0.3], vec![0.2, 1.]])
    );
}
