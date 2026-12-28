//! Aggregate editing must address global donor authority, not an arbitrary
//! member's private view. Oracles solve each non-axis-aligned pulse family.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn ch(name: &str) -> Channel {
    Channel {
        name: name.into(),
        label: name.into(),
        range: 10000.,
    }
}
const NAMES: [&str; 4] = ["A-H", "A-A", "B-H", "B-A"];
const DETECTORS: [&str; 4] = ["D0-H", "D0-A", "D1-H", "D1-A"];
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: DETECTORS.map(ch).to_vec(),
        columns: vec![
            vec![31., -15., -0.],
            vec![47., -12., 0.],
            vec![19., 6., 0.],
            vec![13., 15., -0.],
        ],
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    }
}
fn call(s: &mut Session, c: &str, p: Value) -> Value {
    s.dispatch(c, p).unwrap_or_else(|e| panic!("{c}: {e}"))
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn model(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id).compensation_state.as_ref().unwrap()).unwrap()
}
fn bits(s: &Session) -> Vec<Vec<Vec<u32>>> {
    s.samples
        .iter()
        .map(|x| {
            x.original
                .columns
                .iter()
                .map(|col| col.iter().map(|x| x.to_bits()).collect())
                .collect()
        })
        .collect()
}
fn snapshot(s: &Session) -> Value {
    json!({"session":serde_json::to_value(s).unwrap(),"history":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future),"raw":bits(s)})
}
fn reopen(s: &Session) -> Session {
    let mut r = Session::default();
    r.import_project(&s.export_project().unwrap()).unwrap();
    r
}
fn local(h: f64, a: f64, rh: f64, ra: f64) -> Value {
    json!({"channels":[0,1,2,3],"matrix":[[1.,0.,0.12,0.],[0.,1.,0.,0.18],[h,0.,1.,0.],[0.,a,0.,1.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":NAMES.map(ch),"spectral_bases":[{"basis":"height","detector_indices":[0,2],"source_indices":[0,2]},{"basis":"area","detector_indices":[1,3],"source_indices":[1,3]}],"residual_matrix":[[1.,0.,-0.07,0.],[0.,1.,0.,-0.09],[rh,0.,1.,0.],[0.,ra,0.,1.]]})
}
struct Fixture {
    s: Session,
    group: String,
    a: Vec<String>,
    b: String,
    auto: String,
    manual: String,
    copy: String,
}
fn fixture() -> Fixture {
    let mut s = Session::default();
    let mut ids = vec![];
    for (name, h, a, rh, ra) in [
        ("Global A", 0.2, 0.3, 0.11, 0.13),
        ("First member A", 0.45, 0.55, 0.21, 0.23),
        ("Private A", 0.65, 0.75, 0.31, 0.33),
        ("B authority", 0.35, 0.4, 0.41, 0.43),
        ("Auto recipient", 0.8, 0.7, 0.51, 0.53),
        ("Manual recipient", 0.8, 0.7, 0.51, 0.53),
    ] {
        s.add_dataset(data(name)).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(&mut s, "compensate", local(h, a, rh, ra));
    }
    let cfg = json!({"name":"Aggregate draft non-axis-aligned panel","paired":true,"detectors":DETECTORS,"sources":[{"source_name":"A-H","donor_id":ids[0],"role":"dye"},{"source_name":"A-A","donor_id":ids[0],"role":"dye"},{"source_name":"B-H","donor_id":ids[3],"role":"dye"},{"source_name":"B-A","donor_id":ids[3],"role":"dye"}],"members":[{"sample_id":ids[1],"own_sources":["A-H","A-A"],"overrides":[{"source_name":"A-H","donor_id":ids[2]},{"source_name":"A-A","donor_id":ids[2]}]},{"sample_id":ids[0],"own_sources":["A-H","A-A"]},{"sample_id":ids[2],"own_sources":["A-H","A-A"]},{"sample_id":ids[3],"own_sources":["B-H","B-A"]},{"sample_id":ids[4],"own_sources":[]},{"sample_id":ids[5],"own_sources":[],"auto_update":false}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]},"local_library":[]});
    call(&mut s, "configure_spectral_specimen", cfg);
    let group = s.spectral_specimens[0].id.clone();
    call(&mut s, "refresh_spectral_specimen", json!({"id":group}));
    s.add_dataset(data("Independent copy")).unwrap();
    let copy = s.active_id.clone().unwrap();
    call(
        &mut s,
        "copy_specimen_compensation",
        json!({"source_kind":"spectral_specimen","specimen_id":group,"target_ids":[copy],"scope":"all"}),
    );
    Fixture {
        s,
        group,
        a: ids[..3].to_vec(),
        b: ids[3].clone(),
        auto: ids[4].clone(),
        manual: ids[5].clone(),
        copy,
    }
}
fn open(f: &mut Fixture) -> Value {
    call(
        &mut f.s,
        "open_specimen_spectral_draft",
        json!({"id":f.group}),
    )
}
fn request(f: &Fixture, opened: &Value, ops: Value) -> Value {
    json!({"specimen_id":f.group,"base":opened["base"],"operations":ops})
}
fn select_control(id: &str) -> Value {
    json!({"kind":"select","source_name":"A-H","selection":{"kind":"control","sample_id":id}})
}
fn residual(matrix: Value) -> Value {
    json!({"kind":"residual","source_names":NAMES,"matrix":matrix})
}
fn r(rh: f64, ra: f64) -> Value {
    json!([
        [1., 0., -0.07, 0.],
        [0., 1., 0., -0.09],
        [rh, 0., 1., 0.],
        [0., ra, 0., 1.]
    ])
}
fn sources(selected: &Value) -> Value {
    selected["config"]["sources"].clone()
}
fn close(a: f32, b: f64) {
    assert!((a as f64 - b).abs() < 3e-5, "actual {a}, expected {b}");
}
fn numeric(s: &Session, id: &str, h: f64, a: f64, rh: f64, ra: f64) {
    let t = sample(s, id);
    for (e, [h0, a0, h1, a1]) in [[31., 47., 19., 13.], [-15., -12., 6., 15.]]
        .into_iter()
        .enumerate()
    {
        let ha = ((h0 - 0.12 * h1) / (1. - 0.12 * h)) as f32 as f64;
        let hb = ((h1 - h * h0) / (1. - 0.12 * h)) as f32 as f64;
        let aa = ((a0 - 0.18 * a1) / (1. - 0.18 * a)) as f32 as f64;
        let ab = ((a1 - a * a0) / (1. - 0.18 * a)) as f32 as f64;
        let expected = [
            (ha + 0.07 * hb) / (1. + 0.07 * rh),
            (aa + 0.09 * ab) / (1. + 0.09 * ra),
            (hb - rh * ha) / (1. + 0.07 * rh),
            (ab - ra * aa) / (1. + 0.09 * ra),
        ];
        for (i, value) in expected.into_iter().enumerate() {
            close(t.data().columns[4 + i][e], value);
        }
    }
}

#[test]
fn opening_aggregate_uses_global_authorities_and_has_no_session_side_effect() {
    let mut f = fixture();
    let before = snapshot(&f.s);
    let o = open(&mut f);
    assert_eq!(snapshot(&f.s), before);
    assert_eq!(o["source_names"], json!(NAMES));
    assert_eq!(o["matrix"], r(0.11, 0.13));
    assert_eq!(o["editable_sources"], json!(NAMES));
    assert_eq!(sources(&o)[0]["selection"]["sample_id"], json!(f.a[0]));
    assert_eq!(model(&f.s, &f.a[1])["matrix"][2][0], json!(0.65));
    assert_eq!(model(&f.s, &f.auto)["matrix"][2][0], json!(0.2));
    numeric(&f.s, &f.auto, 0.2, 0.3, 0.11, 0.13);
}

#[test]
fn selected_donor_edit_is_one_atomic_transaction_with_private_override_manual_and_copy_isolation() {
    let mut f = fixture();
    let opened = open(&mut f);
    let before = snapshot(&f.s);
    let old_group = f.s.spectral_specimens.clone();
    let old_auto = model(&f.s, &f.auto);
    let old_manual = model(&f.s, &f.manual);
    let copy_before = serde_json::to_value(sample(&f.s, &f.copy)).unwrap();
    let old_refs =
        f.a.iter()
            .chain([&f.b])
            .map(|id| {
                sample(&f.s, id)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .source_model
                    .as_ref()
                    .unwrap()
                    .matrix
                    .clone()
            })
            .collect::<Vec<_>>();
    let old_columns =
        f.a.iter()
            .chain([&f.b])
            .map(|id| {
                sample(&f.s, id)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .residual_columns
                    .clone()
            })
            .collect::<Vec<_>>();
    let payload = request(
        &f,
        &opened,
        json!([select_control(&f.a[1]), residual(r(-0.25, 0.28))]),
    );
    let preview = call(&mut f.s, "preview_specimen_spectral_draft", payload.clone());
    assert_eq!(snapshot(&f.s), before);
    assert_eq!(preview["matrix"], r(-0.25, 0.28));
    assert_eq!(
        sources(&preview)[0]["selection"]["sample_id"],
        json!(f.a[1])
    );
    assert_eq!(
        sources(&preview)[1]["selection"]["sample_id"],
        json!(f.a[1])
    );
    let history = f.s.compensation_history.len();
    call(&mut f.s, "apply_specimen_spectral_draft", payload);
    assert_eq!(f.s.compensation_history.len(), history + 1);
    assert_eq!(model(&f.s, &f.manual), old_manual);
    let manual = sample(&f.s, &f.manual)
        .spectral_control
        .as_ref()
        .unwrap()
        .clone();
    assert!(manual.needs_update);
    assert_eq!(
        serde_json::to_value(manual.pending_model.as_ref().unwrap()).unwrap()["matrix"][2][0],
        json!(0.45)
    );
    assert_eq!(
        serde_json::to_value(sample(&f.s, &f.copy)).unwrap(),
        copy_before
    );
    assert_eq!(model(&f.s, &f.a[1])["matrix"][2][0], json!(0.65));
    for (i, id) in f.a.iter().chain([&f.b]).enumerate() {
        let control = sample(&f.s, id).spectral_control.as_ref().unwrap();
        assert_eq!(control.source_model.as_ref().unwrap().matrix, old_refs[i]);
        if i != 1 {
            assert_eq!(control.residual_columns, old_columns[i]);
        }
    }
    assert_eq!(
        sample(&f.s, &f.a[1])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["A-H"]["B-H"],
        -0.25
    );
    numeric(&f.s, &f.auto, 0.45, 0.55, -0.25, 0.28);
    assert_eq!(
        bits(&f.s),
        serde_json::from_value::<Vec<Vec<Vec<u32>>>>(before["raw"].clone()).unwrap()
    );
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(f.s.spectral_specimens, old_group);
    assert_eq!(model(&f.s, &f.auto), old_auto);
    assert_eq!(
        sample(&f.s, &f.a[1])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns,
        old_columns[1]
    );
    call(&mut f.s, "redo_compensation", json!({}));
    numeric(&f.s, &f.auto, 0.45, 0.55, -0.25, 0.28);
    let saved = reopen(&f.s);
    numeric(&saved, &f.auto, 0.45, 0.55, -0.25, 0.28);
    assert_eq!(
        sample(&saved, &f.manual).compensation_state,
        sample(&f.s, &f.manual).compensation_state
    );
    assert_eq!(
        sample(&saved, &f.manual)
            .spectral_control
            .as_ref()
            .unwrap()
            .pending_model,
        manual.pending_model
    );
}

#[test]
fn selection_round_trip_reloads_saved_source_column_and_drops_unaccepted_departed_edit() {
    let mut f = fixture();
    let o = open(&mut f);
    let before = snapshot(&f.s);
    let original_columns =
        f.a.iter()
            .map(|id| {
                sample(&f.s, id)
                    .spectral_control
                    .as_ref()
                    .unwrap()
                    .residual_columns
                    .clone()
            })
            .collect::<Vec<_>>();
    let p = request(
        &f,
        &o,
        json!([
            residual(r(-0.4, -0.3)),
            select_control(&f.a[1]),
            residual(r(0.4, 0.3)),
            select_control(&f.a[0])
        ]),
    );
    let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(snapshot(&f.s), before);
    assert_eq!(v["matrix"], r(0.11, 0.13));
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    for (i, id) in f.a.iter().enumerate() {
        assert_eq!(
            sample(&f.s, id)
                .spectral_control
                .as_ref()
                .unwrap()
                .residual_columns,
            original_columns[i]
        );
    }
    numeric(&f.s, &f.auto, 0.2, 0.3, 0.11, 0.13);
}

fn library_fixture() -> Fixture {
    let mut s = Session::default();
    let mut ids = vec![];
    for name in ["A donor", "B donor", "recipient"] {
        let mut d = data(name);
        d.channels = vec![ch("D0"), ch("D1")];
        d.columns.truncate(2);
        s.add_dataset(d).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.,0.1],[0.2,1.]],"source_channels":[ch("A"),ch("B")],"method":"ls","residual_matrix":[[1.,-0.07],[0.11,1.]]}),
        );
    }
    let cfg = json!({"name":"Library aggregate","detectors":["D0","D1"],"sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[1],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["A"]},{"sample_id":ids[1],"own_sources":["B"]},{"sample_id":ids[2],"own_sources":[]}],"solver":{"method":"ls"},"local_library":[{"setup_id":"A-library","entry":{"id":"library-entry","revision":1,"title":"A library","role":"dye","material":"cells","detectors":["D0","D1"],"spectra":[{"source":ch("A"),"values":[1.,0.55],"normalization":"peak"}]}}]});
    call(&mut s, "configure_spectral_specimen", cfg);
    let group = s.spectral_specimens[0].id.clone();
    Fixture {
        s,
        group,
        a: vec![ids[0].clone()],
        b: ids[1].clone(),
        auto: ids[2].clone(),
        manual: ids[2].clone(),
        copy: ids[2].clone(),
    }
}
fn unpaired_numeric(f: &Fixture, a: f64, rba: f64) {
    for (e, [x, y]) in [[31., 47.], [-15., -12.]].into_iter().enumerate() {
        let u = ((x - 0.1 * y) / (1. - 0.1 * a)) as f32 as f64;
        let v = ((y - a * x) / (1. - 0.1 * a)) as f32 as f64;
        close(
            sample(&f.s, &f.auto).data().columns[2][e],
            (u + 0.07 * v) / (1. + 0.07 * rba),
        );
        close(
            sample(&f.s, &f.auto).data().columns[3][e],
            (v - rba * u) / (1. + 0.07 * rba),
        );
    }
}
#[test]
fn library_selection_resets_only_outgoing_columns_and_rejects_manual_library_edits() {
    let mut f = library_fixture();
    let o = open(&mut f);
    let before = snapshot(&f.s);
    let selected = json!({"kind":"select","source_name":"A","selection":{"kind":"library","setup_id":"A-library"}});
    let p = request(&f, &o, json!([selected]));
    let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(snapshot(&f.s), before);
    assert_eq!(v["matrix"], json!([[1., -0.07], [0., 1.]]));
    assert_eq!(v["editable_sources"], json!(["B"]));
    let bad = request(
        &f,
        &o,
        json!([selected,{"kind":"residual","source_names":["A","B"],"matrix":[[1.,-0.07],[0.2,1.]]}]),
    );
    assert_eq!(
        f.s.dispatch("apply_specimen_spectral_draft", bad)
            .unwrap_err(),
        "Library source residual columns are read-only"
    );
    assert_eq!(snapshot(&f.s), before);
    let clear = request(&f, &o, json!([selected,{"kind":"clear","family":"other"}]));
    let cleared = call(&mut f.s, "preview_specimen_spectral_draft", clear);
    assert_eq!(cleared["matrix"], json!([[1., 0.], [0., 1.]]));
    assert_eq!(snapshot(&f.s), before);
    let original = sample(&f.s, &f.a[0])
        .spectral_control
        .as_ref()
        .unwrap()
        .clone();
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    unpaired_numeric(&f, 0.55, 0.);
    let control = sample(&f.s, &f.a[0]).spectral_control.as_ref().unwrap();
    assert_eq!(control.source_model, original.source_model);
    assert_eq!(control.residual_columns, original.residual_columns);
    let now = open(&mut f);
    let back = request(
        &f,
        &now,
        json!([{"kind":"select","source_name":"A","selection":{"kind":"control","sample_id":f.a[0]}}]),
    );
    call(&mut f.s, "apply_specimen_spectral_draft", back);
    unpaired_numeric(&f, 0.2, 0.11);
}

#[test]
fn family_clear_preserves_sibling_block() {
    let mut f = fixture();
    let o = open(&mut f);
    let before = snapshot(&f.s);
    let p = request(&f, &o, json!([{"kind":"clear","family":"height"}]));
    let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(snapshot(&f.s), before);
    assert_eq!(
        v["matrix"],
        json!([
            [1., 0., 0., 0.],
            [0., 1., 0., -0.09],
            [0., 0., 1., 0.],
            [0., 0.13, 0., 1.]
        ])
    );
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    let auto = model(&f.s, &f.auto);
    assert_eq!(auto["residual_matrix"], v["matrix"]);
}

#[test]
fn invalid_late_operation_stale_donor_and_oversized_drafts_are_atomic() {
    let mut f = fixture();
    let o = open(&mut f);
    for bad in [
        json!({"kind":"select","source_name":"A-H","selection":{"kind":"control","sample_id":f.b}}),
        json!({"kind":"residual","source_names":["B-H","A-A","A-H","B-A"],"matrix":r(0.1,0.2)}),
        json!({"kind":"residual","source_names":NAMES,"matrix":[[1.,0.,1.,0.],[0.,1.,0.,0.],[1.,0.,1.,0.],[0.,0.,0.,1.]]}),
        json!({"kind":"clear","family":"invalid"}),
    ] {
        let p = request(&f, &o, json!([select_control(&f.a[1]), bad]));
        let before = snapshot(&f.s);
        assert!(f
            .s
            .dispatch("preview_specimen_spectral_draft", p.clone())
            .is_err());
        assert_eq!(snapshot(&f.s), before);
        assert!(f.s.dispatch("apply_specimen_spectral_draft", p).is_err());
        assert_eq!(snapshot(&f.s), before);
    }
    let large = request(
        &f,
        &o,
        json!(vec![json!({"kind":"clear","family":"height"}); 513]),
    );
    let before = snapshot(&f.s);
    assert!(f
        .s
        .dispatch("apply_specimen_spectral_draft", large)
        .is_err());
    assert_eq!(snapshot(&f.s), before);
    let stale = request(&f, &o, json!([select_control(&f.a[1])]));
    call(&mut f.s, "select_sample", json!({"id":f.a[0]}));
    call(
        &mut f.s,
        "quick_compensate",
        json!({"source":4,"target":6,"percent":22}),
    );
    let changed = snapshot(&f.s);
    assert!(f
        .s
        .dispatch("preview_specimen_spectral_draft", stale.clone())
        .is_err());
    assert!(f
        .s
        .dispatch("apply_specimen_spectral_draft", stale)
        .is_err());
    assert_eq!(snapshot(&f.s), changed);
}

#[test]
fn selected_multiowned_donor_receives_all_owned_columns_even_when_other_source_selects_another_donor(
) {
    let mut f = fixture();
    let mut cfg = serde_json::to_value(&f.s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(f.group);
    cfg["members"][0]["own_sources"] = json!(NAMES);
    call(&mut f.s, "configure_spectral_specimen", cfg);
    let before = sample(&f.s, &f.a[1])
        .spectral_control
        .as_ref()
        .unwrap()
        .clone();
    let nonselected = sample(&f.s, &f.a[0])
        .spectral_control
        .as_ref()
        .unwrap()
        .clone();
    assert_ne!(
        before
            .residual_columns
            .get("B-H")
            .and_then(|c| c.get("A-H"))
            .copied(),
        Some(-0.07)
    );
    let o = open(&mut f);
    let p = request(
        &f,
        &o,
        json!([select_control(&f.a[1]), residual(r(-0.25, 0.28))]),
    );
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    let after = sample(&f.s, &f.a[1]).spectral_control.as_ref().unwrap();
    assert_eq!(after.residual_columns["B-H"]["A-H"], -0.07);
    assert_eq!(after.residual_columns["B-A"]["A-A"], -0.09);
    assert_eq!(after.residual_columns["A-H"]["B-H"], -0.25);
    assert_eq!(
        after.source_model.as_ref().unwrap().matrix,
        before.source_model.as_ref().unwrap().matrix
    );
    assert_eq!(
        sample(&f.s, &f.a[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns,
        nonselected.residual_columns
    );
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(
        sample(&f.s, &f.a[1])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns,
        before.residual_columns
    );
}

#[test]
fn unselected_af_control_receives_aggregate_owned_af_column_without_replacing_its_reference() {
    let mut s = Session::default();
    let mut ids = vec![];
    for (name, af0, af1, r0, r1) in [
        ("Dye controls", 0.05, 0.02, 0.17, -0.07),
        ("Selected AF", 0.05, 0.02, 0.17, -0.07),
        ("Unselected AF", 0.08, 0.04, 0.37, -0.27),
    ] {
        let mut d = data(name);
        d.channels = ["D0", "D1", "D2"].map(ch).to_vec();
        d.columns.truncate(3);
        s.add_dataset(d).unwrap();
        ids.push(s.active_id.clone().unwrap());
        call(
            &mut s,
            "compensate",
            json!({"channels":[0,1,2],"matrix":[[1.,0.1,af0],[0.2,1.,af1],[0.,0.,1.]],"method":"ls","source_channels":[ch("A"),ch("B"),ch("AF")],"residual_matrix":[[1.,0.03,r0],[0.04,1.,r1],[0.13,0.11,1.]]}),
        );
    }
    let owner = json!({"kind":"sample","sample_id":ids[1]});
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"AF authority projection","detectors":["D0","D1","D2"],"sources":[{"source_name":"A","donor_id":ids[0],"role":"dye"},{"source_name":"B","donor_id":ids[0],"role":"dye"},{"source_name":"AF","donor_id":ids[1],"role":"af","unstained_owner":owner}],"members":[{"sample_id":ids[0],"own_sources":["A","B"],"active_unstained_owner":owner},{"sample_id":ids[1],"own_sources":["AF"],"active_unstained_owner":owner},{"sample_id":ids[2],"own_sources":["AF"],"active_unstained_owner":owner}],"solver":{"method":"ls"}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    let o = call(&mut s, "open_specimen_spectral_draft", json!({"id":group}));
    assert_eq!(o["source_names"], json!(["A", "B", "AF"]));
    let old = sample(&s, &ids[2])
        .spectral_control
        .as_ref()
        .unwrap()
        .clone();
    assert_eq!(old.residual_columns["AF"]["A"], 0.37);
    let p = json!({"specimen_id":group,"base":o["base"],"operations":[{"kind":"residual","source_names":["A","B","AF"],"matrix":[[1.,0.03,0.25],[0.04,1.,-0.2],[0.13,0.11,1.]]}]});
    let before = snapshot(&s);
    call(&mut s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(snapshot(&s), before);
    call(&mut s, "apply_specimen_spectral_draft", p);
    for id in &ids[1..] {
        let c = sample(&s, id).spectral_control.as_ref().unwrap();
        assert_eq!(c.residual_columns["AF"]["A"], 0.25);
        assert_eq!(c.residual_columns["AF"]["B"], -0.2);
    }
    assert_eq!(
        sample(&s, &ids[2])
            .spectral_control
            .as_ref()
            .unwrap()
            .source_model
            .as_ref()
            .unwrap()
            .matrix,
        old.source_model.as_ref().unwrap().matrix
    );
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(
        sample(&s, &ids[2])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns,
        old.residual_columns
    );
}

#[test]
fn paired_library_selection_uses_explicit_separate_family_entries_and_keeps_incoming_rows() {
    let mut f = fixture();
    let mut cfg = serde_json::to_value(&f.s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(f.group);
    cfg["local_library"]=json!([("H",0.55), ("A",0.65)].map(|(family,leak)|json!({"setup_id":format!("lib-{family}"),"entry":{"id":format!("entry-{family}"),"revision":1,"title":family,"role":"dye","material":"cells","detectors":[format!("D0-{family}"),format!("D1-{family}")],"spectra":[{"source":ch(&format!("A-{family}")),"values":[1.,leak],"normalization":"peak"}]}})));
    call(&mut f.s, "configure_spectral_specimen", cfg);
    let o = open(&mut f);
    let before = snapshot(&f.s);
    let one = json!({"kind":"select","source_name":"A-H","selection":{"kind":"library","setup_id":"lib-H"}});
    let invalid = request(&f, &o, json!([one]));
    assert!(f
        .s
        .dispatch("apply_specimen_spectral_draft", invalid)
        .is_err());
    assert_eq!(snapshot(&f.s), before);
    let mut both = one;
    both["paired_selection"] = json!({"kind":"library","setup_id":"lib-A"});
    let p = request(&f, &o, json!([both]));
    let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(v["matrix"], r(0., 0.));
    assert_eq!(sources(&v)[0]["selection"]["setup_id"], json!("lib-H"));
    assert_eq!(sources(&v)[1]["selection"]["setup_id"], json!("lib-A"));
    assert_eq!(snapshot(&f.s), before);
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    numeric(&f.s, &f.auto, 0.55, 0.65, 0., 0.);
    assert_eq!(
        sample(&f.s, &f.a[0])
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["A-H"]["B-H"],
        0.11
    );
    let saved = reopen(&f.s);
    numeric(&saved, &f.auto, 0.55, 0.65, 0., 0.);
}

#[test]
fn zero_member_library_aggregate_remains_editable_without_borrowing_any_sample() {
    let mut f = library_fixture();
    let mut cfg = serde_json::to_value(&f.s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(f.group);
    cfg["members"] = json!([]);
    cfg["sources"][0]["selection"] = json!({"kind":"library","setup_id":"A-library"});
    cfg["sources"][1]["selection"] = json!({"kind":"library","setup_id":"B-library"});
    cfg["local_library"].as_array_mut().unwrap().extend([("B-library","B",vec![0.1,1.]),("A-alternate","A",vec![1.,0.35])].map(|(id,name,values)|json!({"setup_id":id,"entry":{"id":format!("entry-{id}"),"revision":1,"title":id,"role":"dye","material":"cells","detectors":["D0","D1"],"spectra":[{"source":ch(name),"values":values,"normalization":"peak"}]}})));
    call(&mut f.s, "configure_spectral_specimen", cfg);
    let old = f.s.spectral_specimens.clone();
    let sample_states =
        f.s.samples
            .iter()
            .map(|s| serde_json::to_value(s).unwrap())
            .collect::<Vec<_>>();
    let o = open(&mut f);
    assert_eq!(o["members"], json!([]));
    assert_eq!(o["editable_sources"], json!([]));
    assert_eq!(o["matrix"], json!([[1., 0.], [0., 1.]]));
    let before = snapshot(&f.s);
    let p = request(
        &f,
        &o,
        json!([{"kind":"select","source_name":"A","selection":{"kind":"library","setup_id":"A-alternate"}},{"kind":"clear","family":"other"}]),
    );
    let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(snapshot(&f.s), before);
    assert_eq!(
        sources(&v)[0]["selection"]["setup_id"],
        json!("A-alternate")
    );
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    assert_eq!(
        f.s.samples
            .iter()
            .map(|s| serde_json::to_value(s).unwrap())
            .collect::<Vec<_>>(),
        sample_states
    );
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(f.s.spectral_specimens, old);
}

#[test]
fn completed_empty_source_removes_actual_axis_and_restoring_it_reloads_only_its_donor_column() {
    let mut f = library_fixture();
    let raw = Dataset {
        name: "Completed empty A control".into(),
        channels: ["D0", "D1", "Time"].map(ch).to_vec(),
        columns: (0..3)
            .map(|d| {
                (0..12)
                    .map(|i| {
                        let population = i / 4;
                        let noise = [9., 10., 11., 12.][i % 4];
                        if d == 2 {
                            population as f32 * 100. + noise
                        } else if population == 2 {
                            0.
                        } else {
                            noise + if population == 1 { [100., 20.][d] } else { 0. }
                        }
                    })
                    .collect()
            })
            .collect(),
        metadata: Default::default(),
        unavailable_channels: Default::default(),
    };
    f.s.add_dataset(raw).unwrap();
    let empty = f.s.active_id.clone().unwrap();
    let plot = f.s.active().unwrap().active_plot_id.clone().unwrap();
    call(
        &mut f.s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":2,"y":2,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    let mut gates = vec![];
    for (name, min, max) in [("negative", 0, 20), ("positive", 100, 120)] {
        call(
            &mut f.s,
            "add_gate",
            json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
        );
        gates.push(f.s.active().unwrap().gates.last().unwrap().id.clone());
    }
    call(
        &mut f.s,
        "apply_reference_spectra",
        json!({"input":{"target_sample_id":empty,"detectors":["D0","D1"],"controls":[{"source":ch("A"),"sample_id":empty,"positive_gate_id":gates[1],"negative":{"sample_id":empty,"gate_id":gates[0]}}]},"unmixing":{"method":"ls"}}),
    );
    call(
        &mut f.s,
        "set_gate",
        json!({"id":gates[1],"shape":{"type":"range","min":200.,"max":220.}}),
    );
    let plan = sample(&f.s, &empty).reference_spectra.as_ref().unwrap();
    assert_eq!(plan.report["outcome"], json!("empty"));
    assert!(!plan.needs_update);
    let mut cfg = serde_json::to_value(&f.s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(f.group);
    cfg["members"]
        .as_array_mut()
        .unwrap()
        .push(json!({"sample_id":empty,"own_sources":["A"]}));
    call(&mut f.s, "configure_spectral_specimen", cfg);
    let o = open(&mut f);
    let before = snapshot(&f.s);
    let away =
        json!({"kind":"select","source_name":"A","selection":{"kind":"control","sample_id":empty}});
    let back = json!({"kind":"select","source_name":"A","selection":{"kind":"control","sample_id":f.a[0]}});
    let omitted = request(&f, &o, json!([away]));
    let intermediate = call(&mut f.s, "preview_specimen_spectral_draft", omitted);
    assert_eq!(intermediate["source_names"], json!(["B"]));
    assert_eq!(intermediate["matrix"], json!([[1.]]));
    assert_eq!(
        intermediate["config"]["sources"].as_array().unwrap().len(),
        2
    );
    assert_eq!(snapshot(&f.s), before);
    let p = request(&f, &o, json!([away, back]));
    let preview = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
    assert_eq!(preview["source_names"], json!(["A", "B"]));
    assert_eq!(preview["matrix"], json!([[1., 0.], [0.11, 1.]]));
    assert_eq!(snapshot(&f.s), before);
    call(&mut f.s, "apply_specimen_spectral_draft", p);
    for (e, [x, y]) in [[31., 47.], [-15., -12.]].into_iter().enumerate() {
        let u = ((x - 0.1 * y) / 0.98) as f32 as f64;
        let v = ((y - 0.2 * x) / 0.98) as f32 as f64;
        close(sample(&f.s, &f.auto).data().columns[2][e], u);
        close(sample(&f.s, &f.auto).data().columns[3][e], v - 0.11 * u);
    }
    assert_eq!(
        sample(&f.s, &f.b)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["B"]["A"],
        0.
    );
    call(&mut f.s, "undo_compensation", json!({}));
    assert_eq!(
        sample(&f.s, &f.b)
            .spectral_control
            .as_ref()
            .unwrap()
            .residual_columns["B"]["A"],
        -0.07
    );
}

#[test]
fn opaque_baseline_survives_json_transport_for_preview_and_apply() {
    let mut f = fixture();
    let opened = open(&mut f);
    assert!(
        opened["base"].is_string(),
        "The browser must transport the baseline without parsing its numeric structure"
    );
    let before = snapshot(&f.s);
    let original = request(
        &f,
        &opened,
        json!([select_control(&f.a[1]), residual(r(-0.25, 0.28))]),
    );
    let wire = serde_json::to_string(&original).unwrap();
    let transported: Value = serde_json::from_str(&wire).unwrap();
    assert_eq!(transported["base"], opened["base"]);
    let preview = call(&mut f.s, "preview_specimen_spectral_draft", transported);
    assert_eq!(snapshot(&f.s), before);
    assert!(preview["base"].is_string());
    let returned: Value = serde_json::from_str(&serde_json::to_string(&preview).unwrap()).unwrap();
    let mut apply: Value = serde_json::from_str(&wire).unwrap();
    apply["base"] = returned["base"].clone();
    call(&mut f.s, "apply_specimen_spectral_draft", apply);
    numeric(&f.s, &f.auto, 0.45, 0.55, -0.25, 0.28);
}

#[test]
fn paired_residual_validation_keeps_independently_well_conditioned_families_with_extreme_scale_difference(
) {
    let mut s = Session::default();
    s.add_dataset(data("Complete four-source authority"))
        .unwrap();
    let donor = s.active_id.clone().unwrap();
    call(&mut s, "compensate", local(0.2, 0.3, 0.11, 0.13));
    s.add_dataset(data("Extreme scale recipient")).unwrap();
    let recipient = s.active_id.clone().unwrap();
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Independent family conditioning","paired":true,"detectors":DETECTORS,"sources":NAMES.map(|name|json!({"source_name":name,"donor_id":donor,"role":"dye"})),"members":[{"sample_id":donor,"own_sources":NAMES},{"sample_id":recipient,"own_sources":[]}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]}}),
    );
    let group = s.spectral_specimens[0].id.clone();
    let opened = call(&mut s, "open_specimen_spectral_draft", json!({"id":group}));
    let matrix = json!([
        [1., 0., 1e20, 0.],
        [0., 1., 0., 0.],
        [1e20, 0., 1., 0.],
        [0., 0., 0., 1.]
    ]);
    let payload = json!({"specimen_id":group,"base":opened["base"],"operations":[{"kind":"residual","source_names":NAMES,"matrix":matrix},{"kind":"clear","family":"area"}]});
    let before = snapshot(&s);
    let preview = call(&mut s, "preview_specimen_spectral_draft", payload.clone());
    assert_eq!(snapshot(&s), before);
    assert_eq!(preview["matrix"], matrix);
    call(&mut s, "apply_specimen_spectral_draft", payload);
    assert_eq!(model(&s, &recipient)["residual_matrix"], matrix);
    for (e, [h0, a0, h1, a1]) in [[31., 47., 19., 13.], [-15., -12., 6., 15.]]
        .into_iter()
        .enumerate()
    {
        let ha = ((h0 - 0.12 * h1) / 0.976) as f32 as f64;
        let hb = ((h1 - 0.2 * h0) / 0.976) as f32 as f64;
        let aa = ((a0 - 0.18 * a1) / 0.946) as f32 as f64;
        let ab = ((a1 - 0.3 * a0) / 0.946) as f32 as f64;
        let expected = [
            (ha - 1e20 * hb) / (1. - 1e40),
            aa,
            (hb - 1e20 * ha) / (1. - 1e40),
            ab,
        ];
        for (i, want) in expected.into_iter().enumerate() {
            let actual = sample(&s, &recipient).data().columns[4 + i][e] as f64;
            assert!(
                (actual - want).abs() < 2e-5 * want.abs().max(1e-30),
                "{i}: {actual} != {want}"
            );
        }
    }
    assert_eq!(
        bits(&s),
        serde_json::from_value::<Vec<Vec<Vec<u32>>>>(before["raw"].clone()).unwrap()
    );
    let saved = reopen(&s);
    assert_eq!(model(&saved, &recipient)["residual_matrix"], matrix);
}
