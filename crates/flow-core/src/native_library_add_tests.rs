use super::*;
use crate::ncf_library_metadata::NativeLibraryTimestamp;
use serde_json::json;

fn decoded<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn record(id: &str) -> NativeLibraryRecord {
    let time = NativeLibraryTimestamp::from_nrbf(638_000_000_001_234_567).unwrap();
    serde_json::from_value(json!({
        "id":id,"revision":3,"title":"Authored donor","dye":"X","source_name":"Donor X","is_unstained":false,
        "reference":{
            "calibration":{"laser_power_percentages":{"status":"null"}},
            "height":{"channels":["BL1","BL2"],"channel_parameters":["BL1-H","BL2-H"],
                "channel_use_flags":[true,false],"channel_parameter_qc_gain_coefficients":{"status":"decoded","value":{"BL1-H":2.0,"BL2-H":3.0}},
                "spectra":[{"dye":"X","parameter":"X-H","values":[-0.5,-0.0],"normalize_channel":"BL1","emission_channel":"BL2","auto_fluorescence":false,"unstained_owner":null,"archived_metadata_fields":[]}],
                "backgrounds":[],"archived_metadata_fields":[]},
            "area":null,"disabled_dyes":[],"unstained_controls":{},"active_unstained_owner":null,"archived_metadata_fields":[]
        },
        "emission":{"status":"missing"},"instrument":{"status":"missing"},
        "import_instrument":{"status":"decoded","value":{"full":{"status":"missing"},"lite":{"status":"decoded","value":{
            "kind":"lite","novo_cyte_type":{"status":"decoded","value":2},"advanteon_type":{"status":"decoded","value":1},
            "config_name":{"status":"decoded","value":"UVBYR"},"for_cyte2":{"status":"missing"},"system_information":{"status":"missing"},
            "serial_number":{"status":"decoded","value":"SN1"},"laser_config":{"status":"missing"},"unprojected_fields":[]}}}},
        "catalog":{"source":{"status":"decoded","value":{
            "source_name":{"status":"decoded","value":"Donor X"},"acquisition_time":{"status":"decoded","value":time},
            "display_name":{"status":"decoded","value":"X display"},"marker":{"status":"decoded","value":"CD1"},
            "control_type":{"status":"decoded","value":0},"note":{"status":"decoded","value":"source note"}
        }},"is_standard":false,"created_at":null},
        "origin":{"sample_id":"owner","sample_name":"Owner","identity":{"kind":"library","group_id":"original-group"},"owner_acquisition":null}
    })).unwrap()
}
fn meta_mut(r: &mut NativeLibraryRecord) -> &mut NativeLibrarySourceMetadata {
    match &mut r.catalog.as_mut().unwrap().source {
        SavedField::Decoded { value } => value,
        _ => panic!(),
    }
}
fn instrument_mut(r: &mut NativeLibraryRecord) -> &mut SavedImportInstrument {
    match r.import_instrument.as_mut().unwrap() {
        SavedField::Decoded { value } => match &mut value.lite {
            SavedField::Decoded { value } => value,
            _ => panic!(),
        },
        _ => panic!(),
    }
}
fn request(
    existing: Vec<NativeLibraryRecord>,
    incoming: Vec<NativeLibraryRecord>,
) -> NativeLibraryAddRequest {
    NativeLibraryAddRequest {
        existing,
        candidates: incoming
            .into_iter()
            .enumerate()
            .map(|(i, record)| NativeLibraryAddCandidate {
                candidate_id: format!("fresh-{i}"),
                record,
            })
            .collect(),
        scope: NativeLibraryAddScope::Specimen,
        decisions: vec![],
        created_at: "2026-10-15T12:34:56.000Z".into(),
        profile: Default::default(),
    }
}
fn decide(req: &mut NativeLibraryAddRequest, i: usize, replace: bool, repeat: bool) {
    req.decisions.push(NativeLibraryAddDecision {
        candidate_id: format!("fresh-{i}"),
        replace,
        apply_to_similar: repeat,
    });
}
#[test]
fn initial_catalog_only_inserts_both_and_never_mutates_scientific_words() {
    let incoming = record("source-snapshot");
    let raw = serde_json::to_string(&incoming.reference).unwrap();
    let request = request(vec![], vec![incoming.clone(), incoming.clone()]);
    let result = plan(request).unwrap();
    assert_eq!(result.entries.len(), 2);
    assert_eq!(
        result.actions.iter().map(|a| a.outcome).collect::<Vec<_>>(),
        vec![NativeLibraryAddOutcome::Add; 2]
    );
    for (i, r) in result.entries.iter().enumerate() {
        assert_eq!(r.id, format!("fresh-{i}"));
        assert_eq!(r.revision, 1);
        assert_eq!(serde_json::to_string(&r.reference).unwrap(), raw);
        assert_eq!(
            r.reference.height.as_ref().unwrap().spectra[0]
                .values
                .as_ref()
                .unwrap()[1]
                .to_bits(),
            (-0.0f64).to_bits()
        );
    }
    assert_eq!(incoming.id, "source-snapshot");
}
#[test]
fn exact_duplicates_still_prompt_and_stop_at_first_prompt() {
    let a = record("old");
    let result = plan(request(vec![a.clone()], vec![a.clone(), a])).unwrap();
    assert_eq!(result.actions.len(), 1);
    assert_eq!(result.unresolved, 2);
    assert_eq!(result.blocked, 0);
    assert_eq!(
        result.actions[0].outcome,
        NativeLibraryAddOutcome::NeedsDecision
    );
    assert_eq!(result.next_prompt.unwrap().existing.id, "old");
}
#[test]
fn matching_ignores_config_defect_and_mutable_fields_but_preserves_old_exact_timestamp() {
    let old = record("old");
    let mut incoming = old.clone();
    incoming.title = "changed title".into();
    incoming.revision = 70;
    incoming.dye = "x".into();
    meta_mut(&mut incoming).source_name = decoded(" \tdonor x\n\r ".into());
    meta_mut(&mut incoming).acquisition_time =
        decoded(NativeLibraryTimestamp::from_nrbf((1u64 << 62) + 638_000_000_009_999_999).unwrap());
    meta_mut(&mut incoming).marker = decoded("Changed marker".into());
    instrument_mut(&mut incoming).config_name = decoded("Completely different".into());
    let mut req = request(vec![old.clone()], vec![incoming.clone()]);
    decide(&mut req, 0, true, false);
    let result = plan(req).unwrap();
    let r = &result.entries[0];
    assert_eq!(result.actions[0].outcome, NativeLibraryAddOutcome::Replace);
    assert_eq!(r.id, "old");
    assert_eq!(r.revision, 4);
    assert_eq!(
        metadata(r).unwrap().acquisition_time,
        metadata(&old).unwrap().acquisition_time
    );
    assert_eq!(
        metadata(r).unwrap().marker,
        metadata(&incoming).unwrap().marker
    );
    assert_eq!(r.reference, incoming.reference);
}
#[test]
fn first_initial_match_remains_authority_across_repeated_updates() {
    let old = record("first");
    let mut second = old.clone();
    second.id = "second".into();
    let mut a = old.clone();
    a.title = "incoming A".into();
    let mut b = a.clone();
    b.title = "incoming B".into();
    let mut req = request(vec![old, second.clone()], vec![a, b]);
    decide(&mut req, 0, true, true);
    let result = plan(req).unwrap();
    assert_eq!(result.entries[0].title, "incoming B");
    assert_eq!(result.entries[0].revision, 5);
    assert_eq!(result.entries[1], second);
    assert!(result
        .actions
        .iter()
        .all(|a| a.matched_id.as_deref() == Some("first")));
}
#[test]
fn specimen_repeat_decisions_are_separate_and_ordinary_rows_run_first() {
    let a = record("ordinary");
    let mut u = record("unstained");
    u.is_unstained = true;
    meta_mut(&mut u).source_name = SavedField::Missing; // ignored for unstained key
    let mut req = request(vec![a.clone(), u.clone()], vec![u.clone(), a.clone(), a, u]);
    decide(&mut req, 1, false, true);
    let result = plan(req).unwrap();
    assert_eq!(
        result
            .actions
            .iter()
            .map(|a| a.candidate_id.as_str())
            .collect::<Vec<_>>(),
        vec!["fresh-1", "fresh-2", "fresh-0"]
    );
    assert_eq!(result.actions[0].outcome, NativeLibraryAddOutcome::Skip);
    assert_eq!(result.actions[1].outcome, NativeLibraryAddOutcome::Skip);
    assert_eq!(
        result.next_prompt.unwrap().kind,
        NativeLibraryAddKind::Unstained
    );
    assert_eq!(result.unresolved, 2);
}
#[test]
fn sample_repeat_cache_is_shared_between_kinds() {
    let a = record("ordinary");
    let mut u = record("unstained");
    u.is_unstained = true;
    let mut req = request(vec![a.clone(), u.clone()], vec![u, a]);
    req.scope = NativeLibraryAddScope::Sample;
    decide(&mut req, 0, false, true);
    let result = plan(req).unwrap();
    assert_eq!(result.unresolved, 0);
    assert!(result
        .actions
        .iter()
        .all(|a| a.outcome == NativeLibraryAddOutcome::Skip));
    assert_eq!(result.actions[0].kind, NativeLibraryAddKind::Unstained);
}
#[test]
fn unknown_before_first_match_blocks_but_known_difference_excludes_and_later_unknown_is_irrelevant()
{
    let old = record("match");
    let mut unknown = record("unknown");
    unknown.catalog = None;
    let result = plan(request(
        vec![unknown.clone(), old.clone()],
        vec![old.clone()],
    ))
    .unwrap();
    assert_eq!(result.blocked, 1);
    assert_eq!(
        result.actions[0].outcome,
        NativeLibraryAddOutcome::Unavailable
    );
    let result = plan(request(
        vec![old.clone(), unknown.clone()],
        vec![old.clone()],
    ))
    .unwrap();
    assert!(result.next_prompt.is_some());
    unknown.dye = "Other".into();
    let result = plan(request(vec![unknown, old.clone()], vec![old.clone()])).unwrap();
    assert!(result.next_prompt.is_some());
    let mut missing = old;
    missing.catalog = None;
    assert_eq!(plan(request(vec![], vec![missing])).unwrap().blocked, 1);
}
#[test]
fn standard_private_add_truth_table_differs_from_public_vm_helper() {
    for old_standard in [false, true] {
        for new_standard in [false, true] {
            for conflict in [false, true] {
                let mut old = record("old");
                old.catalog.as_mut().unwrap().is_standard = old_standard;
                let mut incoming = old.clone();
                incoming.catalog.as_mut().unwrap().is_standard = new_standard;
                let mut initial = vec![old];
                if conflict {
                    let mut other = record("conflict");
                    other.catalog.as_mut().unwrap().is_standard = true;
                    meta_mut(&mut other).source_name =
                        decoded("Different acquisition source".into());
                    initial.push(other);
                }
                let mut req = request(initial, vec![incoming]);
                decide(&mut req, 0, true, false);
                let result = plan(req).unwrap();
                assert_eq!(
                    result.entries[0].catalog.as_ref().unwrap().is_standard,
                    if old_standard {
                        !conflict
                    } else {
                        new_standard
                    },
                    "old={old_standard} new={new_standard} conflict={conflict}"
                );
            }
        }
    }
}
#[test]
fn unknown_standard_conflict_blocks_only_when_it_can_change_outcome() {
    let mut old = record("old");
    old.catalog.as_mut().unwrap().is_standard = true;
    let mut possible = record("possible");
    possible.catalog.as_mut().unwrap().is_standard = true;
    meta_mut(&mut possible).source_name = decoded("not duplicate".into());
    meta_mut(&mut possible).marker = SavedField::Missing;
    let mut req = request(vec![old.clone(), possible.clone()], vec![old.clone()]);
    decide(&mut req, 0, true, false);
    assert_eq!(plan(req).unwrap().blocked, 1);
    possible.dye = "Other".into();
    let mut req = request(vec![old.clone(), possible], vec![old]);
    decide(&mut req, 0, true, false);
    assert_eq!(plan(req).unwrap().blocked, 0);
}
#[test]
fn laser_key_prefers_height_ignores_config_and_distinguishes_percentage() {
    let mut r = record("r");
    let mut area = r.reference.height.clone().unwrap();
    area.channels = vec!["RL1".into(), "UV1".into()];
    r.reference.area = Some(area);
    assert_eq!(checked_lasers(&r).unwrap(), "B");
    r.reference.height.as_mut().unwrap().channels = vec!["RL1".into(), "UV1".into()];
    r.reference.calibration.laser_power_percentages = decoded(BTreeMap::from([
        ("nm640".into(), 0.5),
        ("nm349".into(), 0.125),
    ]));
    assert_eq!(checked_lasers(&r).unwrap(), "UV-12.5%, R-50%");
    r.reference.calibration.laser_power_percentages = SavedField::Missing;
    assert!(checked_lasers(&r).is_err());
    assert_eq!(channel_laser("309").unwrap(), 1);
    assert_eq!(channel_laser("9999").unwrap(), 2);
    assert!(channel_laser("BL999").is_err());
    assert_eq!(percentage_text(-0.0).unwrap(), "0");
    assert!(percentage_text(100.0 / 3.0).is_err());
}
#[test]
fn display_family_depends_on_explicit_edition_and_unsupported_casing_blocks() {
    let a = record("a");
    let mut b = a.clone();
    instrument_mut(&mut b).novo_cyte_type = decoded(6);
    assert!(matches!(duplicate(&a, &b, &Default::default()), Truth::Yes));
    let profile = NativeLibraryAddProfile {
        edition: InstrumentEdition::ClinicalOther,
        culture: NativeLibraryAddCulture::EnUs,
    };
    assert!(matches!(duplicate(&a, &b, &profile), Truth::No));
    assert_eq!(uppercase("中文 abc").unwrap(), "中文 ABC");
    assert!(uppercase("Turkish ı").is_err());
    b.dye = "ß".into();
    assert_eq!(plan(request(vec![], vec![b])).unwrap().blocked, 1);
}
#[test]
fn unstained_persists_native_metadata_defaults_and_rejects_bad_ids() {
    let mut u = record("u");
    u.is_unstained = true;
    u.catalog.as_mut().unwrap().is_standard = true;
    let before = metadata(&u).unwrap().clone();
    let result = plan(request(vec![], vec![u.clone()])).unwrap();
    assert!(!result.entries[0].catalog.as_ref().unwrap().is_standard);
    let persisted = metadata(&result.entries[0]).unwrap();
    assert_eq!(persisted.acquisition_time, before.acquisition_time);
    assert_eq!(persisted.note, before.note);
    assert_eq!(persisted.source_name, decoded(String::new()));
    assert_eq!(persisted.marker, decoded(String::new()));
    assert_eq!(persisted.display_name, decoded(String::new()));
    let mut req = request(vec![u.clone()], vec![u]);
    req.candidates[0].candidate_id = "u".into();
    assert!(plan(req).is_err());
    let mut req = request(vec![], vec![record("a")]);
    req.created_at = "not a timestamp".into();
    assert!(plan(req).is_err());
}
#[test]
fn request_schema_rejects_unknown_profile_and_decision_fields() {
    let req = request(vec![], vec![record("a")]);
    let mut wire = serde_json::to_value(req).unwrap();
    wire["profile"]["culture"] = json!("tr_tr");
    assert!(serde_json::from_value::<NativeLibraryAddRequest>(wire.clone()).is_err());
    wire["profile"]["culture"] = json!("en_us");
    wire["decisions"] =
        json!([{"candidate_id":"fresh-0","replace":true,"apply_to_similar":true,"invented":true}]);
    assert!(serde_json::from_value::<NativeLibraryAddRequest>(wire).is_err());
}

