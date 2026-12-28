use flow_core::{
    auto_compensation::{CenterMethod, EmptyPopulationPolicy},
    auto_compensation_session::ControlSelection,
    experiment_hierarchy::{ControlBinding, ExperimentHierarchy, HierarchyKind, HierarchyNode},
    model::{Channel, Dataset},
    ordinary_control_ownership::NamedOrdinaryMatrix,
    ordinary_saved::{SavedOrdinaryDonor, SavedOrdinaryRecipient, SavedOrdinaryRegistry},
    ordinary_specimen::{OrdinarySavedBaseline, OrdinarySpecimen, OrdinarySpecimenConfig},
    session::Session,
};
use serde_json::{json, Value};

fn matrix(upper: f64, lower: f64, unowned: f64) -> NamedOrdinaryMatrix {
    NamedOrdinaryMatrix {
        parameters: ["X-H", "Y-H", "Z-H"].map(String::from).to_vec(),
        matrix: vec![
            vec![1., upper, unowned],
            vec![lower, 1., 0.],
            vec![0., 0., 1.],
        ],
    }
}
fn fixture() -> (Session, SavedOrdinaryRegistry) {
    let mut session = Session::default();
    let mut ids = vec![];
    for name in ["Donor X", "Donor Y", "Accepted recipient"] {
        session
            .add_dataset(Dataset {
                name: name.into(),
                channels: ["X-H", "Y-H", "Z-H"]
                    .map(|n| Channel {
                        name: n.into(),
                        label: n.into(),
                        range: 262144.,
                    })
                    .to_vec(),
                columns: vec![
                    vec![10., if name == "Donor Y" { 25. } else { 100. }, -20., 0.],
                    vec![20., 80., -8., 0.],
                    vec![4., 12., 3., 0.],
                ],
                metadata: Default::default(),
                unavailable_channels: Default::default(),
            })
            .unwrap();
        ids.push(session.active_id.clone().unwrap());
    }
    let node = |id: &str, name: &str, sample_ids, control, scope_enabled| HierarchyNode {
        id: id.into(),
        parent_id: None,
        name: name.into(),
        kind: HierarchyKind::Specimen,
        sample_ids,
        control,
        scope_enabled,
    };
    let hierarchy = ExperimentHierarchy {
        name: "Saved experiment".into(),
        nodes: vec![
            node(
                "saved-controls",
                "Controls",
                ids[..2].to_vec(),
                Some(ControlBinding::OrdinarySpecimen {
                    specimen_id: "saved-registry".into(),
                }),
                true,
            ),
            node(
                "saved-recipients",
                "Recipients",
                vec![ids[2].clone()],
                None,
                false,
            ),
        ],
    };
    let specimens = vec![OrdinarySpecimen {
        id: "saved-registry".into(),
        parameters: matrix(0., 0., 0.).parameters,
        config: OrdinarySpecimenConfig {
            node_id: "saved-controls".into(),
            controls: (0..2)
                .map(|i| ControlSelection {
                    sample_id: ids[i].clone(),
                    parameter: ["X-H", "Y-H"][i].into(),
                    positive_gate_id: String::new(),
                    negative_gate_id: None,
                    statistic: CenterMethod::Median,
                })
                .collect(),
            universal_negative: None,
            empty_population_policy: EmptyPopulationPolicy::RequireEvents,
            reset_missing_negative: false,
        },
        saved_baseline: Some(OrdinarySavedBaseline {
            applied_seed: matrix(0.9, 0.8, 0.3),
            automatic_seed: matrix(0.7, 0.6, 0.45),
            populations_configured: false,
        }),
    }];
    let donors = vec![
        SavedOrdinaryDonor {
            sample_id: ids[0].clone(),
            applied: matrix(0., 0.2, 0.11),
            automatic: Some(matrix(0., 0.1, 0.01)),
            manual: false,
        },
        SavedOrdinaryDonor {
            sample_id: ids[1].clone(),
            applied: matrix(0.25, 0., 0.12),
            automatic: Some(matrix(0.15, 0., 0.02)),
            manual: true,
        },
    ];
    let recipients = vec![SavedOrdinaryRecipient {
        sample_id: ids[2].clone(),
        specimen_id: "saved-registry".into(),
        applied: matrix(0.05, 0.04, 0.02),
    }];
    (
        session,
        SavedOrdinaryRegistry {
            hierarchy,
            specimens,
            donors,
            recipients,
        },
    )
}
fn call(session: &mut Session, command: &str, payload: Value) -> Value {
    session
        .dispatch(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}
fn models(session: &Session) -> Vec<NamedOrdinaryMatrix> {
    session
        .samples
        .iter()
        .map(|s| {
            NamedOrdinaryMatrix::from_sample_model(
                s.compensation_state.as_ref().unwrap(),
                s.base_data(),
            )
            .unwrap()
        })
        .collect()
}
fn aggregate(session: &mut Session, automatic: bool) -> NamedOrdinaryMatrix {
    let view = call(
        session,
        "open_ordinary_specimen",
        json!({"node_id":"saved-controls"}),
    );
    serde_json::from_value(
        view["state"][if automatic {
            "automatic_aggregate"
        } else {
            "aggregate"
        }]
        .clone(),
    )
    .unwrap()
}
fn verify_outputs(session: &Session, index: usize, upper: f64, lower: f64, seed: f64) {
    let s = &session.samples[index];
    for event in 0..s.original.events() {
        let [a, b, c] = std::array::from_fn(|i| f64::from(s.original.columns[i][event]));
        let x = (a - seed * c - upper * b) / (1. - upper * lower);
        let expected = [x, b - lower * x, c];
        for (i, v) in expected.iter().enumerate() {
            assert!(
                (f64::from(s.data().columns[i][event]) - v).abs() < 1e-5,
                "sample{index} axis{i} event{event}"
            );
        }
    }
}
#[test]
fn hydration_keeps_saved_applied_automatic_and_unexpired_recipient_distinct() {
    let (mut s, registry) = fixture();
    let originals: Vec<_> = s
        .samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect();
    let before = s.export_project().unwrap();
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    assert_eq!(
        models(&s),
        vec![
            registry.donors[0].applied.clone(),
            registry.donors[1].applied.clone(),
            registry.recipients[0].applied.clone()
        ]
    );
    assert!(!s.samples[0].ordinary_control.as_ref().unwrap().manual);
    assert!(s.samples[1].ordinary_control.as_ref().unwrap().manual);
    assert_eq!(aggregate(&mut s, false), matrix(0.25, 0.2, 0.3));
    assert_eq!(aggregate(&mut s, true), matrix(0.15, 0.1, 0.45));
    verify_outputs(&s, 0, 0., 0.2, 0.11);
    verify_outputs(&s, 1, 0.25, 0., 0.12);
    verify_outputs(&s, 2, 0.05, 0.04, 0.02);
    let saved = s.export_project().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&saved).unwrap()["version"],
        53
    );
    let mut reopened = Session::default();
    reopened.import_project(&saved).unwrap();
    assert_eq!(reopened.export_project().unwrap(), saved);
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), saved);
    assert_eq!(
        s.samples
            .iter()
            .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
            .collect::<Vec<_>>(),
        originals
    );
}
#[test]
fn donor_edit_publishes_owned_column_preserves_other_columns_and_saved_auto() {
    let (mut s, registry) = fixture();
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    s.active_id = Some(registry.donors[0].sample_id.clone());
    let before = s.export_project().unwrap();
    let mut changed = registry.donors[0].applied.clone();
    changed.matrix[1][0] = 0.4;
    changed.matrix[0][2] = 0.91; // Unowned donor values must not overwrite the owner seed.
    let model = changed.to_sample_model(s.samples[0].base_data()).unwrap();
    s.commit_compensation_model(Some(model)).unwrap();
    assert_eq!(aggregate(&mut s, false), matrix(0.25, 0.4, 0.3));
    assert_eq!(aggregate(&mut s, true), matrix(0.15, 0.1, 0.45));
    assert_eq!(models(&s)[1], registry.donors[1].applied);
    assert_eq!(models(&s)[2], matrix(0.25, 0.4, 0.3));
    assert!(s.samples[0].ordinary_control.as_ref().unwrap().manual);
    verify_outputs(&s, 2, 0.25, 0.4, 0.3);
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
}
#[test]
fn absent_auto_initializes_from_applied_and_unowned_edit_does_not_publish() {
    let (mut s, mut registry) = fixture();
    registry.donors[0].automatic = None;
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    assert_eq!(
        s.samples[0]
            .ordinary_control
            .as_ref()
            .unwrap()
            .automatic_model
            .as_ref(),
        Some(&registry.donors[0].applied)
    );
    s.active_id = Some(registry.donors[0].sample_id.clone());
    let mut changed = registry.donors[0].applied.clone();
    changed.matrix[0][2] = 0.7;
    s.commit_compensation_model(Some(
        changed.to_sample_model(s.samples[0].base_data()).unwrap(),
    ))
    .unwrap();
    assert_eq!(aggregate(&mut s, false), matrix(0.25, 0.2, 0.3));
    assert_eq!(models(&s)[2], registry.recipients[0].applied);
}
#[test]
fn invalid_hydration_and_schema_downgrades_are_atomic() {
    let (mut s, registry) = fixture();
    let before = format!("{s:?}");
    for variant in 0..7 {
        let mut broken = registry.clone();
        match variant {
            0 => broken.donors[0].applied.matrix[0][0] = f64::NAN,
            1 => broken.donors[1].sample_id = broken.donors[0].sample_id.clone(),
            2 => broken.specimens[0]
                .saved_baseline
                .as_mut()
                .unwrap()
                .applied_seed
                .parameters
                .swap(0, 1),
            3 => broken.recipients[0].specimen_id = "missing".into(),
            4 => broken.specimens[0].saved_baseline = None,
            5 => broken.hierarchy.nodes[0].scope_enabled = false,
            _ => broken.donors[0].automatic = Some(matrix(1., 1., 0.)),
        }
        assert!(
            s.install_saved_ordinary_registry(broken).is_err(),
            "variant{variant}"
        );
        assert_eq!(format!("{s:?}"), before);
    }
    s.install_saved_ordinary_registry(registry).unwrap();
    let saved = s.export_project().unwrap();
    let before = format!("{s:?}");
    for variant in 0..5 {
        let mut broken: Value = serde_json::from_str(&saved).unwrap();
        match variant {
            0 => broken["version"] = json!(52),
            1 => {
                broken["session"]["ordinary_specimens"][0]["saved_baseline"]["applied_seed"]
                    ["parameters"] = json!(["Y-H", "X-H", "Z-H"])
            }
            2 => {
                broken["session"]["samples"][2]["ordinary_source"]["last_source"]["matrix"][1][0] =
                    json!(0.9)
            }
            3 => {
                broken["session"]["samples"][0]["ordinary_control"]["automatic_model"] = Value::Null
            }
            _ => {
                broken["session"]["ordinary_specimens"][0]["saved_baseline"]
                    ["populations_configured"] = json!(true)
            }
        }
        assert!(
            s.import_project(&broken.to_string()).is_err(),
            "project variant{variant}"
        );
        assert_eq!(format!("{s:?}"), before);
    }
}
#[test]
fn unrelated_metadata_keeps_saved_baselines_and_refresh_resume_need_populations() {
    let (mut s, registry) = fixture();
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    let accepted = models(&s);
    let owner = s.samples[0].ordinary_control.clone();
    let plot = s.samples[0].active_plot_id.clone().unwrap();
    s.active_id = Some(registry.donors[0].sample_id.clone());
    call(
        &mut s,
        "set_plot",
        json!({"plot_id":plot,"kind":"histogram","settings":{"x":0,"y":0,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
    );
    assert_eq!(models(&s), accepted);
    assert_eq!(s.samples[0].ordinary_control, owner);
    for command in ["refresh_ordinary_specimen", "resume_ordinary_control"] {
        let before = format!("{s:?}");
        let error = s
            .dispatch(
                command,
                json!({"specimen_id":"saved-registry","sample_id":registry.donors[0].sample_id}),
            )
            .unwrap_err();
        assert!(error.contains("Configure actual control populations"));
        assert_eq!(format!("{s:?}"), before);
    }
}

#[test]
fn explicit_real_population_configuration_enables_fits_and_preserves_seed_domain() {
    let (mut s, registry) = fixture();
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    let mut config = registry.specimens[0].config.clone();
    for (i, control) in config.controls.iter_mut().enumerate() {
        s.active_id = Some(control.sample_id.clone());
        let plot = s.active().unwrap().active_plot_id.clone().unwrap();
        call(
            &mut s,
            "set_plot",
            json!({"plot_id":plot,"kind":"histogram","settings":{"x":i,"y":i,"x_transform":{"type":"linear"},"y_transform":{"type":"linear"},"max_points":100}}),
        );
        let bounds = if i == 0 {
            [(5., 15.), (90., 110.)]
        } else {
            [(15., 25.), (70., 90.)]
        };
        let mut gates = vec![];
        for (min, max) in bounds {
            call(
                &mut s,
                "add_gate",
                json!({"plot_id":plot,"name":"Population","shape":{"type":"range","min":min,"max":max}}),
            );
            gates.push(s.active().unwrap().gates.last().unwrap().id.clone());
        }
        control.negative_gate_id = Some(gates[0].clone());
        control.positive_gate_id = gates[1].clone();
    }
    let before = s.export_project().unwrap();
    let opening = call(
        &mut s,
        "open_ordinary_specimen",
        json!({"node_id":"saved-controls"}),
    );
    call(
        &mut s,
        "configure_ordinary_specimen",
        json!({"node_id":"saved-controls","base":opening["base"],"config":config}),
    );
    let saved = s.ordinary_specimens[0].saved_baseline.as_ref().unwrap();
    assert!(saved.populations_configured);
    assert_eq!(saved.applied_seed, matrix(0., 0., 0.));
    assert_eq!(saved.automatic_seed, matrix(0., 0., 0.));
    assert_eq!(
        s.ordinary_specimens[0].parameters,
        registry.specimens[0].parameters
    );
    let fitted = aggregate(&mut s, false).matrix[1][0];
    assert!((fitted - 2. / 3.).abs() < 1e-7, "fitted={fitted}");
    assert_eq!(aggregate(&mut s, false).matrix[0][2], 0.);
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    call(
        &mut s,
        "refresh_ordinary_specimen",
        json!({"specimen_id":"saved-registry"}),
    );
    // Once explicitly configured, normal invalid-population behavior applies:
    // deleting a real gate retains accepted data and records an invalid fit.
    let gate = s.ordinary_specimens[0].config.controls[0]
        .positive_gate_id
        .clone();
    let accepted = models(&s);
    call(&mut s, "delete_gate", json!({"id":gate}));
    assert_eq!(models(&s), accepted);
    assert_eq!(
        s.samples[0].ordinary_control.as_ref().unwrap().status,
        flow_core::auto_compensation_live::FitStatus::Invalid
    );
}

#[test]
fn direct_removal_resets_former_seed_columns_without_resurrecting_saved_values() {
    let (mut s, registry) = fixture();
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    let before = s.export_project().unwrap();
    let opening = call(
        &mut s,
        "open_ordinary_specimen",
        json!({"node_id":"saved-controls"}),
    );
    call(
        &mut s,
        "remove_ordinary_control",
        json!({"specimen_id":"saved-registry","sample_id":registry.donors[0].sample_id,"base":opening["base"]}),
    );
    assert_eq!(aggregate(&mut s, false), matrix(0., 0., 0.3));
    assert_eq!(aggregate(&mut s, true), matrix(0., 0., 0.45));
    assert!(s.samples[0].ordinary_control.is_none());
    assert_eq!(models(&s)[0], registry.donors[0].applied);
    verify_outputs(&s, 2, 0., 0., 0.3);
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
}

#[test]
fn paired_area_columns_publish_and_remove_together_with_height() {
    let (mut s, mut registry) = fixture();
    for sample in &mut s.samples {
        for name in ["X-A", "Y-A"] {
            sample.original.channels.push(Channel {
                name: name.into(),
                label: name.into(),
                range: 262144.,
            });
        }
        sample
            .original
            .columns
            .extend([vec![5., 10., 15., 20.], vec![20., 30., 40., 50.]]);
    }
    let expand = |matrix: &mut NamedOrdinaryMatrix| {
        matrix.parameters.extend(["X-A".into(), "Y-A".into()]);
        for row in &mut matrix.matrix {
            row.extend([0., 0.]);
        }
        matrix
            .matrix
            .extend([vec![0., 0., 0., 1., 0.], vec![0., 0., 0., 0., 1.]]);
    };
    let saved = registry.specimens[0].saved_baseline.as_mut().unwrap();
    expand(&mut saved.applied_seed);
    expand(&mut saved.automatic_seed);
    saved.applied_seed.matrix[4][3] = 0.9;
    saved.automatic_seed.matrix[4][3] = 0.8;
    registry.specimens[0].parameters = saved.applied_seed.parameters.clone();
    for donor in &mut registry.donors {
        expand(&mut donor.applied);
        expand(donor.automatic.as_mut().unwrap());
    }
    registry.donors[0].applied.matrix[4][3] = 0.2;
    registry.donors[0].automatic.as_mut().unwrap().matrix[4][3] = 0.1;
    expand(&mut registry.recipients[0].applied);
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    assert_eq!(
        s.samples[0]
            .ordinary_control
            .as_ref()
            .unwrap()
            .owned_parameters,
        ["X-H", "X-A"]
    );
    assert_eq!(aggregate(&mut s, false).matrix[4][3], 0.2);
    s.active_id = Some(registry.donors[0].sample_id.clone());
    let mut changed = registry.donors[0].applied.clone();
    changed.matrix[4][3] = 0.4;
    s.commit_compensation_model(Some(
        changed.to_sample_model(s.samples[0].base_data()).unwrap(),
    ))
    .unwrap();
    assert_eq!(aggregate(&mut s, false).matrix[4][3], 0.4);
    for e in 0..4 {
        assert!(
            (s.samples[2].data().columns[4][e]
                - (s.samples[2].original.columns[4][e]
                    - 0.4 * s.samples[2].original.columns[3][e]))
                .abs()
                < 1e-5
        );
    }
    let opening = call(
        &mut s,
        "open_ordinary_specimen",
        json!({"node_id":"saved-controls"}),
    );
    call(
        &mut s,
        "remove_ordinary_control",
        json!({"specimen_id":"saved-registry","sample_id":registry.donors[0].sample_id,"base":opening["base"]}),
    );
    assert_eq!(aggregate(&mut s, false).matrix[4][3], 0.);
    assert_eq!(aggregate(&mut s, true).matrix[4][3], 0.);
}

#[test]
fn recovery_report_view_distinguishes_restoration_from_independent_snapshots() {
    let (mut s, registry) = fixture();
    s.install_saved_ordinary_registry(registry).unwrap();
    let active = s.active_id.clone().unwrap();
    let index = s
        .samples
        .iter()
        .position(|sample| sample.id == active)
        .unwrap();
    s.samples[index]
        .original
        .metadata
        .insert("$FLOWFORGE_NCF_SNAPSHOT".into(), "{}".into());
    let snapshot = s.view().unwrap();
    assert!(snapshot["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|warning| warning
            .as_str()
            .is_some_and(|w| w.starts_with("NCF snapshot:"))));
    let report = json!({"recipe":"ncf-live-ordinary-v1","owners":[{"owner_group_id":101,"status":"restored","reason":null,"donors":2,"recipients":1,"recipients_updated_on_load":0}],"skipped_recipients":{},"limitations":[]});
    s.samples[index].original.metadata.insert(
        "$FLOWFORGE_NCF_SNAPSHOT".into(),
        json!({"ordinary_restoration":report}).to_string(),
    );
    let restored = s.view().unwrap();
    assert_eq!(restored["ncf_ordinary_restoration"], report);
    let mut malformed = vec![
        Value::Null,
        json!({}),
        json!({"recipe":"ncf-live-ordinary-v1","owners":[]}),
    ];
    for (field, bad) in [
        ("recipe", json!("unknown")),
        ("owners", json!({})),
        ("skipped_recipients", json!([])),
        ("skipped_recipients", json!({"sample":null})),
        ("limitations", json!([7])),
    ] {
        let mut value = report.clone();
        value[field] = bad;
        malformed.push(value);
    }
    for (field, bad) in [
        ("owner_group_id", json!("101")),
        ("owner_group_id", json!(2147483648_i64)),
        ("status", json!("unknown")),
        ("reason", json!({})),
        ("donors", json!(-1)),
        ("recipients", json!(1.5)),
        ("recipients_updated_on_load", json!(2)),
    ] {
        let mut value = report.clone();
        value["owners"][0][field] = bad;
        malformed.push(value);
    }
    let mut missing = report.clone();
    missing["owners"][0]
        .as_object_mut()
        .unwrap()
        .remove("reason");
    malformed.push(missing);
    let mut duplicate = report.clone();
    duplicate["owners"]
        .as_array_mut()
        .unwrap()
        .push(report["owners"][0].clone());
    malformed.push(duplicate);
    for invalid in malformed {
        s.samples[index].original.metadata.insert(
            "$FLOWFORGE_NCF_SNAPSHOT".into(),
            json!({"ordinary_restoration":invalid}).to_string(),
        );
        let view = s.view().unwrap();
        assert!(view.get("ncf_ordinary_restoration").is_none());
        assert!(view["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|warning| warning
                .as_str()
                .is_some_and(|w| w.starts_with("NCF snapshot:"))));
    }

    assert!(restored["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|warning| warning
            .as_str()
            .is_some_and(|w| w.starts_with("NCF ordinary restoration:"))));
    assert!(!restored["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|warning| warning
            .as_str()
            .is_some_and(|w| w.starts_with("NCF snapshot:"))));
}

#[test]
fn saved_recipient_publication_uses_ordered_inverse_tolerance() {
    let (mut s, registry) = fixture();
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    s.active_id = Some(registry.donors[0].sample_id.clone());
    let initial = s.export_project().unwrap();
    // Independent analytic inverse for [[1,u,z],[l,1,0],[0,0,1]].
    let inverse = |lower: f64| {
        let d = 1. - 0.25 * lower;
        [
            [1. / d, -0.25 / d, -0.3 / d],
            [-lower / d, 1. / d, lower * 0.3 / d],
            [0., 0., 1.],
        ]
    };
    let tiny = 0.2 + 1e-12;
    let meaningful = tiny + 1e-8;
    for (previous, proposed, expect_change) in [(0.2, tiny, false), (tiny, meaningful, true)] {
        let old_inverse = inverse(previous);
        let new_inverse = inverse(proposed);
        let exceeds_tolerance = new_inverse
            .iter()
            .flatten()
            .zip(old_inverse.iter().flatten())
            .any(|(new, old)| (new - old).abs() > 1e-10 * new.abs().max(1.));
        assert_eq!(exceeds_tolerance, expect_change);
        let mut donor = registry.donors[0].applied.clone();
        donor.matrix[1][0] = proposed;
        s.commit_compensation_model(Some(
            donor.to_sample_model(s.samples[0].base_data()).unwrap(),
        ))
        .unwrap();
        let expected_source = matrix(0.25, proposed, 0.3);
        assert_eq!(aggregate(&mut s, false), expected_source);
        assert_eq!(
            s.samples[2]
                .ordinary_source
                .as_ref()
                .unwrap()
                .last_source
                .as_ref(),
            Some(&expected_source)
        );
        assert_eq!(
            models(&s)[2],
            if expect_change {
                expected_source
            } else {
                registry.recipients[0].applied.clone()
            }
        );
        let saved = s.export_project().unwrap();
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
        if !expect_change {
            call(&mut s, "undo_compensation", json!({}));
            assert_eq!(s.export_project().unwrap(), initial);
            call(&mut s, "redo_compensation", json!({}));
            assert_eq!(s.export_project().unwrap(), saved);
        } else {
            verify_outputs(&s, 2, 0.25, proposed, 0.3);
        }
    }
}

#[test]
fn removing_height_only_donor_preserves_unowned_area_seed_column() {
    let (mut s, mut registry) = fixture();
    for sample in &mut s.samples[1..] {
        sample.original.channels.push(Channel {
            name: "X-A".into(),
            label: "X-A".into(),
            range: 262144.,
        });
        sample.original.columns.push(vec![5., 10., 15., 20.]);
    }
    let expand = |matrix: &mut NamedOrdinaryMatrix| {
        matrix.parameters.push("X-A".into());
        for row in &mut matrix.matrix {
            row.push(0.);
        }
        matrix.matrix.push(vec![0., 0., 0., 1.]);
    };
    let saved = registry.specimens[0].saved_baseline.as_mut().unwrap();
    expand(&mut saved.applied_seed);
    expand(&mut saved.automatic_seed);
    saved.applied_seed.matrix[2][3] = 0.6;
    saved.automatic_seed.matrix[2][3] = 0.7;
    registry.specimens[0].parameters = saved.applied_seed.parameters.clone();
    expand(&mut registry.donors[1].applied);
    expand(registry.donors[1].automatic.as_mut().unwrap());
    expand(&mut registry.recipients[0].applied);
    s.install_saved_ordinary_registry(registry.clone()).unwrap();
    assert_eq!(
        s.samples[0]
            .ordinary_control
            .as_ref()
            .unwrap()
            .owned_parameters,
        ["X-H"]
    );
    let before = s.export_project().unwrap();
    let opening = call(
        &mut s,
        "open_ordinary_specimen",
        json!({"node_id":"saved-controls"}),
    );
    call(
        &mut s,
        "remove_ordinary_control",
        json!({"specimen_id":"saved-registry","sample_id":registry.donors[0].sample_id,"base":opening["base"]}),
    );
    assert_eq!(aggregate(&mut s, false).matrix[2][3], 0.6);
    assert_eq!(aggregate(&mut s, true).matrix[2][3], 0.7);
    for e in 0..4 {
        let raw = &s.samples[2].original.columns;
        let z = f64::from(raw[2][e]) - 0.6 * f64::from(raw[3][e]);
        let x = f64::from(raw[0][e]) - 0.3 * z;
        assert!((f64::from(s.samples[2].data().columns[2][e]) - z).abs() < 1e-5);
        assert!((f64::from(s.samples[2].data().columns[0][e]) - x).abs() < 1e-5);
    }
    let after = s.export_project().unwrap();
    call(&mut s, "undo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), before);
    call(&mut s, "redo_compensation", json!({}));
    assert_eq!(s.export_project().unwrap(), after);
    let mut reopened = Session::default();
    reopened.import_project(&after).unwrap();
    assert_eq!(reopened.export_project().unwrap(), after);
}

#[test]
fn acquisition_policy_survives_republication_explicit_link_and_project_reload() {
    for policy in [
        json!({"status":"ineligible","reasons":["assay"]}),
        json!({"status":"unknown","reasons":["channel configuration"]}),
        json!({}),
        Value::Null,
        json!({"status":"eligible","reasons":[7]}),
    ] {
        let (mut s, mut registry) = fixture();
        s.samples[2].original.metadata.insert(
            "$FLOWFORGE_NCF_SNAPSHOT".into(),
            json!({"ordinary_link_eligibility":policy}).to_string(),
        );
        assert!(!s.samples[2].allows_ordinary_link());
        let before = format!("{s:?}");
        assert!(s
            .install_saved_ordinary_registry(registry.clone())
            .unwrap_err()
            .contains("not eligible"));
        assert_eq!(format!("{s:?}"), before);
        s.active_id = Some(registry.recipients[0].sample_id.clone());
        s.commit_compensation_model(Some(
            registry.recipients[0]
                .applied
                .to_sample_model(s.samples[2].base_data())
                .unwrap(),
        ))
        .unwrap();
        registry.recipients.clear();
        s.install_saved_ordinary_registry(registry.clone()).unwrap();
        let accepted = models(&s)[2].clone();
        call(
            &mut s,
            "publish_ordinary_specimen",
            json!({"specimen_id":"saved-registry","enabled":true}),
        );
        assert!(s.samples[2].ordinary_source.is_none());
        assert_eq!(models(&s)[2], accepted);
        let before = format!("{s:?}");
        assert!(s
            .dispatch(
                "link_ordinary_specimen",
                json!({"specimen_id":"saved-registry","target_ids":[s.samples[2].id]})
            )
            .unwrap_err()
            .contains("not eligible"));
        assert_eq!(format!("{s:?}"), before);
        let saved = s.export_project().unwrap();
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
        assert!(!reopened.samples[2].allows_ordinary_link());
    }
    let (mut s, registry) = fixture();
    assert!(s.samples[2].allows_ordinary_link());
    s.samples[2].original.metadata.insert(
        "$FLOWFORGE_NCF_SNAPSHOT".into(),
        json!({"ordinary_link_eligibility":{"status":"eligible","reasons":[]}}).to_string(),
    );
    assert!(s.samples[2].allows_ordinary_link());
    s.install_saved_ordinary_registry(registry).unwrap();
    let mut project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    project["session"]["samples"][2]["original"]["metadata"]["$FLOWFORGE_NCF_SNAPSHOT"] = json!(
        json!({"ordinary_link_eligibility":{"status":"ineligible","reasons":["assay"]}})
            .to_string()
    );
    let before = format!("{s:?}");
    assert!(s
        .import_project(&project.to_string())
        .unwrap_err()
        .contains("not eligible"));
    assert_eq!(format!("{s:?}"), before);
}

#[test]
fn acquisition_policy_also_blocks_simple_live_links_but_allows_independent_copy() {
    let (mut s, registry) = fixture();
    s.samples[2].original.metadata.insert(
        "$FLOWFORGE_NCF_SNAPSHOT".into(),
        json!({"ordinary_link_eligibility":{"status":"ineligible","reasons":["assay"]}})
            .to_string(),
    );
    s.active_id = Some(s.samples[0].id.clone());
    s.commit_compensation_model(Some(
        registry.donors[0]
            .applied
            .to_sample_model(s.samples[0].base_data())
            .unwrap(),
    ))
    .unwrap();
    let source = s.samples[0].id.clone();
    let target = s.samples[2].id.clone();
    call(
        &mut s,
        "set_compensation_control",
        json!({"source_id":source}),
    );
    let before = format!("{s:?}");
    assert!(s
        .dispatch(
            "share_compensation",
            json!({"source_id":source,"target_ids":[target],"mode":"link"})
        )
        .unwrap_err()
        .contains("not eligible"));
    assert_eq!(format!("{s:?}"), before);
    call(
        &mut s,
        "share_compensation",
        json!({"source_id":source,"target_ids":[target],"mode":"copy"}),
    );
    assert!(s.samples[2].compensation_source_id.is_none());
    assert_eq!(
        s.samples[2].compensation_state,
        s.samples[0].compensation_state
    );
    call(
        &mut s,
        "set_compensation_scope",
        json!({"source_id":source,"enabled":true}),
    );
    assert!(s.samples[2].compensation_source_id.is_none());
    assert_eq!(
        s.samples[1].compensation_source_id.as_deref(),
        Some(source.as_str())
    );
}

#[test]
fn acquisition_policy_alone_requires_schema53_including_invalid_explicit_values() {
    for policy in [
        json!({"status":"eligible","reasons":[]}),
        json!({"status":"ineligible","reasons":["assay"]}),
        Value::Null,
        json!({}),
        json!(false),
    ] {
        let (mut s, _) = fixture();
        s.samples[0].original.metadata.insert(
            "$FLOWFORGE_NCF_SNAPSHOT".into(),
            json!({"ordinary_link_eligibility":policy}).to_string(),
        );
        assert!(s.ordinary_specimens.is_empty());
        let saved = s.export_project().unwrap();
        let mut project: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(project["version"], 53);
        let mut reopened = Session::default();
        reopened.import_project(&saved).unwrap();
        assert_eq!(reopened.export_project().unwrap(), saved);
        project["version"] = json!(52);
        let before = format!("{s:?}");
        assert!(s
            .import_project(&project.to_string())
            .unwrap_err()
            .contains("link eligibility requires project version 53"));
        assert_eq!(format!("{s:?}"), before);
    }
    let (mut legacy, _) = fixture();
    legacy.samples[0]
        .original
        .metadata
        .insert("$FLOWFORGE_NCF_SNAPSHOT".into(), "{}".into());
    assert!(legacy.samples[0].allows_ordinary_link());
    assert!(
        serde_json::from_str::<Value>(&legacy.export_project().unwrap()).unwrap()["version"]
            .as_u64()
            .unwrap()
            < 53
    );
}
