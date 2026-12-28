//! Independent, synthetic reference-inspector expectations from retained static
//! dialog evidence. These tests do not establish Windows-runtime equivalence.
use flow_core::{
    ncf_saved_state::SavedField,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

fn imported(name: &str, directory: &Path) -> Session {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/ncf-live-spectral")
        .join(name);
    let path = directory.join("initial.flowforge");
    ncf_workspace::import_live_spectral(&fixture, &path).unwrap();
    Project::open(&path, false)
        .unwrap()
        .load_workspace(None)
        .unwrap()
        .0
}
fn sample(s: &Session, sc: i64) -> &Sample {
    s.samples
        .iter()
        .find(|v| {
            serde_json::from_str::<Value>(&v.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == sc
        })
        .unwrap()
}
fn raw(s: &Session) -> Vec<u32> {
    s.samples
        .iter()
        .flat_map(|s| s.original.columns.iter().flatten().map(|v| v.to_bits()))
        .collect()
}
fn control(s: &Session, sc: i64) -> Value {
    json!({"kind":"control","sample_id":sample(s,sc).id})
}
fn library() -> Value {
    json!({"kind":"library","setup_id":"ncf-library-101-0-X-H"})
}
fn main(s: &Session, sc: i64, checked: bool) -> Value {
    json!({"kind":"main","selection":control(s,sc),"checked":checked})
}
fn self_choice(s: &Session, sc: i64, selection: Value) -> Value {
    json!({"kind":"self","sample_id":sample(s,sc).id,"selection":selection})
}
fn request(s: &Session, target: Option<i64>, actions: Vec<Value>) -> Value {
    let scope = target.map_or_else(
        || json!({"kind":"specimen"}),
        |sc| json!({"kind":"control","sample_id":sample(s,sc).id}),
    );
    json!({"id":s.spectral_specimens[0].id,"expected_config":s.spectral_specimens[0].config,
        "scope":scope,"actions":actions})
}
fn preview(s: &mut Session, request: Value) -> Value {
    let before = s.export_project().unwrap();
    let bits = raw(s);
    let history = s.compensation_history.len();
    let result = s.dispatch("preview_native_source_dialog", request).unwrap();
    assert!(
        s.export_project().unwrap() == before,
        "Inspection changed saved scientific state"
    );
    assert_eq!(raw(s), bits);
    assert_eq!(s.compensation_history.len(), history);
    result
}
fn view(s: &mut Session, target: Option<i64>, actions: Vec<Value>) -> Value {
    let req = request(s, target, actions);
    preview(s, req)["reference"].clone()
}
fn apply(s: &mut Session, target: Option<i64>, actions: Vec<Value>) {
    let mut req = request(s, target, actions);
    req["base"] = preview(s, req.clone())["base"].clone();
    s.dispatch("apply_native_source_dialog", req).unwrap();
}
fn close(actual: f64, expected: f64) {
    assert!(
        actual.is_finite() && (actual - expected).abs() < 1e-10,
        "{actual} != {expected}"
    );
}
fn coefficient(reference: &Value, source: &str, detector: &str) -> f64 {
    let j = reference["source_names"]
        .as_array()
        .unwrap()
        .iter()
        .position(|n| n == source)
        .unwrap();
    let i = reference["detector_names"]
        .as_array()
        .unwrap()
        .iter()
        .position(|n| n == detector)
        .unwrap();
    reference["matrix"][i][j].as_f64().unwrap()
}
fn check(reference: &Value, basis: &str, sources: &[&str]) {
    assert_eq!(reference["available"], true);
    assert_eq!(reference["read_only"], true);
    assert_eq!(reference["basis"], basis);
    assert_eq!(reference["value_kind"], "display_coefficients");
    assert_eq!(reference["display_scale"], 100);
    assert_eq!(reference["force_positive"], true);
    assert_eq!(reference["detector_order"], "reference_layout");
    assert!(!reference["method"].is_null());
    assert_eq!(reference["source_names"], json!(sources));
    assert_eq!(
        reference["detector_names"],
        json!(["BL1-H", "BL2-H", "BL3-H", "BL1-A", "BL2-A", "BL3-A"])
    );
    assert_eq!(reference["matrix"].as_array().unwrap().len(), 6);
    for row in reference["matrix"].as_array().unwrap() {
        assert_eq!(row.as_array().unwrap().len(), sources.len());
    }
}
const XYZ: &[&str] = &["X-H", "Y-H", "Z-H", "X-A", "Y-A", "Z-A"];
const XY: &[&str] = &["X-H", "Y-H", "X-A", "Y-A"];
fn assert_xy(reference: &Value, xh: f64, xa: f64) {
    for (source, detector, value) in [
        ("X-H", "BL1-H", 1.),
        ("X-H", "BL3-H", xh),
        ("X-A", "BL1-A", 1.),
        ("X-A", "BL3-A", xa),
        ("Y-H", "BL2-H", 1.),
        ("Y-H", "BL3-H", 0.3),
        ("Y-A", "BL2-A", 1.),
        ("Y-A", "BL3-A", 0.35),
        ("X-H", "BL3-A", 0.),
        ("Y-A", "BL2-H", 0.),
    ] {
        close(coefficient(reference, source, detector), value);
    }
}

#[test]
fn opening_owner_and_individual_show_distinct_accepted_references_without_history() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let group = view(&mut s, None, vec![]);
    check(&group, "accepted_owner", XYZ);
    assert_xy(&group, 0.2, 0.25);
    close(coefficient(&group, "Z-H", "BL1-H"), 0.05);
    close(coefficient(&group, "Z-A", "BL2-A"), 0.025);
    let individual = view(&mut s, Some(7), vec![]);
    check(&individual, "accepted_sample", XYZ);
    assert_xy(&individual, 0.55, 0.6);
    // Repeated view/cancel has no command history and never republishes spectra.
    assert_eq!(view(&mut s, None, vec![]), group);
    assert_eq!(view(&mut s, Some(7), vec![]), individual);
    assert!(s.compensation_history.is_empty());
}

#[test]
fn residual_edits_do_not_replace_accepted_reference_with_rebuilt_sources() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    for target in [None, Some(9)] {
        let initial = view(&mut s, target, vec![]);
        let (source, receiver) = if target.is_some() {
            ("Y-H", "X-H")
        } else {
            ("X-H", "Y-H")
        };
        let after = view(
            &mut s,
            target,
            vec![json!({"kind":"cell","source":source,"receiver":receiver,"coefficient":0.27})],
        );
        assert_eq!(
            after, initial,
            "Residual-only inspection rebuilt source references"
        );
    }
}