#[test]
fn full_zero_uses_historical_repair_but_lite_zero_and_unknown_use_native_display_fallback() {
    let mut lite = record("lite");
    instrument_mut(&mut lite).novo_cyte_type = decoded(0);
    assert_eq!(family(&lite, &Default::default()).unwrap(), 1);
    instrument_mut(&mut lite).novo_cyte_type = decoded(999);
    assert_eq!(family(&lite, &Default::default()).unwrap(), 1);
    let mut full = record("full");
    let SavedField::Decoded { value: context } = full.import_instrument.as_mut().unwrap() else {
        panic!()
    };
    context.full = std::mem::replace(&mut context.lite, SavedField::Null);
    let SavedField::Decoded { value: i } = &mut context.full else {
        panic!()
    };
    i.kind = SavedImportInstrumentKind::Full;
    i.novo_cyte_type = decoded(0);
    i.for_cyte2 = decoded(true);
    assert_eq!(family(&full, &Default::default()).unwrap(), 2);
}

#[test]
fn full_explicit_null_config_getter_is_readable_but_lite_null_is_unknown() {
    let mut lite = record("lite");
    instrument_mut(&mut lite).config_name = SavedField::Null;
    assert!(config_readable(&lite).is_err());
    let mut full = lite.clone();
    let SavedField::Decoded { value: context } = full.import_instrument.as_mut().unwrap() else {
        panic!()
    };
    context.full = std::mem::replace(&mut context.lite, SavedField::Null);
    let SavedField::Decoded { value: i } = &mut context.full else {
        panic!()
    };
    i.kind = SavedImportInstrumentKind::Full;
    assert!(config_readable(&full).is_ok());
}

