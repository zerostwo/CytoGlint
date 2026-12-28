//! Independent processed FCS controls must fit and render in the reconstructed
//! uncompensated basis, while retaining the encoded source values unchanged.
use flow_core::{
    auto_compensation::{CenterMethod, EmptyPopulationPolicy},
    auto_compensation_session::ControlSelection,
    fcs, ordinary_specimen,
    session::Session,
};
use serde_json::{json, Value};

fn wire(source: usize, processed: bool) -> Vec<u8> {
    wire_with_gains(source, processed, [8., 4., 2., 4.])
}
fn wire_with_gains(source: usize, processed: bool, gains: [f32; 4]) -> Vec<u8> {
    wire_with_names(
        source,
        processed,
        gains,
        ["FSC-A", "SSC-A", "FL1-A", "FL2-A"],
        &[],
    )
}
fn wire_with_names(
    source: usize,
    processed: bool,
    gains: [f32; 4],
    names: [&str; 4],
    extra: &[(&str, &str)],
) -> Vec<u8> {
    let mut fields: Vec<(String, String)> = [
        ("$PAR", "4"),
        ("$TOT", "100"),
        ("$MODE", "L"),
        ("$DATATYPE", "F"),
        ("$BYTEORD", "1,2,3,4"),
        ("$NEXTDATA", "0"),
    ]
    .into_iter()
    .map(|(k, v)| (k.into(), v.into()))
    .collect();
    for (i, name) in names.iter().enumerate() {
        for (suffix, value) in [
            ("N", name.to_string()),
            ("B", "32".into()),
            ("R", "65536".into()),
            ("E", "0,0".into()),
        ] {
            fields.push((format!("$P{}{suffix}", i + 1), value));
        }
        if processed {
            fields.push((format!("$NCPostGainP{}G", i + 1), gains[i].to_string()));
        }
    }
    if processed {
        // Source-major wire order for detector-by-source S = [[1,.125],[.25,1]].
        fields.push((
            "$NCPostGainSPILLOVER".into(),
            format!("2,{},{},1,0.25,0.125,1", names[2], names[3]),
        ));
    }
    fields.extend(
        extra
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string())),
    );
    let mut text = "|".to_string();
    for (key, value) in fields {
        text.push_str(&format!("{key}|{value}|"));
    }
    let mut events = Vec::new();
    for i in 0..100 {
        let positive = i >= 50;
        let a: f32 = 10. + if positive && source == 0 { 1024. } else { 0. };
        let b: f32 = 20. + if positive && source == 1 { 1024. } else { 0. };
        let scatter = (if positive { 1.25 } else { 0.25 }) + (i % 5) as f32 / 64.;
        // Construct both paths analytically, without invoking compensation code.
        let values = if processed {
            [scatter * gains[0], gains[1], a * gains[2], b * gains[3]]
        } else {
            [scatter, 1., a + 0.125 * b, 0.25 * a + b]
        };
        events.extend(values.into_iter().flat_map(f32::to_le_bytes));
    }
    let start = 58 + text.len();
    let mut bytes = vec![b' '; 58];
    bytes[..6].copy_from_slice(b"FCS3.1");
    for (offset, value) in [
        (10, 58),
        (18, start - 1),
        (26, start),
        (34, start + events.len() - 1),
        (42, 0),
        (50, 0),
    ] {
        bytes[offset..offset + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    bytes.extend(text.bytes());
    bytes.extend(events);
    bytes
}

fn setup(processed: bool) -> (Session, Value) {
    let mut s = Session::default();
    let mut controls = vec![];
    for source in 0..2 {
        if processed {
            s.import_fcs("Control", &wire(source, true)).unwrap();
            assert!(s.active().unwrap().fcs_import_basis.is_some());
        } else {
            s.add_dataset(fcs::parse_fcs(&wire(source, false), "Control").unwrap())
                .unwrap();
            s.dispatch(
                "compensate",
                json!({"channels":[2,3],"matrix":[[1.,0.125],[0.25,1.]],"method":"compensation"}),
            )
            .unwrap();
        }
        let sample_id = s.active_id.clone().unwrap();
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        s.dispatch("set_plot", json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
        let mut gates = vec![];
        for (name, min, max) in [("Negative", 0., 1.), ("Positive", 1., 2.)] {
            s.dispatch(
                "add_gate",
                json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}}),
            )
            .unwrap();
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        controls.push(json!({"parameter":format!("FL{}-A",source+1),"sample_id":sample_id,"negative_gate_id":gates[0],"positive_gate_id":gates[1],"statistic":"median"}));
    }
    s.add_dataset(fcs::parse_fcs(&wire(0, false), "Target").unwrap())
        .unwrap();
    let request = json!({"target_sample_id":s.active_id,"controls":controls});
    (s, request)
}