#[test]
fn ordered_main_events_include_unchecked_complement_and_library_last_winner() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let actions = vec![main(&s, 8, true)];
    let selected = view(&mut s, None, actions);
    check(&selected, "temporary_sources", XY);
    assert_xy(&selected, 0.4, 0.45);
    let actions = vec![main(&s, 7, false)];
    let complementary = view(&mut s, None, actions);
    check(&complementary, "temporary_sources", XY);
    assert_xy(&complementary, 0.55, 0.6);
    let actions = vec![main(&s, 7, false), main(&s, 7, true)];
    let roundtrip = view(&mut s, None, actions);
    check(&roundtrip, "temporary_sources", XY);
    assert_xy(&roundtrip, 0.2, 0.25);
}

#[test]
fn group_self_event_rebuilds_main_view_but_only_individual_applies_self_override() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let action = self_choice(&s, 7, control(&s, 8));
    // SourceCtrl sets SourceChanged before the group handler returns; opening
    // the reference tab rebuilds main rows, not the edited control's self row.
    let group = view(&mut s, None, vec![action.clone()]);
    check(&group, "temporary_sources", XY);
    assert_xy(&group, 0.2, 0.25);
    let individual = view(&mut s, Some(7), vec![action]);
    // Native temporary assembly removes own dye, then appends its self source.
    check(
        &individual,
        "temporary_sources",
        &["Y-H", "X-H", "Y-A", "X-A"],
    );
    assert_xy(&individual, 0.4, 0.45);
}