#[test]
fn persisted_metadata_normalizes_native_fields_and_readback_matches_its_normalized_source() {
    let mut incoming = record("incoming");
    meta_mut(&mut incoming).source_name = SavedField::Null;
    meta_mut(&mut incoming).marker = SavedField::Null;
    meta_mut(&mut incoming).display_name = SavedField::Null;
    meta_mut(&mut incoming).note = decoded("a\r\nb\rc".into());
    let inserted = plan(request(vec![], vec![incoming.clone()])).unwrap();
    assert_eq!(inserted.blocked, 0);
    let saved = &inserted.entries[0];
    let m = metadata(saved).unwrap();
    assert_eq!(m.source_name, decoded(String::new()));
    assert_eq!(m.marker, decoded(String::new()));
    assert_eq!(m.display_name, decoded(String::new()));
    assert_eq!(m.note, decoded("a\nbc".into()));
    // Native null != empty while matching the *next* incoming row.
    let mut next_req = request(inserted.entries.clone(), vec![incoming.clone()]);
    next_req.candidates[0].candidate_id = "next-id".into();
    let next = plan(next_req).unwrap();
    assert_eq!(next.actions[0].outcome, NativeLibraryAddOutcome::Add);
    meta_mut(&mut incoming).source_name = decoded(String::new());
    let mut req = request(inserted.entries, vec![incoming]);
    req.candidates[0].candidate_id = "another-fresh-id".into();
    assert_eq!(
        plan(req).unwrap().actions[0].outcome,
        NativeLibraryAddOutcome::NeedsDecision
    );
}
#[test]
fn null_or_unknown_note_blocks_writes_but_keep_needs_no_persistence() {
    let old = record("old");
    for note in [SavedField::Null, SavedField::Missing] {
        let mut incoming = old.clone();
        meta_mut(&mut incoming).note = note;
        assert_eq!(
            plan(request(vec![], vec![incoming.clone()]))
                .unwrap()
                .blocked,
            1
        );
        let mut req = request(vec![old.clone()], vec![incoming]);
        decide(&mut req, 0, false, false);
        let kept = plan(req).unwrap();
        assert_eq!(kept.blocked, 0);
        assert_eq!(kept.actions[0].outcome, NativeLibraryAddOutcome::Skip);
    }
}