#[test]
fn automatic_and_specimen_fits_use_normalized_gate_masks_and_uncompensated_values() {
    let (mut imported, request) = setup(true);
    let (mut canonical, canonical_request) = setup(false);
    let originals: Vec<_> = imported
        .samples
        .iter()
        .map(|s| s.original.columns.clone())
        .collect();
    let actual = imported
        .dispatch("calculate_auto_compensation", request.clone())
        .unwrap();
    let expected = canonical
        .dispatch("calculate_auto_compensation", canonical_request)
        .unwrap();
    assert_eq!(actual, expected);
    assert_eq!(actual["matrix"], json!([[1., 0.125], [0.25, 1.]]));
    assert_eq!(actual["populations"][0]["positive_events"], 50);
    for index in 0..2 {
        let control: ControlSelection =
            serde_json::from_value(request["controls"][index].clone()).unwrap();
        assert_eq!(control.statistic, CenterMethod::Median);
        let donor = &imported.samples[index];
        let baseline = &canonical.samples[index];
        let fit = |sample: &flow_core::session::Sample| {
            ordinary_specimen::fit_donor(
                sample,
                sample,
                &control,
                control.negative_gate_id.as_ref().unwrap(),
                &["FL1-A".into(), "FL2-A".into()],
                sample.compensation_state.as_ref(),
                sample.compensation_state.as_ref(),
                EmptyPopulationPolicy::RequireEvents,
            )
            .unwrap()
        };
        assert_eq!(fit(donor), fit(baseline));
    }
    imported
        .dispatch("apply_auto_compensation", request.clone())
        .unwrap();
    let mut reopened = Session::default();
    reopened
        .import_project(&imported.export_project().unwrap())
        .unwrap();
    assert_eq!(
        reopened
            .dispatch("calculate_auto_compensation", request)
            .unwrap(),
        expected
    );
    assert_eq!(
        originals,
        imported
            .samples
            .iter()
            .map(|s| s.original.columns.clone())
            .collect::<Vec<_>>()
    );
}

#[test]
fn raw_spectrum_uses_reconstructed_detectors_before_and_after_reset_and_reopen() {
    let (mut imported, _) = setup(true);
    let (mut canonical, _) = setup(false);
    let mut expected = None;
    for session in [&mut canonical, &mut imported] {
        let id = session.samples[0].id.clone();
        session.dispatch("select_sample", json!({"id":id})).unwrap();
        session.dispatch("create_plot", json!({"name":"Spectrum","kind":"spectrum","settings":{"x":2,"y":3,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100},"spectrum":{"detectors":["FL1-A","FL2-A"],"family":"area","mode":"original","y_transform":{"type":"linear"},"y_range":[0.,1200.],"markers":null}})).unwrap();
        let plot = session.active().unwrap().active_plot_id.clone().unwrap();
        let spectrum = session
            .dispatch("plot_view", json!({"plot_id":plot}))
            .unwrap()["data"]["spectrum"]
            .clone();
        assert_eq!(spectrum["included"], json!([100, 100]));
        assert_eq!(
            spectrum["input_basis"],
            if session.active().unwrap().fcs_import_basis.is_some() {
                "fcs_import_basis"
            } else {
                "original"
            }
        );
        // Provenance differs even though both paths describe identical values.
        let mut numerical = spectrum.clone();
        numerical.as_object_mut().unwrap().remove("input_basis");
        if let Some(expected) = &expected {
            assert_eq!(&numerical, expected);
        } else {
            expected = Some(numerical);
        }
        session.dispatch("reset_compensation", json!({})).unwrap();
        assert_eq!(
            session
                .dispatch("plot_view", json!({"plot_id":plot}))
                .unwrap()["data"]["spectrum"],
            spectrum
        );
        let mut reopened = Session::default();
        reopened
            .import_project(&session.export_project().unwrap())
            .unwrap();
        assert_eq!(
            reopened
                .dispatch("plot_view", json!({"plot_id":plot}))
                .unwrap()["data"]["spectrum"],
            spectrum
        );
    }
}