#[test]
fn temporary_individual_gain_frame_differs_from_final_common_publication() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("source-order-calibration.ncf", dir.path());
    let actions = vec![main(&s, 8, true), self_choice(&s, 8, control(&s, 8))];
    let req = request(&s, Some(8), actions.clone());
    let draft = preview(&mut s, req);
    check(
        &draft["reference"],
        "temporary_sources",
        &["Y-H", "X-H", "Y-A", "X-A"],
    );
    // SC8 acquired BL1=200; common/first-acquired SC7 uses BL1=100.
    assert_xy(&draft["reference"], 0.4, 0.45);
    apply(&mut s, Some(8), actions);
    let owner = view(&mut s, None, vec![]);
    check(&owner, "accepted_owner", XY);
    assert_xy(&owner, 0.8, 0.9);
    let own = view(&mut s, Some(8), vec![]);
    assert_xy(&own, 0.4, 0.45);
}

#[test]
fn manual_inspection_uses_accepted_six_sources_not_pending_four_and_survives_native_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let mut cfg = serde_json::to_value(&s.spectral_specimens[0].config).unwrap();
    cfg["id"] = json!(s.spectral_specimens[0].id);
    for member in cfg["members"].as_array_mut().unwrap() {
        member["auto_update"] = json!(false);
    }
    s.dispatch("configure_spectral_specimen", cfg).unwrap();
    let action = self_choice(&s, 8, library());
    apply(&mut s, None, vec![action]);
    let state = sample(&s, 9).spectral_control.as_ref().unwrap();
    assert!(state.needs_update);
    assert_eq!(
        state
            .pending_model
            .as_ref()
            .unwrap()
            .source_channels
            .as_ref()
            .unwrap()
            .len(),
        4
    );
    let accepted = view(&mut s, Some(9), vec![]);
    check(&accepted, "accepted_sample", XYZ);
    assert_xy(&accepted, 0.2, 0.25);
    close(coefficient(&accepted, "Z-H", "BL1-H"), 0.05);
    let action = main(&s, 7, true);
    let temporary = view(&mut s, None, vec![action]);
    check(&temporary, "temporary_sources", XY);
    assert_xy(&temporary, 0.2, 0.25);
    let before = s.export_project().unwrap();
    let bits = raw(&s);
    let path = dir.path().join("reference.flowforge");
    WorkspaceFiles::default().save(&s, &path).unwrap();
    let mut reopened = Session::default();
    WorkspaceFiles::default()
        .open(&mut reopened, &path)
        .unwrap();
    assert!(reopened.export_project().unwrap() == before);
    assert_eq!(raw(&reopened), bits);
    assert_eq!(view(&mut reopened, Some(9), vec![]), accepted);
}

#[test]
fn displayed_coefficients_clip_negative_values_without_peak_renormalizing() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    // Explicit synthetic saved metadata, not an inferred instrument spectrum.
    let owner = &mut s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .owner_reference;
    for (pulse, parameter, values) in [
        (&mut owner.height, "X-H", vec![2., -0.4, 1.]),
        (&mut owner.area, "X-A", vec![3., -0.6, 1.5]),
    ] {
        pulse
            .as_mut()
            .unwrap()
            .spectra
            .iter_mut()
            .find(|r| r.parameter.as_deref() == Some(parameter))
            .unwrap()
            .values = Some(values);
    }
    let reference = view(&mut s, None, vec![]);
    check(&reference, "accepted_owner", XYZ);
    close(coefficient(&reference, "X-H", "BL1-H"), 2.);
    close(coefficient(&reference, "X-H", "BL2-H"), 0.);
    close(coefficient(&reference, "X-H", "BL3-H"), 1.);
    close(coefficient(&reference, "X-A", "BL1-A"), 3.);
    close(coefficient(&reference, "X-A", "BL2-A"), 0.);
    close(coefficient(&reference, "X-A", "BL3-A"), 1.5);
}

