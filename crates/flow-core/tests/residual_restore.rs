//! Restore has an owner-specific baseline and source-column scope.
mod copied {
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
    fn snapshot(s: &Session) -> Value {
        json!({"session":serde_json::to_value(s).unwrap(),"history":format!("{:?}",s.compensation_history),"future":format!("{:?}",s.compensation_future),"raw_bits":s.samples.iter().map(|x|bits(s,&x.id)).collect::<Vec<_>>()})
    }

    fn restore(family: &str) -> Value {
        json!({"kind":"restore","family":family})
    }
    #[test]
    fn restore_includes_library_disabled_and_inactive_axes_without_reverting_source_or_owner() {
        let (mut s, id, donor) = fixture();
        let before = snapshot(&s);
        let old_palette = palette(&s, &id);
        let old_model = model(&s, &id);
        let donor_before = serde_json::to_value(sample(&s, &donor)).unwrap();
        let p = payload(
            &s,
            &id,
            json!([refs(Some("Beads"),&["B"],Some("test-alternative")),{"kind":"reset_residual"},restore("other")]),
        );
        let preview = call(&mut s, "preview_spectral_draft", p.clone());
        assert_eq!(snapshot(&s), before);
        assert_eq!(preview["palette"]["active_owner"], json!("Beads"));
        assert_eq!(preview["palette"]["disabled_sources"], json!(["B"]));
        assert_eq!(
            preview["palette"]["frozen"]["selected"]["A"],
            json!("test-alternative")
        );
        assert_eq!(
            preview["palette"]["frozen"]["residual_matrix"],
            old_palette["frozen"]["residual_matrix"]
        );
        assert_eq!(
            preview["model"]["residual_matrix"],
            json!([[1., 0.04], [0.12, 1.]])
        );
        let history = s.compensation_history.len();
        call(&mut s, "apply_spectral_draft", p);
        assert_eq!(s.compensation_history.len(), history + 1);
        assert_eq!(
            serde_json::to_value(sample(&s, &donor)).unwrap(),
            donor_before
        );
        for (e, [x, y, af]) in [[30., 40., 10.], [-15., -12., 15.]].into_iter().enumerate() {
            let a = ((x + y) / 1.5) as f32 as f64;
            close(
                sample(&s, &id).data().columns[4][e],
                (a - 0.04 * af) / (1. - 0.04 * 0.12),
            );
            close(
                sample(&s, &id).data().columns[5][e],
                (af - 0.12 * a) / (1. - 0.04 * 0.12),
            );
        }
        assert_eq!(
            bits(&s, &id),
            serde_json::from_value::<Vec<Vec<Vec<u32>>>>(before["raw_bits"].clone())
                .unwrap()
                .last()
                .unwrap()
                .clone()
        );
        call(&mut s, "undo_compensation", json!({}));
        assert_eq!(model(&s, &id), old_model);
        assert_eq!(palette(&s, &id), old_palette);
        call(&mut s, "redo_compensation", json!({}));
        let saved = reopen(&s);
        assert_eq!(palette(&saved, &id), preview["palette"]);
        assert_eq!(
            sample(&saved, &id).data().columns,
            sample(&s, &id).data().columns
        );
    }
    #[test]
    fn ordinary_empty_roundtrip_keeps_opening_baseline_but_restore_never_resurrects_absent_axis() {
        let (mut s, id, _) = fixture();
        let before = snapshot(&s);
        let opening = palette(&s, &id);
        let selected = opening["frozen"]["selected"]["A"].as_str().unwrap();
        let absent = payload(
            &s,
            &id,
            json!([
                refs(Some("Cells"), &[], Some("test-empty")),
                restore("other")
            ]),
        );
        let p = call(&mut s, "preview_spectral_draft", absent);
        assert_eq!(snapshot(&s), before);
        for i in 0..4 {
            assert_eq!(latent(&p["palette"], 0, i), if i == 0 { 1. } else { 0. });
            assert_eq!(latent(&p["palette"], i, 0), if i == 0 { 1. } else { 0. });
        }
        let ops = json!([
            refs(Some("Cells"), &[], Some("test-empty")),
            refs(Some("Cells"), &[], Some(selected)),
            restore("other")
        ]);
        let request = payload(&s, &id, ops);
        let restored = call(&mut s, "preview_spectral_draft", request.clone());
        assert_eq!(
            restored["palette"]["frozen"]["residual_matrix"],
            opening["frozen"]["residual_matrix"]
        );
        assert_eq!(snapshot(&s), before);
        call(&mut s, "apply_spectral_draft", request);
        assert_eq!(
            palette(&s, &id)["frozen"]["residual_matrix"],
            opening["frozen"]["residual_matrix"]
        );
    }
    #[test]
    fn a_manual_edit_after_restore_wins_without_changing_hidden_restored_values() {
        let (mut s, id, _) = fixture();
        let opening = palette(&s, &id);
        let p = payload(
            &s,
            &id,
            json!([{"kind":"reset_residual"},restore("other"),{"kind":"residual","source_names":["A","B","AF-cells"],"matrix":[[1.,0.11,0.03],[-0.24,1.,0.05],[0.07,0.08,1.]]}]),
        );
        let v = call(&mut s, "preview_spectral_draft", p.clone());
        assert_eq!(latent(&v["palette"], 1, 0), -0.24);
        for i in 0..4 {
            assert_eq!(latent(&v["palette"], 3, i), latent(&opening, 3, i));
            assert_eq!(latent(&v["palette"], i, 3), latent(&opening, i, 3));
        }
        call(&mut s, "apply_spectral_draft", p);
        assert_eq!(palette(&s, &id), v["palette"]);
    }
    #[test]
    fn restore_that_makes_the_enabled_submatrix_singular_rejects_atomically() {
        let (s, id, _) = fixture();
        let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        let t = project["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|x| x["id"] == id)
            .unwrap();
        t["compensation_state"]["residual_matrix"] =
            json!([[1., 1., 0.1], [1., 1., 0.2], [0.3, 0.4, 1.]]);
        t["compensation_palette"]["frozen"]["residual_matrix"] = json!([
            [1., 1., 0.1, 0.04],
            [1., 1., 0.2, 0.06],
            [0.3, 0.4, 1., 0.09],
            [0.12, 0.13, 0.14, 1.]
        ]);
        let mut s = Session::default();
        s.import_project(&project.to_string()).unwrap();
        let before = snapshot(&s);
        let valid = payload(
            &s,
            &id,
            json!([{"kind":"reset_residual"},refs(Some("Cells"),&["AF-cells"],None)]),
        );
        assert!(s.dispatch("preview_spectral_draft", valid).is_ok());
        assert_eq!(snapshot(&s), before);
        let p = payload(
            &s,
            &id,
            json!([{"kind":"reset_residual"},refs(Some("Cells"),&["AF-cells"],None),restore("other")]),
        );
        assert!(s.dispatch("preview_spectral_draft", p.clone()).is_err());
        assert!(s.dispatch("apply_spectral_draft", p).is_err());
        assert_eq!(snapshot(&s), before);
    }
    fn paired_model() -> Value {
        json!({"channels":[0,1,2,3],"matrix":[[1.,0.,0.2,0.],[0.,1.,0.,0.1],[0.3,0.,1.,0.],[0.,0.4,0.,1.]],"method":"wls","weights":[1.,2.,3.,4.],"source_channels":[channel("A-H"),channel("A-A"),channel("B-H"),channel("B-A")],"spectral_bases":[{"basis":"height","detector_indices":[0,2],"source_indices":[0,2]},{"basis":"area","detector_indices":[1,3],"source_indices":[1,3]}],"residual_matrix":[[1.,0.,-0.12,0.],[0.,1.,0.,0.17],[0.23,0.,1.,0.],[0.,-0.19,0.,1.]]})
    }

    fn paired_fixture() -> (Session, String) {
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
        (s, id)
    }

    #[test]
    fn ordinary_height_restore_keeps_alternate_reference_and_area_identity() {
        let (mut s, id) = paired_fixture();
        let before = snapshot(&s);
        let p = payload(
            &s,
            &id,
            json!([{"kind":"references","active_owner":null,"disabled_sources":[],"selections":[{"source_name":"A-H","option_id":"paired-alternative"}]},{"kind":"reset_residual"},restore("height")]),
        );
        let v = call(&mut s, "preview_spectral_draft", p.clone());
        assert_eq!(snapshot(&s), before);
        assert_eq!(v["model"]["matrix"][2][0], json!(0.5));
        assert_eq!(v["model"]["matrix"][3][1], json!(0.6));
        assert_eq!(
            v["model"]["residual_matrix"],
            json!([
                [1., 0., -0.12, 0.],
                [0., 1., 0., 0.],
                [0.23, 0., 1., 0.],
                [0., 0., 0., 1.]
            ])
        );
        call(&mut s, "apply_spectral_draft", p);
        for (e, [h0, a0, h1, a1]) in [[30., 40., 20., 10.], [-15., -12., 6., 15.]]
            .into_iter()
            .enumerate()
        {
            let ha = ((h0 - 0.2 * h1) / 0.9) as f32 as f64;
            let hb = ((h1 - 0.5 * h0) / 0.9) as f32 as f64;
            let aa = ((a0 - 0.1 * a1) / 0.94) as f32 as f64;
            let ab = ((a1 - 0.6 * a0) / 0.94) as f32 as f64;
            let d = sample(&s, &id).data();
            close(d.columns[4][e], (ha + 0.12 * hb) / (1. + 0.12 * 0.23));
            close(d.columns[6][e], (hb - 0.23 * ha) / (1. + 0.12 * 0.23));
            close(d.columns[5][e], aa);
            close(d.columns[7][e], ab);
        }
    }

    #[test]
    fn entirely_empty_restore_family_rejects_without_committing_prior_operations() {
        let (s, id, _) = fixture();
        let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
        let t = project["session"]["samples"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|x| x["id"] == id)
            .unwrap();
        let mut choices = vec![];
        for source in t["compensation_palette"]["frozen"]["sources"]
            .as_array_mut()
            .unwrap()
        {
            let name = source["name"].as_str().unwrap().to_owned();
            let option = format!("empty-{name}");
            source["options"].as_array_mut().unwrap().push(json!({"id":option,"title":"Empty fitted source","origin":{"kind":"library","setup_id":option},"source":null,"values":null,"normalization_index":null,"unavailable_reason":null,"provenance":{}}));
            choices.push(json!({"source_name":name,"option_id":option}));
        }
        let mut s = Session::default();
        s.import_project(&project.to_string()).unwrap();
        let before = snapshot(&s);
        let empty = json!({"kind":"references","active_owner":"Cells","disabled_sources":[],"selections":choices});
        let valid = payload(&s, &id, json!([empty]));
        let v = call(&mut s, "preview_spectral_draft", valid);
        assert_eq!(v["model"]["source_channels"], json!([]));
        assert_eq!(snapshot(&s), before);
        let invalid = payload(&s, &id, json!([empty, restore("other")]));
        assert!(s
            .dispatch("preview_spectral_draft", invalid.clone())
            .is_err());
        assert!(s.dispatch("apply_spectral_draft", invalid).is_err());
        assert_eq!(snapshot(&s), before);
    }
}

mod aggregate {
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