#[test]
fn null_serial_persists_empty_row_column_without_overwriting_source_instrument() {
    let mut incoming = record("incoming");
    instrument_mut(&mut incoming).serial_number = SavedField::Null;
    let original = serde_json::to_string(&incoming.import_instrument).unwrap();
    let inserted = plan(request(vec![], vec![incoming.clone()])).unwrap();
    assert_eq!(inserted.blocked, 0);
    let saved = &inserted.entries[0];
    assert_eq!(
        saved.catalog.as_ref().unwrap().serial_number,
        Some(decoded(String::new()))
    );
    assert_eq!(
        serde_json::to_string(&saved.import_instrument).unwrap(),
        original
    );
    assert!(matches!(
        duplicate(saved, &incoming, &Default::default()),
        Truth::No
    ));
    incoming.catalog.as_mut().unwrap().serial_number = Some(decoded(String::new()));
    assert!(matches!(
        duplicate(saved, &incoming, &Default::default()),
        Truth::Yes
    ));
    let old_time = metadata(saved).unwrap().acquisition_time.clone();
    let mut req = request(inserted.entries, vec![incoming]);
    req.candidates[0].candidate_id = "replace-insert".into();
    req.decisions.push(NativeLibraryAddDecision {
        candidate_id: "replace-insert".into(),
        replace: true,
        apply_to_similar: false,
    });
    let replaced = plan(req).unwrap();
    assert_eq!(
        replaced.actions[0].outcome,
        NativeLibraryAddOutcome::Replace
    );
    assert_eq!(
        metadata(&replaced.entries[0]).unwrap().acquisition_time,
        old_time
    );
    assert_eq!(
        replaced.entries[0].catalog.as_ref().unwrap().serial_number,
        Some(decoded(String::new()))
    );
    assert_eq!(
        serde_json::to_string(&replaced.entries[0].import_instrument).unwrap(),
        original
    );
}

