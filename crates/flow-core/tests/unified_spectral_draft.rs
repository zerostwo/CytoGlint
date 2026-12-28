//! Independent ordered-dialog transaction and numerical checks.
use flow_core::{
    model::{Channel, Dataset},
    session::{Sample, Session},
};
use serde_json::{json, Value};
fn channel(n: &str) -> Channel {
    Channel {
        name: n.into(),
        label: n.into(),
        range: 10000.,
    }
}
fn data(name: &str) -> Dataset {
    Dataset {
        name: name.into(),
        channels: ["D0-H", "D0-A", "D1-H", "D1-A"].map(channel).to_vec(),
        columns: vec![
            vec![30., -15., -0.0],
            vec![40., -12., 0.],
            vec![20., 6., 0.],
            vec![10., 15., -0.0],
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
fn palette(s: &Session, id: &str) -> Value {
    serde_json::to_value(sample(s, id).compensation_palette.as_ref().unwrap()).unwrap()
}
fn bits(s: &Session, id: &str) -> Vec<Vec<u32>> {
    sample(s, id)
        .original
        .columns
        .iter()
        .map(|c| c.iter().map(|v| v.to_bits()).collect())
        .collect()
}
fn reopen(s: &Session) -> Session {
    let mut n = Session::default();
    n.import_project(&s.export_project().unwrap()).unwrap();
    n
}
fn frozen() -> (Session, String, String) {
    let mut s = Session::default();
    s.add_dataset(data("donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(
        &mut s,
        "compensate",
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.1],[0.2,1.],[0.,0.],[0.,0.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A"),channel("B")],"residual_matrix":[[1.,0.11],[0.19,1.]]}),
    );
    let libraries=[("cells","Cells","AF-cells",vec![0.,0.,1.,0.]),("beads","Beads","AF-beads",vec![0.,0.,0.,1.])].map(|(id,title,n,v)|json!({"setup_id":id,"entry":{"id":id,"revision":1,"title":title,"role":"unstained","material":id,"detectors":["D0-H","D0-A","D1-H","D1-A"],"spectra":[{"source":channel(n),"values":v,"normalization":"peak"}],"background":[0.,0.,0.,0.]}}));
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Frozen Clear","detectors":["D0-H","D0-A","D1-H","D1-A"],"sources":[{"source_name":"A","donor_id":donor,"role":"dye"},{"source_name":"B","donor_id":donor,"role":"dye"},{"source_name":"AF-cells","selection":{"kind":"library","setup_id":"cells"},"role":"af","unstained_owner":{"kind":"library","setup_id":"cells"}},{"source_name":"AF-beads","selection":{"kind":"library","setup_id":"beads"},"role":"af","unstained_owner":{"kind":"library","setup_id":"beads"}}],"members":[{"sample_id":donor,"own_sources":["A","B"],"background_policy":"explicit","active_unstained_owner":{"kind":"library","setup_id":"cells"}}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]},"local_library":libraries}),
    );
    s.add_dataset(data("copied")).unwrap();
    let target = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[target],"mode":"copy","scope":"all"}),
    );
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let t = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|x| x["id"] == target)
        .unwrap();
    let full = json!([
        [1., 0.11, 0.03, 0.04],
        [0.19, 1., 0.05, 0.06],
        [0.07, 0.08, 1., 0.09],
        [0.12, 0.13, 0.14, 1.]
    ]);
    t["compensation_palette"]["frozen"]["residual_matrix"] = full.clone();
    t["compensation_state"]["residual_matrix"] =
        json!([[1., 0.11, 0.03], [0.19, 1., 0.05], [0.07, 0.08, 1.]]);
    let mut rebuilt = Session::default();
    rebuilt.import_project(&project.to_string()).unwrap();
    (rebuilt, target, donor)
}