#[test]
fn unknown_reference_payload_is_explicitly_rejected_or_unavailable_without_fabrication() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .owner_reference
        .height
        .as_mut()
        .unwrap()
        .spectra[0]
        .values = None;
    let before = s.export_project().unwrap();
    let bits = raw(&s);
    let history = s.compensation_history.len();
    let req = request(&s, None, vec![]);
    if let Ok(result) = s.dispatch("preview_native_source_dialog", req) {
        assert_eq!(result["reference"]["available"], false);
        assert!(!result["reference"]["reason"].as_str().unwrap().is_empty());
    }
    assert!(s.export_project().unwrap() == before);
    assert_eq!(raw(&s), bits);
    assert_eq!(s.compensation_history.len(), history);
}

#[test]
fn temporary_qc_conversion_is_opening_preference_not_final_common_qc_rebuild() {
    let dir = tempfile::tempdir().unwrap();
    let mut initial = imported("library-qc-complete.ncf", dir.path());
    let first = sample(&initial, 7).id.clone();
    let target = sample(&initial, 8).id.clone();
    let native = initial.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    // Explicit synthetic own-QC and donor-QC metadata; archived inputs stay intact.
    let height: BTreeMap<String, f64> = [("BL1-H", 8.), ("BL2-H", 9.), ("BL3-H", 10.)]
        .into_iter()
        .map(|(n, v)| (n.into(), v))
        .collect();
    let area: BTreeMap<String, f64> = [("BL1-A", 10.), ("BL2-A", 9.), ("BL3-A", 8.)]
        .into_iter()
        .map(|(n, v)| (n.into(), v))
        .collect();
    for context in [
        native.recipients.get_mut(&target).unwrap(),
        native
            .rebuild
            .as_mut()
            .unwrap()
            .acquired_recipients
            .get_mut(&target)
            .unwrap(),
    ] {
        context.gains.height_qc = Some(height.clone());
        context.gains.area_qc = Some(area.clone());
    }
    let donor = native.sources.get_mut(&first).unwrap();
    for (pulse, suffix) in [(&mut donor.height, "-H"), (&mut donor.area, "-A")] {
        let pulse = pulse.as_mut().unwrap();
        pulse.channel_parameter_qc_gain_coefficients = SavedField::Decoded {
            value: ["BL1", "BL2", "BL3"]
                .into_iter()
                .map(|n| (format!("{n}{suffix}"), 1.))
                .collect(),
        };
        for row in &mut pulse.spectra {
            row.calibration.use_qc_gain_coefficients = SavedField::Decoded { value: true };
        }
    }
    let authored = initial.export_project().unwrap();
    let mut hydrated = Session::default();
    hydrated.import_project(&authored).unwrap();
    // The selected library does not replace the saved owner baseline merely
    // because the inspector opens: its raw Z first coefficient would be .35.
    let opening = view(&mut hydrated, None, vec![]);
    check(&opening, "accepted_owner", XYZ);
    close(coefficient(&opening, "Z-H", "BL1-H"), 0.05);
    close(coefficient(&opening, "Z-A", "BL2-A"), 0.025);
    for (allow, temporary_h, temporary_a, applied_h, applied_a) in
        [(true, 0.25, 0.2, 0.25, 0.2), (false, 0.2, 0.25, 0.4, 0.125)]
    {
        let mut s = hydrated.clone();
        let mut req = request(&s, Some(8), vec![main(&s, 7, false), main(&s, 7, true)]);
        req["allow_different_control_gains"] = json!(allow);
        let draft = preview(&mut s, req.clone());
        let reference = &draft["reference"];
        assert_eq!(reference["basis"], "temporary_sources");
        // Independent ratios: .2*(10/8), .25*(8/10) when opening adaptation
        // is enabled; disabling it retains source7's QC1 coefficients.
        close(coefficient(reference, "X-H", "BL3-H"), temporary_h);
        close(coefficient(reference, "X-A", "BL3-A"), temporary_a);
        // Selecting own SC8 makes SC7 an alternate instead of the primary
        // label; this checks private opening conversion independently of the
        // merged primary column and final common-QC publication.
        let mut alternate_request = request(&s, Some(8), vec![self_choice(&s, 8, control(&s, 8))]);
        alternate_request["allow_different_control_gains"] = json!(allow);
        let alternate = preview(&mut s, alternate_request);
        for (output, detector, expected) in
            [("X-H", "BL3-H", temporary_h), ("X-A", "BL3-A", temporary_a)]
        {
            let donor = candidate(&alternate["reference"], output, "Live spectral control 7");
            assert_eq!(donor["basis"], "opening_source");
            close(candidate_value(donor, detector), expected);
        }
        req["base"] = draft["base"].clone();
        s.dispatch("apply_native_source_dialog", req).unwrap();
        let published = view(&mut s, None, vec![]);
        // Final owner fallback uses library QC2/3/4 and4/3/2 when disabled:
        // .2*(4/2)=.4 and .25*(2/4)=.125, distinct from temporary raw values.
        close(coefficient(&published, "X-H", "BL3-H"), applied_h);
        close(coefficient(&published, "X-A", "BL3-A"), applied_a);
    }
}

