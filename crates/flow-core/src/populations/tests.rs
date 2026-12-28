use super::*;
use crate::model::{Channel, Dataset};

fn fixture(n: usize) -> (Session, Value) {
    let names = [
        "FSC-A", "SSC-A", "CD45", "CD3", "CD4", "CD8", "NK1.1", "CD11b", "F4/80", "IFNg",
    ];
    let mut columns = vec![vec![]; names.len()];
    for i in 0..n {
        let k = i % 10;
        for (j, yes) in [
            k >= 5,
            k >= 5,
            k > 0,
            (1..=4).contains(&k),
            k == 1 || k == 2,
            k == 3 || k == 4,
            k == 5 || k == 6,
            k >= 6,
            k == 7 || k == 8,
            k == 1 || k == 5,
        ]
        .iter()
        .enumerate()
        {
            let noise = ((i * 73 + j * 17) % 167) as f32;
            columns[j].push(
                if j < 2 {
                    if *yes {
                        60000.
                    } else {
                        10000.
                    }
                } else if *yes {
                    8000.
                } else {
                    -50.
                } + noise,
            );
        }
    }
    let mut session = Session::default();
    session
        .add_dataset(Dataset {
            name: "synthetic".into(),
            channels: names
                .iter()
                .map(|k| Channel {
                    name: k.to_string(),
                    label: k.to_string(),
                    range: 262144.,
                })
                .collect(),
            columns,
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        })
        .unwrap();
    let channels: BTreeMap<_, _> = names
        .iter()
        .enumerate()
        .skip(2)
        .map(|(i, k)| (k, i))
        .collect();
    let payload = json!({"input":{"sample_id":session.active_id,"scatter":false,"parent":null,"channels":channels,"cuts":{}}});
    (session, payload)
}
fn preview(s: &mut Session, p: &Value) -> Value {
    s.dispatch("smart_population_preview", p.clone()).unwrap()
}
fn apply(s: &mut Session, mut p: Value, r: &Value) -> Result<Value, String> {
    p["token"] = r["preview_token"].clone();
    s.dispatch("smart_population_apply", p)
}
#[test]
fn full_counts_edit_history_and_project() {
    let (mut s, p) = fixture(60000);
    let before = s.export_project().unwrap();
    let r = preview(&mut s, &p);
    assert_eq!(before, s.export_project().unwrap());
    assert_eq!(r["fit_events"], 50000);
    assert_eq!(r["immune"], 54000);
    assert_eq!(r["unknown"], 6000);
    for (needle, n) in [
        ("T-like · CD3", 24000),
        ("CD4+", 12000),
        ("CD8+", 12000),
        ("NK-like", 12000),
        ("Macrophage", 12000),
        ("IFN-γ+ · T", 6000),
    ] {
        let row = r["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["name"].as_str().unwrap().contains(needle))
            .unwrap();
        assert_eq!(row["count"], n);
    }
    let view = apply(&mut s, p, &r).unwrap();
    for row in r["rows"].as_array().unwrap() {
        let gate = view["gates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["id"] == row["id"])
            .unwrap();
        assert_eq!(row["count"], gate["count"]);
    }
    assert_eq!(view["edit_history"]["undo_label"], "smart_population_apply");
    let mut copy = Session::default();
    copy.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(s.active().unwrap().gates, copy.active().unwrap().gates);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.active().unwrap().gates.is_empty());
    s.dispatch("redo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates, copy.active().unwrap().gates);
}
#[test]
fn invalid_stale_and_ambiguous() {
    let (mut s, mut p) = fixture(1200);
    let r = preview(&mut s, &p);
    s.samples[0].original.columns[2][0] += 1.;
    let before = s.export_project().unwrap();
    assert!(apply(&mut s, p.clone(), &r).is_err());
    assert_eq!(before, s.export_project().unwrap());
    s.samples[0].original.columns[3].fill(42.);
    let unresolved = preview(&mut s, &p);
    assert!(unresolved["fits"]["CD3"]["cut"].is_null());
    assert_eq!(unresolved["rows"].as_array().unwrap().len(), 1);
    assert_eq!(unresolved["unknown"], unresolved["immune"]);
    p["input"]["cuts"] = json!({"CD3":42.});
    let manual = preview(&mut s, &p);
    assert_eq!(manual["rows"][1]["count"], manual["immune"]);
    assert_eq!(manual["unknown"], 0);
    p["input"]["channels"]["CD4"] = json!(2);
    assert!(s.population_preview(p).is_err());
}
#[test]
fn density_and_parent_are_independent() {
    let (mut s, mut p) = fixture(4000);
    let mut scatter = p.clone();
    scatter["input"]["scatter"] = json!(true);
    scatter["input"]["channels"] = json!({"FSC-A":0,"SSC-A":1});
    let r = preview(&mut s, &scatter);
    assert_eq!(r["rows"].as_array().unwrap().len(), 2);
    assert!(r["unknown"].is_null());
    apply(&mut s, scatter, &r).unwrap();
    let original = s.active().unwrap().gates.clone();
    p["input"]["parent"] = r["rows"][0]["id"].clone();
    p["input"]["cuts"] = json!({"CD45":500.});
    let branch = preview(&mut s, &p);
    assert_eq!(branch["total"], r["rows"][0]["count"]);
    assert_eq!(branch["rows"][0]["parent"], p["input"]["parent"]);
    apply(&mut s, p, &branch).unwrap();
    assert_eq!(&s.active().unwrap().gates[..2], original);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(s.active().unwrap().gates, original);
}
#[test]
fn no_guess_for_small_or_unimodal_inputs() {
    let (mut s, p) = fixture(90);
    let r = preview(&mut s, &p);
    assert_eq!(r["rows"], json!([]));
    assert!(apply(&mut s, p, &r).is_err());
    let v = (0..10000)
        .map(|i| (i % 100) as f64 + (i / 100) as f64)
        .collect();
    assert!(density::fit(v, None).cut.is_none());
}

#[test]
fn phenotype_only_and_editable_gates() {
    let (mut s, mut p) = fixture(2000);
    p["input"]["channels"] = json!({"CD45":2,"NK1.1":6,"CD11b":7});
    let report = preview(&mut s, &p);
    assert_eq!(report["unknown"], 1800);
    assert!(report["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["classified"] == false));
    apply(&mut s, p, &report).unwrap();
    let gate = &report["rows"][0];
    let view=s.dispatch("set_gate",json!({"id":gate["id"],"name":"Reviewed","shape":{"type":"range","min":-10.,"max":10.}})).unwrap();
    assert_eq!(view["gates"][0]["name"], "Reviewed");
    assert_eq!(view["gates"][0]["count"], 2000);
    let undone = s.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(undone["gates"][0]["count"], 1800);
}

#[test]
fn batch_preview_does_not_change_active_sample_or_its_history() {
    let (mut s, p) = fixture(1500);
    let d = s.samples[0].original.clone();
    s.add_dataset(d).unwrap();
    let snapshot = s.export_project().unwrap();
    let r = preview(&mut s, &p);
    assert_eq!(r["immune"], 1350);
    assert!(apply(&mut s, p, &r).is_err());
    assert_eq!(s.export_project().unwrap(), snapshot);
    assert!(s.edit_history.is_empty());
}

fn rare_fixture() -> (Session, Value) {
    let (mut s, _) = fixture(30000);
    let d = &mut s.samples[0].original;
    d.channels[3].name = "FSC-H".into();
    for i in 0..30000 {
        let h = 10000. + ((i * 71) % 85000) as f32;
        let pulse = if i % 67 == 0 {
            2.
        } else {
            0.6 + ((i * 43) % 101) as f32 / 1000.
        };
        d.columns[3][i] = h;
        d.columns[0][i] = h * pulse;
        d.columns[2][i] =
            h * 0.04 + ((i * 83) % 197) as f32 + if i % 43 == 0 { 30000. } else { 0. };
    }
    let p = json!({"input":{"sample_id":s.active_id,"scatter":false,"tumor":4,"parent":null,"channels":{"FSC-A":0,"SSC-A":1,"FSC-H":3,"CD45":2},"cuts":{}}});
    (s, p)
}

#[test]
fn review_cache_is_exact_and_invalidated_on_edits() {
    let (session, p) = rare_fixture();
    let mut worker = ReviewSession::default();
    *worker = session;
    let mut adjusted = p.clone();
    adjusted["input"]["tumor"] = json!(4.5);
    let mut cut = p.clone();
    cut["input"]["cuts"]["FSC-A"] = json!(14000.);
    let mut channels = p.clone();
    channels["input"]["channels"]["CD45"] = json!(4);
    for input in [&p, &p, &adjusted, &cut, &channels, &p] {
        let full = worker.population_preview(input.clone());
        assert_eq!(worker.preview(input.clone()), full);
    }
    let mut request = p.clone();
    request["token"] = json!("stale");
    assert!(worker
        .dispatch("smart_population_apply", request.clone())
        .is_err());
    let report = worker.preview(p.clone()).unwrap();
    request["token"] = report["preview_token"].clone();
    let mut wrong = request.clone();
    wrong["input"]["tumor"] = json!(5.);
    assert!(worker.dispatch("smart_population_apply", wrong).is_err());
    worker.preview(p.clone()).unwrap();
    let old = worker.samples[0].original.columns[2][42];
    worker.samples[0].original.columns[2][42] += 10.;
    assert!(worker
        .dispatch("smart_population_apply", request.clone())
        .is_err());
    worker.samples[0].original.columns[2][42] = old;
    worker.preview(p.clone()).unwrap();
    let view = worker
        .dispatch("smart_population_apply", request.clone())
        .unwrap();
    assert_eq!(view["gates"][3]["count"], report["rows"][3]["count"]);
    assert!(worker.dispatch("smart_population_apply", request).is_err());
    worker.preview(p.clone()).unwrap();
    worker.dispatch("undo_edit", json!({})).unwrap();
    assert_eq!(worker.preview(p.clone()), worker.population_preview(p));
}

#[test]
fn rare_screen_handles_size_background_and_pulse_outliers() {
    let (mut s, p) = rare_fixture();
    let before = s.export_project().unwrap();
    let r = preview(&mut s, &p);
    assert_eq!(before, s.export_project().unwrap());
    assert_eq!(r["rows"].as_array().unwrap().len(), 4);
    let mut wrong = p.clone();
    wrong["input"]["tumor"] = json!(5);
    assert!(apply(&mut s, wrong, &r).is_err());
    let view = apply(&mut s, p.clone(), &r).unwrap();
    assert_eq!(view["gates"][3]["count"], r["rows"][3]["count"]);
    let sample = s.active().unwrap();
    assert_eq!(
        sample.plots.last().unwrap().population_gate_id.as_ref(),
        Some(&sample.gates[3].id)
    );
    assert_eq!(
        sample.active_plot_id.as_ref(),
        Some(&sample.plots.last().unwrap().id)
    );
    let masks = sample.masks().unwrap();
    let selected: Vec<_> = masks[3]
        .as_slice()
        .unwrap()
        .iter()
        .enumerate()
        .filter_map(|(i, &v)| v.then_some(i))
        .collect();
    assert!(selected.len() > 630);
    assert!(selected.iter().all(|i| i % 43 == 0 && i % 67 != 0));
    drop(masks);
    let mut other = Session::default();
    other.import_project(&s.export_project().unwrap()).unwrap();
    assert_eq!(s.active().unwrap().gates, other.active().unwrap().gates);
    s.dispatch("undo_edit", json!({})).unwrap();
    assert!(s.active().unwrap().gates.is_empty());
    let mut bad = p.clone();
    bad["input"]["channels"]["FSC-H"] = json!(0);
    assert!(s.population_preview(bad).is_err());
    s.samples[0].original.columns[2].fill(0.);
    assert!(s.population_preview(p).is_err());
}