fn fixture() -> (Session, String, String) {
    let (s, id, donor) = frozen();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let target = project["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|v| v["id"] == id)
        .unwrap();
    let frozen = &mut target["compensation_palette"]["frozen"];
    let a = frozen["sources"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|v| v["name"] == "A")
        .unwrap();
    a["options"].as_array_mut().unwrap().extend([
        json!({"id":"test-alternative","title":"Alternative A","origin":{"kind":"library","setup_id":"alternative-a"},"source":channel("A"),"values":[1.,0.5,0.,0.],"normalization_index":0,"unavailable_reason":null,"provenance":{}}),
        json!({"id":"test-empty","title":"Successfully empty A","origin":{"kind":"library","setup_id":"empty-a"},"source":null,"values":null,"normalization_index":null,"unavailable_reason":null,"provenance":{}})
    ]);
    for bg in frozen["backgrounds"].as_array_mut().unwrap() {
        bg["families"][0]["values"] = json!([1., 2., 3., 4.]);
    }
    let mut result = Session::default();
    result.import_project(&project.to_string()).unwrap();
    (result, id, donor)
}
fn base(s: &Session, id: &str) -> Value {
    json!({"model":model(s,id),"palette":palette(s,id),"acquisition_calibration":sample(s,id).acquisition_calibration})
}
fn refs(owner: Option<&str>, disabled: &[&str], option: Option<&str>) -> Value {
    json!({"kind":"references","active_owner":owner,"disabled_sources":disabled,"selections":option.map(|id|vec![json!({"source_name":"A","option_id":id})]).unwrap_or_default()})
}
fn payload(s: &Session, id: &str, ops: Value) -> Value {
    json!({"sample_id":id,"base":base(s,id),"operations":ops})
}
fn latent(p: &Value, row: usize, col: usize) -> f64 {
    p["frozen"]["residual_matrix"][row][col].as_f64().unwrap()
}
fn close(a: f32, b: f64) {
    assert!((a as f64 - b).abs() < 3e-5, "actual {a}, expected {b}");
}
fn clear() -> Value {
    json!({"kind":"clear","family":"other"})
}
fn snapshot(s: &Session) -> Value {
    json!({"session":serde_json::to_value(s).unwrap(),"history":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future),"raw_bits":s.samples.iter().map(|x|bits(s,&x.id)).collect::<Vec<_>>()})
}

#[test]
fn preview_is_pure_and_apply_commits_reference_owner_clear_and_residual_in_one_undo() {
    let (mut s, id, donor) = fixture();
    call(&mut s, "select_sample", json!({"id":donor}));
    let raw = bits(&s, &id);
    let before = snapshot(&s);
    let old_model = model(&s, &id);
    let old_palette = palette(&s, &id);
    let donor_before = serde_json::to_value(sample(&s, &donor)).unwrap();
    let request = payload(
        &s,
        &id,
        json!([
            refs(Some("Beads"),&["AF-beads"],Some("test-alternative")),
            clear(),
            {"kind":"residual","source_names":["A","B"],"matrix":[[1.,-0.13],[0.27,1.]]}
        ]),
    );
    let preview = call(&mut s, "preview_spectral_draft", request.clone());
    assert_eq!(snapshot(&s), before);
    assert_eq!(
        preview["residual_edit_sources"],
        json!(["A", "B", "AF-beads"])
    );
    assert_eq!(
        preview["model"]["matrix"],
        json!([[1., 0.1], [0.5, 1.], [0., 0.], [0., 0.]])
    );
    assert_eq!(
        preview["model"]["residual_matrix"],
        json!([[1., -0.13], [0.27, 1.]])
    );
    assert_eq!(
        preview["model"]["spectral_background"]["detector_values"],
        json!([1., 2., 3., 4.])
    );
    let history = s.compensation_history.len();
    call(&mut s, "apply_spectral_draft", request);
    assert_eq!(s.compensation_history.len(), history + 1);
    assert_eq!(model(&s, &id), preview["model"]);
    assert_eq!(palette(&s, &id), preview["palette"]);
    assert_eq!(s.active_id.as_deref(), Some(donor.as_str()));
    assert_eq!(
        serde_json::to_value(sample(&s, &donor)).unwrap(),
        donor_before
    );
    for (e, [y0, y1]) in [[30., 40.], [-15., -12.]].into_iter().enumerate() {
        let a = (((y0 - 1.) - 0.1 * (y1 - 2.)) / 0.95 + 1.) as f32 as f64;
        let b = (((y1 - 2.) - 0.5 * (y0 - 1.)) / 0.95 + 2.) as f32 as f64;
        close(
            sample(&s, &id).data().columns[4][e],
            (a + 0.13 * b) / (1. + 0.13 * 0.27),
        );
        close(
            sample(&s, &id).data().columns[5][e],
            (b - 0.27 * a) / (1. + 0.13 * 0.27),
        );
    }
    assert_eq!(bits(&s, &id), raw);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(model(&s, &id), old_model);
    assert_eq!(palette(&s, &id), old_palette);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(model(&s, &id), preview["model"]);
    assert_eq!(palette(&s, &id), preview["palette"]);
    let reopened = reopen(&s);
    assert_eq!(model(&reopened, &id), preview["model"]);
    assert_eq!(palette(&reopened, &id), preview["palette"]);
    assert_eq!(bits(&reopened, &id), raw);
}