fn a10_record(id: &str) -> NativeLibraryRecord {
    use crate::ncf_acquisition_instrument::SavedInstrumentPower;
    use crate::ncf_import_instrument::{SavedImportLaser, SavedImportLaserConfig};
    let mut r = record(id);
    r.reference.calibration.laser_powers = SavedField::Null;
    r.reference.calibration.laser_power_percentages =
        decoded(BTreeMap::from([("nm488".into(), 0.5)]));
    let i = instrument_mut(&mut r);
    i.novo_cyte_type = decoded(5);
    i.laser_config = decoded(SavedImportLaserConfig {
        rows: decoded(
            [
                (0, SavedInstrumentPower::Nan),
                (1, SavedInstrumentPower::Finite { value: 90.0 }),
                (2, SavedInstrumentPower::Finite { value: -2.0 }),
                (3, SavedInstrumentPower::Finite { value: 77.0 }),
                (4, SavedInstrumentPower::Finite { value: 25.0 }),
            ]
            .into_iter()
            .map(|(id, power)| {
                decoded(SavedImportLaser {
                    id: decoded(id),
                    location: decoded(id + 1),
                    power: decoded(power),
                    unprojected_fields: vec![],
                })
            })
            .collect(),
        ),
        unprojected_fields: vec![],
    });
    let h = r.reference.height.as_mut().unwrap();
    h.channels = vec!["BL1".into(), "UV1".into()];
    h.channel_parameters = vec!["BL1-H".into(), "UV1-H".into()];
    h.spectra[0].normalize_channel = Some("BL1".into());
    h.spectra[0].emission_channel = Some("UV1".into());
    let mut a = h.clone();
    a.channels = vec!["VSSC".into(), "RL1".into()];
    a.channel_parameters = vec!["VSSC-A".into(), "RL1-A".into()];
    a.spectra[0].parameter = Some("X-A".into());
    a.spectra[0].normalize_channel = Some("VSSC".into());
    a.spectra[0].emission_channel = Some("RL1".into());
    r.reference.area = Some(a);
    r
}
fn make_full(r: &mut NativeLibraryRecord, firmware: Option<&str>) {
    let SavedField::Decoded { value: context } = r.import_instrument.as_mut().unwrap() else {
        panic!()
    };
    context.full = std::mem::replace(&mut context.lite, SavedField::Null);
    let SavedField::Decoded { value: i } = &mut context.full else {
        panic!()
    };
    i.kind = SavedImportInstrumentKind::Full;
    let mut info = vec![None; 7];
    info[6] = firmware.map(str::to_owned);
    i.system_information = decoded(info);
}
#[test]
fn a10_lite_readback_reconstructs_independent_expected_powers_from_both_pulses() {
    let r = a10_record("a10");
    let original = serde_json::to_string(&r).unwrap();
    let (powers, percentages) = a10::powers(&r).unwrap().unwrap();
    assert_eq!(
        powers,
        decoded(BTreeMap::from([
            ("nm349".into(), 20.0),
            ("nm405".into(), 130.0),
            ("nm488".into(), 90.0),
            ("nm640".into(), 120.0)
        ]))
    );
    assert_eq!(
        percentages,
        decoded(BTreeMap::from([
            ("nm349".into(), 1.0),
            ("nm405".into(), 1.0),
            ("nm488".into(), 1.0),
            ("nm640".into(), 1.0)
        ]))
    );
    assert_eq!(checked_lasers(&r).unwrap(), "UV, B-50%");
    assert_eq!(catalog_checked_lasers(&r).unwrap(), "UV, B");
    let persisted = plan(request(vec![], vec![r.clone()])).unwrap();
    assert_eq!(persisted.blocked, 0);
    let mut restored_science = persisted.entries[0].reference.clone();
    restored_science.calibration.laser_powers = r.reference.calibration.laser_powers.clone();
    restored_science.calibration.laser_power_percentages =
        r.reference.calibration.laser_power_percentages.clone();
    assert_eq!(
        serde_json::to_string(&restored_science).unwrap(),
        serde_json::to_string(&r.reference).unwrap()
    );
    assert_eq!(serde_json::to_string(&r).unwrap(), original);
    // Readback keys use the callback, whereas a freshly captured candidate
    // still uses the source percentage before its later persistence callback.
    assert!(matches!(
        catalog_duplicate(&r, &r, &Default::default()),
        Truth::No
    ));
    let mut candidate = r.clone();
    candidate.reference.calibration.laser_power_percentages = SavedField::Null;
    assert!(matches!(
        catalog_duplicate(&r, &candidate, &Default::default()),
        Truth::Yes
    ));
}
#[test]
fn a10_full_firmware_and_full_over_lite_precedence_are_exact() {
    let mut full = a10_record("full");
    make_full(&mut full, Some("5.1.9"));
    assert!(a10::powers(&full).unwrap().is_none());
    let mut newer = a10_record("newer");
    make_full(&mut newer, Some("5.2.0"));
    assert!(a10::powers(&newer).unwrap().is_some());
    let mut no_version = a10_record("none");
    make_full(&mut no_version, None);
    assert!(a10::powers(&no_version).unwrap().is_some());
    let SavedField::Decoded { value: context } = full.import_instrument.as_mut().unwrap() else {
        panic!()
    };
    let SavedField::Decoded {
        value: other_context,
    } = a10_record("lite").import_instrument.unwrap()
    else {
        panic!()
    };
    context.lite = other_context.lite;
    assert!(
        a10::powers(&full).unwrap().is_none(),
        "full old-A10 wins over Lite A10"
    );
    let SavedField::Decoded { value: context } = full.import_instrument.as_mut().unwrap() else {
        panic!()
    };
    let SavedField::Decoded { value: i } = &mut context.full else {
        panic!()
    };
    i.novo_cyte_type = decoded(2);
    assert!(
        a10::powers(&full).unwrap().is_none(),
        "non-A10 full suppresses Lite A10 callback"
    );
}
#[test]
fn a10_missing_dependencies_fail_explicitly_but_known_non_null_power_map_bypasses_callback() {
    let mut r = a10_record("a10");
    instrument_mut(&mut r).laser_config = SavedField::Missing;
    assert!(a10::powers(&r).unwrap_err().contains("laser configuration"));
    r.reference.calibration.laser_powers = decoded(BTreeMap::new());
    assert!(a10::powers(&r).unwrap().is_none());
    let mut r = a10_record("a10");
    r.reference.area = None;
    assert!(a10::powers(&r).unwrap_err().contains("AreaRefSpectra"));
    let mut r = a10_record("a10");
    r.reference.height.as_mut().unwrap().channels[0] = "SSC".into();
    assert!(a10::powers(&r).unwrap_err().contains("trigger locations"));
    make_full(&mut r, Some("5.2.0"));
    let (powers, _) = a10::powers(&r).unwrap().unwrap();
    // Full A10 OnDeserialized sets trigger location 3, whose saved laser here
    // is nm640, not the default blue fluorescence laser.
    assert_eq!(
        powers,
        decoded(BTreeMap::from([
            ("nm349".into(), 20.0),
            ("nm405".into(), 130.0),
            ("nm640".into(), 120.0)
        ]))
    );
}
#[test]
fn a10_selected_duplicate_laser_dictionary_is_unavailable_and_unselected_is_ignored() {
    let mut r = a10_record("a10");
    let SavedField::Decoded { value: config } = &mut instrument_mut(&mut r).laser_config else {
        panic!()
    };
    let SavedField::Decoded { value: rows } = &mut config.rows else {
        panic!()
    };
    rows.push(rows[3].clone());
    assert!(
        a10::powers(&r).is_ok(),
        "unselected yellow duplicates are filtered before ToDictionary"
    );
    let SavedField::Decoded { value: config } = &mut instrument_mut(&mut r).laser_config else {
        panic!()
    };
    let SavedField::Decoded { value: rows } = &mut config.rows else {
        panic!()
    };
    rows.push(rows[1].clone());
    assert!(a10::powers(&r).unwrap_err().contains("Duplicate selected"));
}