#[test]
fn unavailable_empty_owner_layout_does_not_block_reselecting_and_applying_sources() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("all-dyes-publish.ncf", dir.path());
    // Synthetic shared source names let unchecked complement semantics remove
    // every row of each dye. No archived NCF field or event is rewritten.
    let registry = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap();
    let mut selected = BTreeMap::new();
    for row in &mut registry.controls {
        row.source_name = format!("Synthetic shared {} source", row.dye);
        selected
            .entry(row.dye.clone())
            .or_insert(row.sample_id.clone());
    }
    let authored = s.export_project().unwrap();
    s = Session::default();
    s.import_project(&authored).unwrap();
    let bits = raw(&s);
    let actions = selected
        .values()
        .map(|id| {
            json!({"kind":"main",
        "selection":{"kind":"control","sample_id":id},"checked":false})
        })
        .collect();
    apply(&mut s, None, actions);
    assert!(s.spectral_specimens[0].config.sources.is_empty());
    let action = json!({"kind":"main","selection":{"kind":"control","sample_id":selected["X"]},"checked":true});
    let mut req = request(&s, None, vec![action]);
    let draft = preview(&mut s, req.clone());
    assert_eq!(draft["reference"]["available"], false);
    assert_eq!(draft["reference"]["read_only"], true);
    assert!(!draft["reference"]["reason"].as_str().unwrap().is_empty());
    req["base"] = draft["base"].clone();
    s.dispatch("apply_native_source_dialog", req).unwrap();
    let reopened = view(&mut s, None, vec![]);
    check(&reopened, "accepted_owner", &["X-H", "X-A"]);
    // Both same-named X controls become selected; the later SC8 row wins.
    close(coefficient(&reopened, "X-H", "BL3-H"), 0.4);
    close(coefficient(&reopened, "X-A", "BL3-A"), 0.45);
    assert_eq!(raw(&s), bits);
}

fn overlay_group<'a>(reference: &'a Value, output: &str) -> &'a Value {
    let overlay = &reference["overlay"];
    assert_eq!(overlay["available"], true);
    overlay["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["source_name"] == output)
        .unwrap_or_else(|| panic!("No alternate group for {output}: {overlay}"))
}
fn candidate<'a>(reference: &'a Value, output: &str, label: &str) -> &'a Value {
    overlay_group(reference, output)["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["label"] == label)
        .unwrap_or_else(|| panic!("Missing candidate {label}/{output}"))
}
fn candidate_value(candidate: &Value, detector: &str) -> f64 {
    assert_eq!(
        candidate["available"], true,
        "Candidate unavailable: {candidate}"
    );
    let i = candidate["detector_names"]
        .as_array()
        .unwrap()
        .iter()
        .position(|v| v == detector)
        .unwrap_or_else(|| panic!("Missing candidate detector {detector}: {candidate}"));
    candidate["values"][i].as_f64().unwrap()
}