#[test]
fn clear_before_owner_switch_clears_old_owner_columns_and_keeps_new_owner_coefficients() {
    let (mut s, id, _) = fixture();
    let prior = palette(&s, &id);
    let request = payload(
        &s,
        &id,
        json!([clear(), refs(Some("Beads"), &[], Some("test-alternative"))]),
    );
    let preview = call(&mut s, "preview_spectral_draft", request.clone());
    assert_eq!(
        preview["residual_edit_sources"],
        json!(["A", "B", "AF-beads"])
    );
    let p = &preview["palette"];
    for row in 0..4 {
        for col in 0..4 {
            assert_eq!(
                latent(p, row, col),
                if col < 3 {
                    if row == col {
                        1.
                    } else {
                        0.
                    }
                } else {
                    latent(&prior, row, col)
                }
            );
        }
    }
    assert_eq!(
        preview["model"]["residual_matrix"],
        json!([[1., 0., 0.04], [0., 1., 0.06], [0., 0., 1.]])
    );
    call(&mut s, "apply_spectral_draft", request);
    for (e, [y0, y1, af]) in [[30., 40., 10.], [-15., -12., 15.]].into_iter().enumerate() {
        let a = ((y0 - 0.1 * y1) / 0.95) as f32 as f64;
        let b = ((y1 - 0.5 * y0) / 0.95) as f32 as f64;
        close(sample(&s, &id).data().columns[4][e], a - 0.04 * af);
        close(sample(&s, &id).data().columns[5][e], b - 0.06 * af);
        close(sample(&s, &id).data().columns[6][e], af);
    }
}

#[test]
fn empty_reference_then_restore_discards_axes_but_disable_then_restore_preserves_them() {
    for empty in [false, true] {
        let (mut s, id, _) = fixture();
        let before = palette(&s, &id);
        let original = before["frozen"]["selected"]["A"].as_str().unwrap();
        let first = if empty {
            refs(Some("Cells"), &[], Some("test-empty"))
        } else {
            refs(Some("Cells"), &["A"], None)
        };
        let request = payload(
            &s,
            &id,
            json!([first, refs(Some("Cells"), &[], Some(original))]),
        );
        let preview = call(&mut s, "preview_spectral_draft", request.clone());
        for row in 0..4 {
            for col in 0..4 {
                let expected = if empty && (row == 0 || col == 0) {
                    if row == col {
                        1.
                    } else {
                        0.
                    }
                } else {
                    latent(&before, row, col)
                };
                assert_eq!(latent(&preview["palette"], row, col), expected);
            }
        }
        call(&mut s, "apply_spectral_draft", request);
        assert_eq!(palette(&s, &id), preview["palette"]);
    }
}