#[test]
fn spectral_references_from_imported_controls_match_uncompensated_controls() {
    let (mut imported, controls) = setup(true);
    let (mut canonical, _) = setup(false);
    let request = json!({"input":{
        "target_sample_id":controls["target_sample_id"],
        "detectors":["FL1-A","FL2-A"],
        "controls": controls["controls"].as_array().unwrap().iter().enumerate().map(|(i,c)| json!({
            "source":{"name":format!("Dye{i}"),"label":format!("Dye{i}"),"range":65536.},
            "sample_id":c["sample_id"],"positive_gate_id":c["positive_gate_id"],
            "negative":{"sample_id":c["sample_id"],"gate_id":c["negative_gate_id"]}
        })).collect::<Vec<_>>()
    }});
    let actual = imported
        .dispatch("calculate_reference_spectra", request.clone())
        .unwrap();
    let expected = canonical
        .dispatch("calculate_reference_spectra", request.clone())
        .unwrap();
    assert_eq!(actual["valid"], true, "{actual}");
    assert_eq!(actual, expected);
    imported
        .dispatch("apply_reference_spectra", request.clone())
        .unwrap();
    canonical
        .dispatch("apply_reference_spectra", request)
        .unwrap();
    assert_eq!(
        imported.active().unwrap().compensation_state,
        canonical.active().unwrap().compensation_state
    );
    assert_eq!(
        imported.active().unwrap().data().columns,
        canonical.active().unwrap().data().columns
    );
}