#[test]
fn overlay_candidates_preserve_local_values_and_shared_identity_across_pulses() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let reference = view(&mut s, None, vec![]);
    assert_eq!(reference["overlay"]["default_enabled"], false);
    assert_eq!(
        reference["overlay"]["detector_names"],
        json!(["BL1-H", "BL2-H", "BL3-H", "BL1-A", "BL2-A", "BL3-A"])
    );
    // Z has no source VM and Y only one. Neither offers an alternate group.
    assert_eq!(reference["overlay"]["groups"].as_array().unwrap().len(), 2);
    for (output, family, detector, expected) in [
        ("X-H", "height", "BL3-H", [0.2, 0.4, 0.55]),
        ("X-A", "area", "BL3-A", [0.25, 0.45, 0.60]),
    ] {
        let group = overlay_group(&reference, output);
        assert_eq!(group["dye"], "X");
        assert_eq!(group["family"], family);
        let rows = group["candidates"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(
            rows.iter().map(|c| c["label"].clone()).collect::<Vec<_>>(),
            vec![
                json!("Live spectral control 7"),
                json!("Live spectral control 8"),
                json!("Authored library X")
            ]
        );
        for (i, row) in rows.iter().enumerate() {
            close(candidate_value(row, detector), expected[i]);
            assert_eq!(row["is_primary"], i == 0);
            assert_eq!(row["main_selected"], i == 0);
            assert_eq!(
                row["basis"],
                if i == 0 {
                    "displayed_reference"
                } else {
                    "opening_source"
                }
            );
            assert!(!row["id"].as_str().unwrap().is_empty());
            assert!(!row["source_key"].as_str().unwrap().is_empty());
        }
        assert_eq!(group["primary_candidate_id"], rows[0]["id"]);
        assert_eq!(rows[0]["selection"], control(&s, 7));
        assert_eq!(rows[1]["selection"], control(&s, 8));
        assert_eq!(
            rows[2]["selection"],
            json!({"kind":"library","setup_id":format!("ncf-library-101-0-{output}")})
        );
    }
    let mut keys = std::collections::BTreeSet::new();
    for label in [
        "Live spectral control 7",
        "Live spectral control 8",
        "Authored library X",
    ] {
        let h = candidate(&reference, "X-H", label);
        let a = candidate(&reference, "X-A", label);
        assert_eq!(h["source_key"], a["source_key"]);
        assert_ne!(h["id"], a["id"]);
        assert!(keys.insert(h["source_key"].as_str().unwrap()));
    }
    // A residual draft never replaces candidate reference coefficients.
    let edited = view(
        &mut s,
        None,
        vec![json!({"kind":"cell","source":"X-H","receiver":"Y-H","coefficient":0.27})],
    );
    assert_eq!(edited["overlay"], reference["overlay"]);
}

#[test]
fn overlay_primary_label_tracks_main_or_self_without_substituting_marker_local_values() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let own = view(&mut s, Some(7), vec![]);
    for (output, detector, library_value, local_value) in
        [("X-H", "BL3-H", 0.55, 0.2), ("X-A", "BL3-A", 0.60, 0.25)]
    {
        let selected = candidate(&own, output, "Authored library X");
        assert_eq!(selected["is_primary"], true);
        assert_eq!(selected["main_selected"], false);
        assert_eq!(selected["basis"], "displayed_reference");
        close(candidate_value(selected, detector), library_value);
        let main = candidate(&own, output, "Live spectral control 7");
        assert_eq!(main["is_primary"], false);
        assert_eq!(main["main_selected"], true);
        close(candidate_value(main, detector), local_value);
    }
    // Checking then unchecking the library checks BOTH same-dye controls.
    // Native chart marker is first sorted control7, but merge winner is last8.
    let actions = vec![
        json!({"kind":"main","selection":library(),"checked":true}),
        json!({"kind":"main","selection":library(),"checked":false}),
    ];
    let both = view(&mut s, None, actions);
    for (output, detector, value) in [("X-H", "BL3-H", 0.4), ("X-A", "BL3-A", 0.45)] {
        let marker = candidate(&both, output, "Live spectral control 7");
        let later = candidate(&both, output, "Live spectral control 8");
        assert_eq!(marker["main_selected"], true);
        assert_eq!(later["main_selected"], true);
        assert_eq!(marker["is_primary"], true);
        assert_eq!(later["is_primary"], false);
        close(candidate_value(marker, detector), value);
        close(coefficient(&both, output, detector), value);
    }
    // With control8 plus library selected, marker8 still displays library's
    // last-winner column instead of substituting control8's .4/.45 local row.
    let actions = vec![main(&s, 7, false)];
    let mixed = view(&mut s, None, actions);
    for (output, detector, value) in [("X-H", "BL3-H", 0.55), ("X-A", "BL3-A", 0.60)] {
        let marker = candidate(&mixed, output, "Live spectral control 8");
        assert_eq!(marker["is_primary"], true);
        close(candidate_value(marker, detector), value);
    }
}