    fn restore(family: &str) -> Value {
        json!({"kind":"restore","family":family})
    }
    #[test]
    fn alternate_control_rebases_restore_columns_and_preserves_the_other_family_edits() {
        let mut f = fixture();
        let opened = open(&mut f);
        let before = snapshot(&f.s);
        let old_group = f.s.spectral_specimens.clone();
        let old_auto = model(&f.s, &f.auto);
        let old_manual = model(&f.s, &f.manual);
        let old_copy = serde_json::to_value(sample(&f.s, &f.copy)).unwrap();
        let p = request(
            &f,
            &opened,
            json!([
                select_control(&f.a[1]),
                residual(r(-0.25, 0.28)),
                restore("height")
            ]),
        );
        let preview = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(snapshot(&f.s), before);
        assert_eq!(preview["matrix"], r(0.21, 0.28));
        assert_eq!(
            sources(&preview)[0]["selection"]["sample_id"],
            json!(f.a[1])
        );
        let n = f.s.compensation_history.len();
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        assert_eq!(f.s.compensation_history.len(), n + 1);
        numeric(&f.s, &f.auto, 0.45, 0.55, 0.21, 0.28);
        assert_eq!(model(&f.s, &f.manual), old_manual);
        assert_eq!(
            serde_json::to_value(sample(&f.s, &f.copy)).unwrap(),
            old_copy
        );
        call(&mut f.s, "undo_compensation", json!({}));
        assert_eq!(f.s.spectral_specimens, old_group);
        assert_eq!(model(&f.s, &f.auto), old_auto);
        call(&mut f.s, "redo_compensation", json!({}));
        let saved = reopen(&f.s);
        numeric(&saved, &f.auto, 0.45, 0.55, 0.21, 0.28);
    }
    #[test]
    fn control_roundtrip_reloads_saved_baseline_and_later_manual_overrides_restore() {
        let mut f = fixture();
        let o = open(&mut f);
        let before = snapshot(&f.s);
        let p = request(
            &f,
            &o,
            json!([select_control(&f.a[1]),residual(r(-0.41,-0.43)),select_control(&f.a[0]),{"kind":"clear","family":"height"},restore("height"),residual(r(-0.24,0.13))]),
        );
        let preview = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(preview["matrix"], r(-0.24, 0.13));
        assert_eq!(snapshot(&f.s), before);
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        numeric(&f.s, &f.auto, 0.2, 0.3, -0.24, 0.13);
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
    fn library_sources_are_excluded_while_control_restore_keeps_incoming_library_receiver_values() {
        let mut f = library_fixture();
        let o = open(&mut f);
        let before = snapshot(&f.s);
        let select = json!({"kind":"select","source_name":"A","selection":{"kind":"library","setup_id":"A-library"}});
        let p = request(
            &f,
            &o,
            json!([select,{"kind":"clear","family":"other"},restore("other")]),
        );
        let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(snapshot(&f.s), before);
        assert_eq!(v["matrix"], json!([[1., -0.07], [0., 1.]]));
        assert_eq!(sources(&v)[0]["selection"]["setup_id"], json!("A-library"));
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        unpaired_numeric(&f, 0.55, 0.);
        let o = open(&mut f);
        let p = request(
            &f,
            &o,
            json!([{"kind":"select","source_name":"A","selection":{"kind":"control","sample_id":f.a[0]}},{"kind":"clear","family":"other"},restore("other")]),
        );
        let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(v["matrix"], json!([[1., -0.07], [0.11, 1.]]));
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        unpaired_numeric(&f, 0.2, 0.11);
    }
    fn multiowned() -> Fixture {
        let mut f = fixture();
        let mut cfg = serde_json::to_value(&f.s.spectral_specimens[0].config).unwrap();
        cfg["id"] = json!(f.group);
        cfg["members"][0]["own_sources"] = json!(NAMES);
        cfg["members"][0]["overrides"] = json!([]);
        call(&mut f.s, "configure_spectral_specimen", cfg);
        call(&mut f.s, "select_sample", json!({"id":f.a[1]}));
        call(
            &mut f.s,
            "quick_compensate",
            json!({"source":6,"target":4,"percent":-37}),
        );
        call(
            &mut f.s,
            "quick_compensate",
            json!({"source":7,"target":5,"percent":-39}),
        );
        f
    }
    #[test]
    fn selecting_multiowned_control_rebases_its_other_owned_control_columns_then_restores_by_family(
    ) {
        let mut f = multiowned();
        let o = open(&mut f);
        assert_eq!(o["matrix"], r(0.11, 0.13));
        let before = snapshot(&f.s);
        let changed = json!([
            [1., 0., 0.47, 0.],
            [0., 1., 0., 0.49],
            [0.41, 0., 1., 0.],
            [0., 0.43, 0., 1.]
        ]);
        let p = request(
            &f,
            &o,
            json!([
                select_control(&f.a[1]),
                residual(changed),
                restore("height")
            ]),
        );
        let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(snapshot(&f.s), before);
        let expected = json!([
            [1., 0., -0.37, 0.],
            [0., 1., 0., 0.49],
            [0.21, 0., 1., 0.],
            [0., 0.43, 0., 1.]
        ]);
        assert_eq!(v["matrix"], expected);
        assert_eq!(sources(&v)[2]["selection"]["sample_id"], json!(f.b));
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        assert_eq!(model(&f.s, &f.auto)["residual_matrix"], expected);
        assert_eq!(
            sample(&f.s, &f.b)
                .spectral_control
                .as_ref()
                .unwrap()
                .residual_columns["B-H"]["A-H"],
            -0.37
        );
    }
    #[test]
    fn multiowned_control_reload_never_overwrites_globally_library_protected_columns() {
        let mut f = multiowned();
        let mut cfg = serde_json::to_value(&f.s.spectral_specimens[0].config).unwrap();
        cfg["id"] = json!(f.group);
        cfg["local_library"]=json!([("H",vec![0.12,1.]),("A",vec![0.18,1.])].map(|(family,values)|json!({"setup_id":format!("B-{family}"),"entry":{"id":format!("entry-B-{family}"),"revision":1,"title":family,"role":"dye","material":"cells","detectors":[format!("D0-{family}"),format!("D1-{family}")],"spectra":[{"source":ch(&format!("B-{family}")),"values":values,"normalization":"peak"}]}})));
        call(&mut f.s, "configure_spectral_specimen", cfg);
        let o = open(&mut f);
        let before = snapshot(&f.s);
        let p = request(
            &f,
            &o,
            json!([{"kind":"select","source_name":"B-H","selection":{"kind":"library","setup_id":"B-H"},"paired_selection":{"kind":"library","setup_id":"B-A"}},select_control(&f.a[1]),{"kind":"clear","family":"height"},restore("height")]),
        );
        let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(snapshot(&f.s), before);
        assert_eq!(
            v["matrix"],
            json!([
                [1., 0., 0., 0.],
                [0., 1., 0., 0.],
                [0.21, 0., 1., 0.],
                [0., 0.23, 0., 1.]
            ])
        );
        assert_eq!(v["editable_sources"], json!(["A-H", "A-A"]));
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        assert_eq!(model(&f.s, &f.auto)["residual_matrix"], v["matrix"]);
    }
    fn empty_fixture() -> (Fixture, String) {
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
        (f, empty)
    }

    #[test]
    fn aggregate_empty_roundtrip_remaps_restore_baseline_and_cannot_resurrect_lost_other_columns() {
        let (mut f, empty) = empty_fixture();
        let o = open(&mut f);
        let before = snapshot(&f.s);
        let away = json!({"kind":"select","source_name":"A","selection":{"kind":"control","sample_id":empty}});
        let back = json!({"kind":"select","source_name":"A","selection":{"kind":"control","sample_id":f.a[0]}});
        let p = request(
            &f,
            &o,
            json!([away,back,{"kind":"clear","family":"other"},restore("other")]),
        );
        let v = call(&mut f.s, "preview_specimen_spectral_draft", p.clone());
        assert_eq!(snapshot(&f.s), before);
        assert_eq!(v["matrix"], json!([[1., 0.], [0.11, 1.]]));
        call(&mut f.s, "apply_specimen_spectral_draft", p);
        assert_eq!(model(&f.s, &f.auto)["residual_matrix"], v["matrix"]);
        call(&mut f.s, "undo_compensation", json!({}));
        assert_eq!(
            model(&f.s, &f.auto)["residual_matrix"],
            json!([[1., -0.07], [0.11, 1.]])
        );
    }
}