#[test]
fn old_full_catalog_matches_before_post_save_lite_callback_then_reads_back_default_powers() {
    let mut old = a10_record("old-full");
    make_full(&mut old, Some("5.1.9"));
    assert_eq!(catalog_checked_lasers(&old).unwrap(), "UV, B-50%");
    assert!(matches!(
        catalog_duplicate(&old, &old, &Default::default()),
        Truth::Yes
    ));
    let preview = plan(request(vec![old.clone()], vec![old.clone()])).unwrap();
    assert_eq!(
        preview.actions[0].outcome,
        NativeLibraryAddOutcome::NeedsDecision
    );
    let mut req = request(vec![old.clone()], vec![old.clone()]);
    decide(&mut req, 0, true, false);
    let persisted = plan(req).unwrap();
    assert_eq!(persisted.blocked, 0);
    let saved = &persisted.entries[0];
    assert_eq!(
        saved.reference.calibration.laser_powers,
        decoded(BTreeMap::from([
            ("nm349".into(), 20.0),
            ("nm405".into(), 130.0),
            ("nm488".into(), 90.0),
            ("nm640".into(), 120.0)
        ]))
    );
    assert_eq!(catalog_checked_lasers(saved).unwrap(), "UV, B");
    assert_eq!(saved.import_instrument, old.import_instrument);
    assert!(matches!(
        catalog_duplicate(saved, &old, &Default::default()),
        Truth::No
    ));
}
#[test]
fn insertion_uses_persisted_lite_while_replace_clone_runs_full_callback_first() {
    let mut old = a10_record("old");
    make_full(&mut old, Some("5.1.9"));
    let mut incoming = a10_record("incoming");
    let lite = match &incoming.import_instrument {
        Some(SavedField::Decoded { value }) => value.lite.clone(),
        _ => panic!(),
    };
    make_full(&mut incoming, Some("5.2.0"));
    let Some(SavedField::Decoded { value: context }) = &mut incoming.import_instrument else {
        panic!()
    };
    context.lite = lite;
    let SavedField::Decoded { value: full } = &mut context.full else {
        panic!()
    };
    let SavedField::Decoded { value: config } = &mut full.laser_config else {
        panic!()
    };
    let SavedField::Decoded { value: rows } = &mut config.rows else {
        panic!()
    };
    let SavedField::Decoded { value: blue } = &mut rows[1] else {
        panic!()
    };
    blue.power =
        decoded(crate::ncf_acquisition_instrument::SavedInstrumentPower::Finite { value: 110.0 });
    let insert = plan(request(vec![], vec![incoming.clone()])).unwrap();
    assert_eq!(insert.blocked, 0);
    let SavedField::Decoded { value: powers } =
        &insert.entries[0].reference.calibration.laser_powers
    else {
        panic!()
    };
    assert_eq!(
        powers["nm488"], 90.0,
        "insert references bypass SerializableClone"
    );
    let mut req = request(vec![old], vec![incoming]);
    decide(&mut req, 0, true, false);
    let replace = plan(req).unwrap();
    assert_eq!(replace.blocked, 0);
    let SavedField::Decoded { value: powers } =
        &replace.entries[0].reference.calibration.laser_powers
    else {
        panic!()
    };
    assert_eq!(
        powers["nm488"], 110.0,
        "replacement clone full callback precedes Lite DB readback"
    );
}