#[test]
fn spectral_residual_edits_copy_and_reopen_use_each_recipients_import_basis() {
    let mut session = Session::default();
    let source_bytes = wire_with_gains(0, true, [8., 4., 2., 4.]);
    let target_bytes = wire_with_gains(1, true, [2., 16., 8., 2.]);
    session.import_fcs("Source", &source_bytes).unwrap();
    let source_id = session.active_id.clone().unwrap();
    session.dispatch("compensate", json!({
        "channels":[2,3],"matrix":[[1.,0.125],[0.25,1.]],"method":"wls","weights":[2.,5.],
        "source_channels":[{"name":"DyeA","label":"A","range":65536.},{"name":"DyeB","label":"B","range":65536.}],
        "residual_matrix":[[1.,0.2],[-0.1,1.]]
    })).unwrap();
    session.import_fcs("Target", &target_bytes).unwrap();
    let target_id = session.active_id.clone().unwrap();
    // Different reference units and output order must survive residual-only copy.
    session.dispatch("compensate", json!({
        "channels":[2,3],"matrix":[[0.25,2.],[2.,0.5]],"method":"wls","weights":[3.,7.],
        "source_channels":[{"name":"DyeB","label":"B","range":32768.},{"name":"DyeA","label":"A","range":32768.}]
    })).unwrap();
    let recipes: Vec<_> = session
        .samples
        .iter()
        .map(|s| s.fcs_import_basis.clone())
        .collect();
    assert_ne!(recipes[0], recipes[1]);
    let originals: Vec<_> = session
        .samples
        .iter()
        .map(|s| s.original.columns.clone())
        .collect();
    let target_reference = session.samples[1].compensation_state.clone().unwrap();
    let check = |s: &Session, source_cross: [f64; 2], target_cross: [f64; 2]| {
        for (sample_index, cross) in [source_cross, target_cross].into_iter().enumerate() {
            let sample = &s.samples[sample_index];
            assert_eq!(sample.original.columns, originals[sample_index]);
            assert_eq!(sample.fcs_import_basis, recipes[sample_index]);
            for event in 0..100 {
                // Independent construction: incoming ordinary S mixes these latent
                // signals. Source spectral R=S; target R=2*S with columns reversed.
                let a = 10.
                    + if event >= 50 && sample_index == 0 {
                        1024.
                    } else {
                        0.
                    };
                let b = 20.
                    + if event >= 50 && sample_index == 1 {
                        1024.
                    } else {
                        0.
                    };
                let [x, y] = if sample_index == 0 {
                    [a, b]
                } else {
                    [b / 2., a / 2.]
                };
                let determinant = 1. - cross[0] * cross[1];
                let expected = [
                    (x - cross[0] * y) / determinant,
                    (y - cross[1] * x) / determinant,
                ];
                for (axis, expected) in expected.into_iter().enumerate() {
                    let actual = f64::from(sample.data().columns[4 + axis][event]);
                    assert!(
                        (actual - expected).abs() <= 2e-5 * expected.abs().max(1.),
                        "sample {sample_index}, event {event}, axis {axis}: {actual} != {expected}"
                    );
                }
            }
        }
        let actual = s.samples[1].compensation_state.as_ref().unwrap();
        assert_eq!(actual.matrix, target_reference.matrix);
        assert_eq!(actual.weights, target_reference.weights);
        assert_eq!(actual.source_channels, target_reference.source_channels);
    };
    check(&session, [0.2, -0.1], [0., 0.]);
    session.dispatch("share_compensation", json!({"source_id":source_id,"target_ids":[target_id],"mode":"copy","scope":"residual"})).unwrap();
    check(&session, [0.2, -0.1], [-0.1, 0.2]);
    assert!(session.samples[1].compensation_source_id.is_none());
    // Same reference pipeline: these edits exercise the residual-only cache path.
    session
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":source_id,"residual_matrix":[[1.,0.],[0.,1.]]}),
        )
        .unwrap();
    check(&session, [0., 0.], [-0.1, 0.2]);
    session
        .dispatch(
            "apply_residual_edit",
            json!({"sample_id":source_id,"residual_matrix":[[1.,-0.15],[0.3,1.]]}),
        )
        .unwrap();
    check(&session, [-0.15, 0.3], [-0.1, 0.2]);
    session.dispatch("share_compensation", json!({"source_id":source_id,"target_ids":[target_id],"mode":"copy","scope":"residual"})).unwrap();
    check(&session, [-0.15, 0.3], [0.3, -0.15]);
    session.dispatch("undo_compensation", json!({})).unwrap();
    check(&session, [-0.15, 0.3], [-0.1, 0.2]);
    session.dispatch("redo_compensation", json!({})).unwrap();
    check(&session, [-0.15, 0.3], [0.3, -0.15]);
    let mut reopened = Session::default();
    reopened
        .import_project(&session.export_project().unwrap())
        .unwrap();
    check(&reopened, [-0.15, 0.3], [0.3, -0.15]);
}