#[test]
fn overlay_opening_gain_conversion_uses_scope_and_preference_before_any_source_action() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("source-order-calibration.ncf", dir.path());
    for (allow, h, a) in [(true, 0.8, 0.9), (false, 0.4, 0.45)] {
        let mut req = request(&s, None, vec![]);
        req["allow_different_control_gains"] = json!(allow);
        let p = preview(&mut s, req);
        let reference = &p["reference"];
        assert_eq!(reference["basis"], "accepted_owner");
        assert_xy(reference, 0.2, 0.25);
        close(
            candidate_value(
                candidate(reference, "X-H", "Live spectral control 8"),
                "BL3-H",
            ),
            h,
        );
        close(
            candidate_value(
                candidate(reference, "X-A", "Live spectral control 8"),
                "BL3-A",
            ),
            a,
        );
    }
    let own = view(&mut s, Some(8), vec![]);
    // Own acquisition gain200 keeps SC8 .4/.45, while accepted self7 is .1/.125.
    close(
        candidate_value(candidate(&own, "X-H", "Live spectral control 8"), "BL3-H"),
        0.4,
    );
    close(
        candidate_value(candidate(&own, "X-A", "Live spectral control 8"), "BL3-A"),
        0.45,
    );
    close(
        candidate_value(candidate(&own, "X-H", "Live spectral control 7"), "BL3-H"),
        0.1,
    );
    close(
        candidate_value(candidate(&own, "X-A", "Live spectral control 7"), "BL3-A"),
        0.125,
    );
    // Author an admitted multiple-selected state. SampleOrder is8,7 but
    // CompSetup is7,8: chart markers follow the latter, unlike source merges.
    let registry = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap()
        .rebuild
        .as_mut()
        .unwrap()
        .source_registry
        .as_mut()
        .unwrap();
    for row in &mut registry.controls {
        if row.dye == "X" {
            row.selected = true;
        }
    }
    let both = view(&mut s, None, vec![]);
    assert_eq!(
        candidate(&both, "X-H", "Live spectral control 7")["is_primary"],
        true
    );
    assert_eq!(
        candidate(&both, "X-H", "Live spectral control 8")["is_primary"],
        false
    );
}

#[test]
fn overlay_candidate_detector_mask_can_differ_from_primary_without_zero_fabrication() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let other = sample(&s, 8).id.clone();
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    native
        .owner_reference
        .height
        .as_mut()
        .unwrap()
        .channel_use_flags = Some(vec![true, true, false]);
    native
        .sources
        .get_mut(&other)
        .unwrap()
        .height
        .as_mut()
        .unwrap()
        .channel_use_flags = Some(vec![true, false, true]);
    let reference = view(&mut s, None, vec![]);
    assert!(!reference["detector_names"]
        .as_array()
        .unwrap()
        .contains(&json!("BL3-H")));
    assert!(reference["overlay"]["detector_names"]
        .as_array()
        .unwrap()
        .contains(&json!("BL3-H")));
    let own = candidate(&reference, "X-H", "Live spectral control 7");
    assert!(!own["detector_names"]
        .as_array()
        .unwrap()
        .contains(&json!("BL3-H")));
    let alternate = candidate(&reference, "X-H", "Live spectral control 8");
    assert_eq!(alternate["detector_names"], json!(["BL1-H", "BL3-H"]));
    assert_eq!(alternate["values"], json!([1., 0.4]));
    // Disabled BL2 is absent, rather than a made-up zero measurement.
    assert!(!alternate["detector_names"]
        .as_array()
        .unwrap()
        .contains(&json!("BL2-H")));
    close(
        candidate_value(
            candidate(&reference, "X-A", "Live spectral control 8"),
            "BL3-A",
        ),
        0.45,
    );
}