#[test]
fn invalid_later_operation_never_commits_prior_valid_steps() {
    for last in [
        json!({"kind":"references","active_owner":"Missing","disabled_sources":[],"selections":[]}),
        json!({"kind":"residual","source_names":["B","A","AF-cells"],"matrix":[[1.,0.,0.],[0.,1.,0.],[0.,0.,1.]]}),
        json!({"kind":"residual","source_names":["A","B","AF-cells"],"matrix":[[1.,1.,0.],[1.,1.,0.],[0.,0.,1.]]}),
        json!({"kind":"clear","family":"height"}),
    ] {
        let (mut s, id, _) = fixture();
        let request = payload(
            &s,
            &id,
            json!([
                refs(Some("Cells"), &[], Some("test-alternative")),
                clear(),
                last
            ]),
        );
        let before = snapshot(&s);
        assert!(s
            .dispatch("preview_spectral_draft", request.clone())
            .is_err());
        assert_eq!(snapshot(&s), before);
        assert!(s.dispatch("apply_spectral_draft", request).is_err());
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn stale_baseline_rejects_after_model_or_palette_change_and_empty_apply_has_no_history() {
    for palette_change in [false, true] {
        let (mut s, id, _) = fixture();
        let request = payload(&s, &id, json!([clear()]));
        if palette_change {
            call(
                &mut s,
                "apply_copied_references",
                json!({"sample_id":id,"active_owner":"Beads","disabled_sources":[],"selections":[]}),
            );
        } else {
            let mut m = model(&s, &id);
            m["residual_matrix"][1][0] = json!(-0.31);
            call(&mut s, "compensate", m);
        }
        let before = snapshot(&s);
        assert!(s
            .dispatch("preview_spectral_draft", request.clone())
            .is_err());
        assert!(s.dispatch("apply_spectral_draft", request).is_err());
        assert_eq!(snapshot(&s), before);
        let empty = payload(&s, &id, json!([]));
        let preview = call(&mut s, "preview_spectral_draft", empty.clone());
        assert_eq!(preview["model"], model(&s, &id));
        assert!(s.dispatch("apply_spectral_draft", empty).is_err());
        assert_eq!(snapshot(&s), before);
    }
}

#[test]
fn full_residual_reset_is_a_pure_draft_then_one_undoable_hidden_matrix_reset() {
    let (mut s, id, _) = fixture();
    let before = snapshot(&s);
    let old = palette(&s, &id);
    let request = payload(&s, &id, json!([{"kind":"reset_residual"}]));
    let preview = call(&mut s, "preview_spectral_draft", request.clone());
    assert_eq!(snapshot(&s), before);
    for row in 0..4 {
        for col in 0..4 {
            assert_eq!(
                latent(&preview["palette"], row, col),
                if row == col { 1. } else { 0. }
            );
        }
    }
    let mut previous_metadata = old.clone();
    let mut next_metadata = preview["palette"].clone();
    previous_metadata["frozen"]
        .as_object_mut()
        .unwrap()
        .remove("residual_matrix");
    next_metadata["frozen"]
        .as_object_mut()
        .unwrap()
        .remove("residual_matrix");
    assert_eq!(previous_metadata, next_metadata);
    let count = s.compensation_history.len();
    call(&mut s, "apply_spectral_draft", request);
    assert_eq!(s.compensation_history.len(), count + 1);
    assert_eq!(palette(&s, &id), preview["palette"]);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(palette(&s, &id), old);
}
fn paired_model() -> Value {
    json!({"channels":[0,1,2,3],"matrix":[[1.,0.,0.2,0.],[0.,1.,0.,0.1],[0.3,0.,1.,0.],[0.,0.4,0.,1.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A-H"),channel("A-A"),channel("B-H"),channel("B-A")],"spectral_bases":[{"basis":"height","detector_indices":[0,2],"source_indices":[0,2]},{"basis":"area","detector_indices":[1,3],"source_indices":[1,3]}],"residual_matrix":[[1.,0.,-0.12,0.],[0.,1.,0.,0.17],[0.23,0.,1.,0.],[0.,-0.19,0.,1.]]})
}

#[test]
fn paired_reference_choice_and_height_clear_preserve_area_residuals_in_one_draft() {
    let mut s = Session::default();
    s.add_dataset(data("paired donor")).unwrap();
    let donor = s.active_id.clone().unwrap();
    call(&mut s, "compensate", paired_model());
    let outputs = ["A-H", "A-A", "B-H", "B-A"];
    call(
        &mut s,
        "configure_spectral_specimen",
        json!({"name":"Paired dialog","paired":true,"detectors":["D0-H","D0-A","D1-H","D1-A"],"sources":outputs.map(|n|json!({"source_name":n,"donor_id":donor,"role":"dye"})),"members":[{"sample_id":donor,"own_sources":outputs}],"solver":{"method":"wls","weights":[1.,2.,3.,4.]}}),
    );
    s.add_dataset(data("paired target")).unwrap();
    let id = s.active_id.clone().unwrap();
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":donor,"target_ids":[id],"mode":"copy","scope":"all"}),
    );
    let mut p: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    let t = p["session"]["samples"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|x| x["id"] == id)
        .unwrap();
    for source in t["compensation_palette"]["frozen"]["sources"]
        .as_array_mut()
        .unwrap()
    {
        let name = source["name"].as_str().unwrap().to_owned();
        if name == "A-H" || name == "A-A" {
            let height = name == "A-H";
            source["options"].as_array_mut().unwrap().push(json!({"id":"paired-alternative","title":"Paired A alternative","origin":{"kind":"library","setup_id":"paired-alternative"},"source":channel(&name),"values":if height{vec![1.,0.,0.5,0.]}else{vec![0.,1.,0.,0.6]},"normalization_index":if height{0}else{1},"unavailable_reason":null,"provenance":{}}));
        }
    }
    s = Session::default();
    s.import_project(&p.to_string()).unwrap();
    let before = snapshot(&s);
    let request = payload(
        &s,
        &id,
        json!([
            {"kind":"references","active_owner":null,"disabled_sources":[],"selections":[{"source_name":"A-H","option_id":"paired-alternative"}]},
            {"kind":"clear","family":"height"}
        ]),
    );
    let preview = call(&mut s, "preview_spectral_draft", request.clone());
    assert_eq!(snapshot(&s), before);
    assert_eq!(
        preview["palette"]["frozen"]["selected"]["A-A"],
        json!("paired-alternative")
    );
    assert_eq!(
        preview["model"]["matrix"],
        json!([
            [1., 0., 0.2, 0.],
            [0., 1., 0., 0.1],
            [0.5, 0., 1., 0.],
            [0., 0.6, 0., 1.]
        ])
    );
    assert_eq!(
        preview["model"]["residual_matrix"],
        json!([
            [1., 0., 0., 0.],
            [0., 1., 0., 0.17],
            [0., 0., 1., 0.],
            [0., -0.19, 0., 1.]
        ])
    );
    call(&mut s, "apply_spectral_draft", request);
    for (e, [h0, a0, h1, a1]) in [[30., 40., 20., 10.], [-15., -12., 6., 15.]]
        .into_iter()
        .enumerate()
    {
        let ha = ((h0 - 0.2 * h1) / 0.9) as f32 as f64;
        let hb = ((h1 - 0.5 * h0) / 0.9) as f32 as f64;
        let aa = ((a0 - 0.1 * a1) / 0.94) as f32 as f64;
        let ab = ((a1 - 0.6 * a0) / 0.94) as f32 as f64;
        let d = sample(&s, &id).data();
        close(d.columns[4][e], ha);
        close(d.columns[6][e], hb);
        close(d.columns[5][e], (aa - 0.17 * ab) / (1. + 0.17 * 0.19));
        close(d.columns[7][e], (ab + 0.19 * aa) / (1. + 0.17 * 0.19));
    }
}

#[test]
fn stale_acquisition_only_and_oversized_or_nonfrozen_requests_reject_atomically() {
    let (mut s, id, donor) = fixture();
    let old = payload(&s, &id, json!([clear()]));
    let calibration = json!({"instrument_type":"test-instrument","laser_powers":{"blue":10.},"gain_mode":"linear","gains":{"D0-H":100.,"D0-A":100.,"D1-H":100.,"D1-A":100.}});
    s.samples
        .iter_mut()
        .find(|x| x.id == id)
        .unwrap()
        .acquisition_calibration = Some(serde_json::from_value(calibration).unwrap());
    assert_eq!(base(&s, &id)["model"], old["base"]["model"]);
    assert_eq!(base(&s, &id)["palette"], old["base"]["palette"]);
    let before = snapshot(&s);
    assert!(s.dispatch("apply_spectral_draft", old).is_err());
    assert_eq!(snapshot(&s), before);
    let huge = payload(&s, &id, json!(vec![json!({"kind":"reset_residual"}); 513]));
    for command in ["preview_spectral_draft", "apply_spectral_draft"] {
        assert!(s.dispatch(command, huge.clone()).is_err());
        assert_eq!(snapshot(&s), before);
    }
    let mut live = payload(&s, &id, json!([clear()]));
    live["sample_id"] = json!(donor);
    assert_eq!(
        s.dispatch("apply_spectral_draft", live).unwrap_err(),
        "Spectral drafts require independent frozen references"
    );
    assert_eq!(snapshot(&s), before);
}