#[test]
fn native_alias_controls_fit_in_canonical_detector_names_and_reopen_without_source_mutation() {
    const CANONICAL: [&str; 4] = ["FSC-A", "SSC-A", "BL1-A", "BL2-A"];
    const ALIASES: [&str; 4] = ["Forward-A", "Side-A", "FITC-A", "PE-A"];
    const IDENTITY: [(&str, &str); 6] = [
        ("$CYT", "NovoCyte"),
        ("#NCFLConfig", "1\nBL1\ntrue\n2\nBL2\ntrue"),
        ("#NCP0C", "-2"),
        ("#NCP1C", "-1"),
        ("#NCP2C", "1"),
        ("#NCP3C", "2"),
    ];
    let setup_named = |native: bool| {
        let mut session = Session::default();
        let mut controls = vec![];
        for index in 0..3 {
            let source = usize::from(index == 1);
            let title = if index == 2 { "Target" } else { "Control" };
            if native {
                let bytes =
                    wire_with_names(source, index < 2, [8., 4., 2., 4.], ALIASES, &IDENTITY);
                let decoded = fcs::parse_fcs(&bytes, title).unwrap();
                session.import_fcs(title, &bytes).unwrap();
                let sample = session.active().unwrap();
                assert_eq!(json!(sample.original), json!(decoded));
                assert_eq!(
                    sample
                        .original
                        .channels
                        .iter()
                        .map(|c| c.name.as_str())
                        .collect::<Vec<_>>(),
                    ALIASES
                );
                assert_eq!(
                    sample
                        .base_data()
                        .channels
                        .iter()
                        .map(|c| c.name.as_str())
                        .collect::<Vec<_>>(),
                    CANONICAL
                );
                assert!(sample.fcs_import_basis.is_some());
                let view = session.view().unwrap();
                assert_eq!(
                    view["samples"][index]["original_channels"][2]["name"],
                    "BL1-A"
                );
                assert_eq!(
                    view["samples"][index]["source_original_channels"][2]["name"],
                    "FITC-A"
                );
            } else {
                // Analytic uncompensated values come from the independent wire
                // branch; channel names and native area ranges are specified here.
                let bytes = wire_with_names(source, false, [1.; 4], CANONICAL, &[]);
                let mut data = fcs::parse_fcs(&bytes, title).unwrap();
                for channel in &mut data.channels {
                    channel.range = 16_777_216.;
                }
                session.add_dataset(data).unwrap();
                if index < 2 {
                    session.dispatch("compensate", json!({"channels":[2,3],"matrix":[[1.,0.125],[0.25,1.]],"method":"compensation"})).unwrap();
                }
            }
            if index == 2 {
                break;
            }
            let sample_id = session.active_id.clone().unwrap();
            let plot = session.active().unwrap().active_plot_id.clone().unwrap();
            session.dispatch("set_plot", json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}})).unwrap();
            let mut gates = vec![];
            for (name, min, max) in [("Negative", 0., 1.), ("Positive", 1., 2.)] {
                session.dispatch("add_gate", json!({"plot_id":plot,"name":name,"shape":{"type":"range","min":min,"max":max}})).unwrap();
                gates.push(session.active().unwrap().gates.last().unwrap().id.clone());
            }
            controls.push(json!({"parameter":CANONICAL[2+source],"sample_id":sample_id,"negative_gate_id":gates[0],"positive_gate_id":gates[1],"statistic":"median"}));
        }
        let request = json!({"target_sample_id":session.active_id,"controls":controls});
        (session, request)
    };
    let (mut imported, request) = setup_named(true);
    let (mut canonical, baseline_request) = setup_named(false);
    let assert_native_layout = |session: &mut Session| {
        let ids: Vec<_> = session.samples.iter().map(|s| s.id.clone()).collect();
        for id in ids {
            let layout = session
                .dispatch("detector_matrix_layout", json!({"sample_id":id}))
                .unwrap();
            assert_eq!(layout["third_party"], false);
            assert_eq!(
                layout["detectors"],
                json!([
                    {"id":"BL1","name":"BL1","parameters":[null,2,null]},
                    {"id":"BL2","name":"BL2","parameters":[null,3,null]}
                ])
            );
        }
    };
    assert_native_layout(&mut imported);
    assert_eq!(request, baseline_request);
    let original: Vec<_> = imported.samples.iter().map(|s| json!(s.original)).collect();
    let baseline = canonical
        .dispatch("calculate_auto_compensation", baseline_request)
        .unwrap();
    let actual = imported
        .dispatch("calculate_auto_compensation", request.clone())
        .unwrap();
    assert_eq!(actual, baseline);
    assert_eq!(actual["channels"], json!(["BL1-A", "BL2-A"]));
    assert_eq!(actual["matrix"], json!([[1., 0.125], [0.25, 1.]]));
    let donor_fit = |session: &Session, index: usize| {
        let control: ControlSelection =
            serde_json::from_value(request["controls"][index].clone()).unwrap();
        let sample = &session.samples[index];
        let fit = ordinary_specimen::fit_donor(
            sample,
            sample,
            &control,
            control.negative_gate_id.as_ref().unwrap(),
            &["BL1-A".into(), "BL2-A".into()],
            sample.compensation_state.as_ref(),
            sample.compensation_state.as_ref(),
            EmptyPopulationPolicy::RequireEvents,
        )
        .unwrap();
        let expanded = flow_core::ordinary_domain::expand_for_sample(&fit.0, sample).unwrap();
        assert_eq!(expanded.parameters, vec!["BL1-A", "BL2-A"]);
        assert_eq!(expanded, fit.0);
        fit
    };
    for index in 0..2 {
        assert_eq!(donor_fit(&imported, index), donor_fit(&canonical, index));
    }
    imported
        .dispatch("apply_auto_compensation", request.clone())
        .unwrap();
    let mut reopened = Session::default();
    reopened
        .import_project(&imported.export_project().unwrap())
        .unwrap();
    assert_eq!(
        reopened
            .dispatch("calculate_auto_compensation", request.clone())
            .unwrap(),
        baseline
    );
    for index in 0..2 {
        assert_eq!(donor_fit(&reopened, index), donor_fit(&canonical, index));
    }

    let reference = json!({"input":{
        "target_sample_id":request["target_sample_id"],"detectors":["BL1-A","BL2-A"],
        "controls":request["controls"].as_array().unwrap().iter().enumerate().map(|(i,c)|json!({
            "source":{"name":format!("Dye{i}"),"label":format!("Dye{i}"),"range":65536.},
            "sample_id":c["sample_id"],"positive_gate_id":c["positive_gate_id"],
            "negative":{"sample_id":c["sample_id"],"gate_id":c["negative_gate_id"]}
        })).collect::<Vec<_>>()
    }});
    // Ordinary auto fitting is validated above. Release its target recipe before
    // installing a distinct spectral reference workflow on that same target.
    reopened
        .dispatch(
            "clear_auto_compensation_setup",
            json!({"target_sample_id":request["target_sample_id"]}),
        )
        .unwrap();
    reopened.dispatch("reset_compensation", json!({})).unwrap();
    let expected_reference = canonical
        .dispatch("calculate_reference_spectra", reference.clone())
        .unwrap();
    assert_eq!(expected_reference["valid"], true);
    assert_eq!(
        reopened
            .dispatch("calculate_reference_spectra", reference.clone())
            .unwrap(),
        expected_reference
    );
    reopened
        .dispatch("apply_reference_spectra", reference.clone())
        .unwrap();
    canonical
        .dispatch("apply_reference_spectra", reference.clone())
        .unwrap();
    assert_eq!(
        reopened.active().unwrap().compensation_state,
        canonical.active().unwrap().compensation_state
    );
    assert_eq!(
        reopened.active().unwrap().data().columns,
        canonical.active().unwrap().data().columns
    );
    let mut restored = Session::default();
    restored
        .import_project(&reopened.export_project().unwrap())
        .unwrap();
    assert_eq!(
        restored
            .dispatch("calculate_reference_spectra", reference)
            .unwrap(),
        expected_reference
    );
    assert_eq!(
        restored.active().unwrap().data().columns,
        canonical.active().unwrap().data().columns
    );
    assert_native_layout(&mut reopened);
    assert_native_layout(&mut restored);
    // Current export contains normalized detectors plus derived dye channels.
    // Detector IDs keep their original column indices; processing is not replayed.
    let expected_bits: Vec<Vec<u32>> = restored
        .active()
        .unwrap()
        .data()
        .columns
        .iter()
        .map(|column| column.iter().map(|value| value.to_bits()).collect())
        .collect();
    let current = restored.export_events("fcs", false).unwrap();
    let parsed_current = fcs::parse_fcs(&current, "Current").unwrap();
    assert_eq!(parsed_current.metadata["$CYT"], "NovoCyte");
    assert_eq!(parsed_current.metadata["#NCFLConfig"], IDENTITY[1].1);
    assert_eq!(parsed_current.metadata["#NCP2C"], "1");
    assert_eq!(parsed_current.metadata["#NCP3C"], "2");
    let mut reimported = Session::default();
    reimported.import_fcs("Current", &current).unwrap();
    assert_native_layout(&mut reimported);
    let sample = reimported.active().unwrap();
    assert!(sample.compensation_state.is_none());
    assert!(sample.fcs_import_basis.is_none());
    assert_eq!(
        sample.data().channels,
        restored.active().unwrap().data().channels
    );
    let reimported_bits: Vec<Vec<u32>> = sample
        .data()
        .columns
        .iter()
        .map(|column| column.iter().map(|value| value.to_bits()).collect())
        .collect();
    assert_eq!(reimported_bits, expected_bits);
    for session in [&imported, &reopened, &restored] {
        assert_eq!(
            session
                .samples
                .iter()
                .map(|s| json!(s.original))
                .collect::<Vec<_>>(),
            original
        );
    }
}