#[test]
fn unavailable_alternate_is_reported_without_blocking_accepted_primary_or_sibling_pulse() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    // Both pulse identities retain the same full native library row. Keep
    // that invariant while removing only its H spectrum values in each copy.
    for key in ["ncf-library-101-0-X-H", "ncf-library-101-0-X-A"] {
        native
            .libraries
            .get_mut(key)
            .unwrap()
            .height
            .as_mut()
            .unwrap()
            .spectra
            .iter_mut()
            .find(|row| row.parameter.as_deref() == Some("X-H"))
            .unwrap()
            .values = None;
    }
    let reference = view(&mut s, None, vec![]);
    check(&reference, "accepted_owner", XYZ);
    assert_xy(&reference, 0.2, 0.25);
    let missing = candidate(&reference, "X-H", "Authored library X");
    assert_eq!(missing["available"], false);
    assert!(!missing["reason"].as_str().unwrap().is_empty());
    assert!(missing["values"].is_null());
    close(
        candidate_value(candidate(&reference, "X-A", "Authored library X"), "BL3-A"),
        0.60,
    );
}

#[test]
fn fully_masked_primary_height_retains_reachable_alternate_height_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = imported("library-inactive-self.ncf", dir.path());
    let other = sample(&s, 8).id.clone();
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_mut()
        .unwrap();
    // Independent display masks: all owner height detectors are hidden, but
    // the private SC8 candidate still measures BL1-H and BL3-H.
    native
        .owner_reference
        .height
        .as_mut()
        .unwrap()
        .channel_use_flags = Some(vec![false, false, false]);
    native
        .sources
        .get_mut(&other)
        .unwrap()
        .height
        .as_mut()
        .unwrap()
        .channel_use_flags = Some(vec![true, false, true]);
    // Exercise the same serialized-project reader used by an authored browser
    // fixture; the edge must survive hydration, not only direct Session edits.
    let authored = s.export_project().unwrap();
    let mut hydrated = Session::default();
    hydrated.import_project(&authored).unwrap();
    assert_eq!(raw(&hydrated), raw(&s));
    s = hydrated;
    let native = s.spectral_specimens[0]
        .config
        .native_projection
        .as_ref()
        .unwrap();
    assert_eq!(
        native
            .owner_reference
            .height
            .as_ref()
            .unwrap()
            .channel_use_flags,
        Some(vec![false, false, false])
    );
    assert_eq!(
        native.sources[&other]
            .height
            .as_ref()
            .unwrap()
            .channel_use_flags,
        Some(vec![true, false, true])
    );
    let reference = view(&mut s, None, vec![]);
    assert_eq!(reference["available"], true);
    assert_eq!(reference["basis"], "accepted_owner");
    assert_eq!(reference["source_names"], json!(XYZ));
    assert_eq!(
        reference["detector_names"],
        json!(["BL1-A", "BL2-A", "BL3-A"])
    );
    assert_eq!(reference["matrix"].as_array().unwrap().len(), 3);
    close(coefficient(&reference, "X-A", "BL3-A"), 0.25);
    assert_eq!(reference["overlay"]["available"], true);
    assert_eq!(
        reference["overlay"]["detector_names"],
        json!(["BL1-H", "BL2-H", "BL3-H", "BL1-A", "BL2-A", "BL3-A"])
    );
    let primary = candidate(&reference, "X-H", "Live spectral control 7");
    assert_eq!(primary["is_primary"], true);
    assert_eq!(primary["available"], true);
    assert_eq!(primary["detector_names"], json!([]));
    assert_eq!(primary["values"], json!([]));
    let alternate = candidate(&reference, "X-H", "Live spectral control 8");
    assert_eq!(alternate["basis"], "opening_source");
    assert_eq!(alternate["is_primary"], false);
    assert_eq!(alternate["detector_names"], json!(["BL1-H", "BL3-H"]));
    assert_eq!(alternate["values"], json!([1., 0.4]));
    close(
        candidate_value(
            candidate(&reference, "X-A", "Live spectral control 8"),
            "BL3-A",
        ),
        0.45,
    );
    // view() independently compares the serialized scientific snapshot, raw
    // event bits and history length before/after the real preview dispatch.
    assert_eq!(view(&mut s, None, vec![]), reference);
}
