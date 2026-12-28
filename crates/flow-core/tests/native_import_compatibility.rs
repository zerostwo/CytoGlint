//! Independent truth tables from retained native import predicates. These are
//! synthetic read-only preflight checks, not evidence of a Windows dialog run.
use flow_core::{
    native_import_compatibility::{
        evaluate, CheckStatus, ImportCandidate, ImportCompatibility, ImportOptions, ImportTarget,
        InstrumentEdition,
    },
    native_library::NativeLibraryRecord,
    ncf_import_channels::NativeImportChannels,
    ncf_import_instrument::{
        SavedImportInstrument, SavedImportInstrumentContext, SavedImportInstrumentKind,
    },
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferencePulse, SavedReferenceSpectra},
};
use serde_json::json;
use std::collections::BTreeMap;

fn d<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn map(items: &[(&str, f64)]) -> SavedField<BTreeMap<String, f64>> {
    d(items.iter().map(|(k, v)| ((*k).into(), *v)).collect())
}
fn instrument(kind: SavedImportInstrumentKind, ty: i32, sub: i32) -> SavedImportInstrument {
    SavedImportInstrument {
        kind,
        novo_cyte_type: d(ty),
        advanteon_type: d(sub),
        config_name: d("UVBYR".into()),
        for_cyte2: d(false),
        system_information: SavedField::Missing,
        serial_number: d("source-serial".into()),
        laser_config: SavedField::Missing,
        unprojected_fields: vec![],
    }
}
fn context(i: SavedImportInstrument) -> SavedField<SavedImportInstrumentContext> {
    d(if i.kind == SavedImportInstrumentKind::Full {
        SavedImportInstrumentContext {
            full: d(i),
            lite: SavedField::Null,
        }
    } else {
        SavedImportInstrumentContext {
            full: SavedField::Missing,
            lite: d(i),
        }
    })
}
fn pulse(channels: &[&str], suffix: &str) -> SavedReferencePulse {
    serde_json::from_value(json!({
        "channels":channels,"channel_parameters":channels.iter().map(|c|format!("{c}-{suffix}")).collect::<Vec<_>>(),
        "channel_use_flags":null,"spectra":[{"dye":"X","parameter":format!("X-{suffix}"),
          "values":channels.iter().enumerate().map(|(n,_)|if n==0 {-0.5}else{-0.0}).collect::<Vec<_>>(),
          "normalize_channel":"BL1","emission_channel":"BL1","auto_fluorescence":false,
          "unstained_owner":null,"archived_metadata_fields":[]}],
        "backgrounds":[],"archived_metadata_fields":[]
    })).unwrap()
}
fn reference() -> SavedReferenceSpectra {
    let mut r:SavedReferenceSpectra=serde_json::from_value(json!({
        "height":pulse(&["BL1","BL2"],"H"),"area":pulse(&["BL1","BL2"],"A"),
        "disabled_dyes":[],"unstained_controls":{},"active_unstained_owner":null,"archived_metadata_fields":[]
    })).unwrap();
    r.calibration.linear_gain = d(false);
    r.calibration.laser_powers = map(&[("nm488", 50.)]);
    r.calibration.channel_gains = map(&[("BL1", 300.), ("BL2", 400.)]);
    r.calibration.origin_channel_gains = map(&[("BL1", 300.), ("BL2", 400.)]);
    r
}
fn candidate() -> ImportCandidate {
    ImportCandidate {
        instrument: context(instrument(SavedImportInstrumentKind::Lite, 2, 0)),
        reference: reference(),
        emission_channel: d(Some("BL1".into())),
    }
}
fn target() -> ImportTarget {
    ImportTarget {
        instrument: context(instrument(SavedImportInstrumentKind::Full, 2, 0)),
        channels: d(NativeImportChannels {
            enabled_channel_ids: vec![1, 2],
            present_laser_ids: vec![0, 1, 2],
            rows: vec![],
            defaulted_fields: vec![],
            restored_fields: vec![],
        }),
        instrument_linear_gain: d(false),
        laser_powers: map(&[("nm488", 50.)]),
        channel_gains: map(&[("BL1", 300.), ("BL2", 400.)]),
        has_data: true,
        native_import_allowed: d(true),
    }
}
fn result(c: &ImportCandidate, t: &ImportTarget) -> ImportCompatibility {
    evaluate(c, t, &ImportOptions::default())
}
fn status(r: &ImportCompatibility, code: &str) -> CheckStatus {
    r.checks
        .iter()
        .find(|v| v.code == code)
        .unwrap_or_else(|| panic!("Missing {code}: {r:?}"))
        .status
}

#[test]
fn baseline_preserves_signed_values_and_every_input() {
    let c = candidate();
    let t = target();
    let before = serde_json::to_vec(&(&c, &t)).unwrap();
    let r = result(&c, &t);
    assert_eq!(r.outcome, CheckStatus::Pass, "{r:?}");
    assert_eq!(r.candidate_channels, [1, 2]);
    assert_eq!(r.candidate_checked_lasers, [1]);
    assert_eq!(serde_json::to_vec(&(&c, &t)).unwrap(), before);
    assert_eq!(
        c.reference.height.as_ref().unwrap().spectra[0]
            .values
            .as_ref()
            .unwrap()[1]
            .to_bits(),
        (-0.0_f64).to_bits()
    );
}

#[test]
fn edition_dependent_instrument_families_are_not_raw_enum_equality() {
    for (a, asub, b, bsub, expected) in [
        (2, 0, 6, 0, [true, true, false]),
        (3, 1, 3, 2, [true, true, false]),
        (3, 0, 3, 1, [true, true, true]),
        (4, 0, 5, 0, [false, false, false]),
        (5, 0, 5, 0, [true, true, true]),
    ] {
        let mut c = candidate();
        let mut t = target();
        c.instrument = context(instrument(SavedImportInstrumentKind::Lite, a, asub));
        t.instrument = context(instrument(SavedImportInstrumentKind::Full, b, bsub));
        for (edition, pass) in [
            InstrumentEdition::Research,
            InstrumentEdition::ClinicalChinese,
            InstrumentEdition::ClinicalOther,
        ]
        .into_iter()
        .zip(expected)
        {
            let r = evaluate(
                &c,
                &t,
                &ImportOptions {
                    edition: Some(edition),
                    ..Default::default()
                },
            );
            assert_eq!(
                status(&r, "instrument_family"),
                if pass {
                    CheckStatus::Pass
                } else {
                    CheckStatus::Incompatible
                },
                "{a}/{asub} {b}/{bsub} {edition:?}"
            );
        }
        let unknown = status(&result(&c, &t), "instrument_family");
        assert_eq!(
            unknown,
            if expected.iter().all(|v| *v == expected[0]) {
                if expected[0] {
                    CheckStatus::Pass
                } else {
                    CheckStatus::Incompatible
                }
            } else {
                CheckStatus::Unavailable
            }
        );
    }
}

#[test]
fn instrument_missing_null_invalid_and_lite_precedence_remain_distinct() {
    for unavailable in [
        SavedField::Missing,
        SavedField::Null,
        SavedField::Invalid {
            error: "malformed".into(),
        },
    ] {
        let mut c = candidate();
        c.instrument = unavailable;
        assert_eq!(
            status(&result(&c, &target()), "instrument_family"),
            CheckStatus::Unavailable
        );
    }
    let mut c = candidate();
    c.instrument = d(SavedImportInstrumentContext {
        full: d(instrument(SavedImportInstrumentKind::Full, 2, 0)),
        lite: SavedField::Invalid {
            error: "invalid nonnull lite".into(),
        },
    });
    assert_eq!(
        status(&result(&c, &target()), "instrument_family"),
        CheckStatus::Unavailable
    );
    for lite in [SavedField::Missing, SavedField::Null] {
        c.instrument = d(SavedImportInstrumentContext {
            full: d(instrument(SavedImportInstrumentKind::Full, 2, 0)),
            lite,
        });
        assert_eq!(result(&c, &target()).outcome, CheckStatus::Pass);
    }
    for (kind, ty, for_cyte2, expected) in [
        (
            SavedImportInstrumentKind::Full,
            0,
            d(true),
            CheckStatus::Pass,
        ),
        (
            SavedImportInstrumentKind::Full,
            0,
            d(false),
            CheckStatus::Incompatible,
        ),
        (
            SavedImportInstrumentKind::Full,
            0,
            SavedField::Missing,
            CheckStatus::Unavailable,
        ),
        (
            SavedImportInstrumentKind::Lite,
            0,
            d(true),
            CheckStatus::Unavailable,
        ),
        (
            SavedImportInstrumentKind::Lite,
            99,
            d(false),
            CheckStatus::Unavailable,
        ),
    ] {
        let mut i = instrument(kind, ty, 0);
        i.for_cyte2 = for_cyte2;
        c.instrument = context(i);
        assert_eq!(
            status(&result(&c, &target()), "instrument_family"),
            expected
        );
    }
}

#[test]
fn configuration_normalizes_only_full_empty_and_case_sensitive_default_substring() {
    for (kind, config, target_config, expected) in [
        (
            SavedImportInstrumentKind::Lite,
            d("Default custom".into()),
            "UVBYR",
            CheckStatus::Pass,
        ),
        (
            SavedImportInstrumentKind::Lite,
            d("default".into()),
            "UVBYR",
            CheckStatus::Incompatible,
        ),
        (
            SavedImportInstrumentKind::Lite,
            d(" UVBYR ".into()),
            "UVBYR",
            CheckStatus::Incompatible,
        ),
        (
            SavedImportInstrumentKind::Full,
            d("".into()),
            "(unnamed)",
            CheckStatus::Pass,
        ),
        (
            SavedImportInstrumentKind::Full,
            SavedField::Null,
            "(unnamed)",
            CheckStatus::Pass,
        ),
        (
            SavedImportInstrumentKind::Lite,
            d("".into()),
            "(unnamed)",
            CheckStatus::Incompatible,
        ),
        (
            SavedImportInstrumentKind::Lite,
            SavedField::Null,
            "(unnamed)",
            CheckStatus::Unavailable,
        ),
        (
            SavedImportInstrumentKind::Full,
            SavedField::Missing,
            "(unnamed)",
            CheckStatus::Unavailable,
        ),
    ] {
        let mut c = candidate();
        let mut t = target();
        let mut a = instrument(kind, 2, 0);
        a.config_name = config;
        let mut b = instrument(SavedImportInstrumentKind::Full, 2, 0);
        b.config_name = d(target_config.into());
        c.instrument = context(a);
        t.instrument = context(b);
        assert_eq!(status(&result(&c, &t), "configuration"), expected);
    }
}

#[test]
fn height_layout_without_spectra_still_wins_and_empty_parameters_fall_back_to_area() {
    let mut c = candidate();
    let h = c.reference.height.as_mut().unwrap();
    h.spectra.clear();
    h.backgrounds.clear();
    c.reference.area = Some(pulse(&["RL1"], "A"));
    let r = result(&c, &target());
    assert_eq!(r.candidate_channels, [1, 2]);
    assert_eq!(r.candidate_checked_lasers, [1]);
    assert_eq!(r.outcome, CheckStatus::Pass);
    c.reference
        .height
        .as_mut()
        .unwrap()
        .channel_parameters
        .clear();
    let r = result(&c, &target());
    assert_eq!(r.candidate_channels, [6]);
    assert_eq!(r.candidate_checked_lasers, [2]);
    assert_eq!(status(&r, "channel_coverage"), CheckStatus::Incompatible);
    assert_eq!(status(&r, "laser_power"), CheckStatus::Incompatible);
    c.reference.height = Some(pulse(&["unknown-channel"], "H"));
    assert_eq!(
        status(&result(&c, &target()), "channel_coverage"),
        CheckStatus::Unavailable
    );
}

#[test]
fn candidate_extras_are_allowed_but_absent_physical_laser_or_enabled_channel_is_not() {
    let mut c = candidate();
    let mut t = target();
    c.reference.height = Some(pulse(&["BL1", "BL2", "RL1"], "H"));
    assert_eq!(result(&c, &t).outcome, CheckStatus::Pass);
    if let SavedField::Decoded { value } = &mut t.channels {
        value.present_laser_ids = vec![1];
    }
    assert_eq!(
        status(&result(&c, &t), "physical_lasers"),
        CheckStatus::Incompatible
    );
    c.reference.height = Some(pulse(&["BL1"], "H"));
    assert_eq!(
        status(&result(&c, &t), "channel_coverage"),
        CheckStatus::Incompatible
    );
    c.reference.height = None;
    c.reference.area = Some(pulse(&["BL1", "BL2"], "A"));
    assert_eq!(
        status(&result(&c, &t), "channel_coverage"),
        CheckStatus::Pass
    );
}

#[test]
fn laser_tolerance_null_empty_and_checked_layout_are_independent() {
    let mut c = candidate();
    let mut t = target();
    t.laser_powers = map(&[("nm488", 0.)]);
    for (power, expected) in [
        (0.0001, CheckStatus::Pass),
        (0.00010001, CheckStatus::Incompatible),
        (-0.0001, CheckStatus::Pass),
    ] {
        c.reference.calibration.laser_powers = map(&[("nm488", power), ("nm640", 1000.)]);
        assert_eq!(status(&result(&c, &t), "laser_power"), expected);
    }
    t.laser_powers = map(&[]);
    for (powers, expected) in [
        (SavedField::Null, CheckStatus::Incompatible),
        (map(&[]), CheckStatus::Pass),
        (SavedField::Missing, CheckStatus::Unavailable),
    ] {
        c.reference.calibration.laser_powers = powers;
        assert_eq!(status(&result(&c, &t), "laser_power"), expected);
    }
    t.laser_powers = map(&[("nm640", 20.)]);
    c.reference.calibration.laser_powers = map(&[("nm640", 20.)]);
    c.reference.area = Some(pulse(&["RL1"], "A"));
    assert_eq!(
        status(&result(&c, &t), "laser_power"),
        CheckStatus::Incompatible,
        "Area must not expand checked Height lasers"
    );
}

#[test]
fn gain_mode_is_hard_while_exact_gains_are_optional_and_original_gains_only_warn() {
    let mut c = candidate();
    let t = target();
    c.reference.calibration.linear_gain = d(true);
    assert_eq!(
        status(&result(&c, &t), "linear_gain_mode"),
        CheckStatus::Incompatible
    );
    c.reference.calibration.linear_gain = d(false);
    c.reference.calibration.channel_gains = map(&[("BL1", 0.)]);
    assert_eq!(
        status(&result(&c, &t), "exact_gain_filter"),
        CheckStatus::NotRequested
    );
    assert_eq!(result(&c, &t).outcome, CheckStatus::Pass);
    let r = evaluate(
        &c,
        &t,
        &ImportOptions {
            exact_gains: true,
            ..Default::default()
        },
    );
    assert_eq!(r.outcome, CheckStatus::FilteredOut);
    c.reference.calibration.channel_gains = map(&[("BL1", 300.), ("BL2", 400.), ("Other", 9.)]);
    assert_eq!(
        evaluate(
            &c,
            &t,
            &ImportOptions {
                exact_gains: true,
                ..Default::default()
            }
        )
        .outcome,
        CheckStatus::Pass
    );
}

#[test]
fn exact_gains_require_nonempty_source_even_for_null_or_empty_target() {
    let o = ImportOptions {
        exact_gains: true,
        ..Default::default()
    };
    for target_gains in [SavedField::Null, map(&[])] {
        let mut t = target();
        t.channel_gains = target_gains;
        for (source, expected) in [
            (SavedField::Null, CheckStatus::FilteredOut),
            (map(&[]), CheckStatus::FilteredOut),
            (map(&[("extra", 1.)]), CheckStatus::Pass),
        ] {
            let mut c = candidate();
            c.reference.calibration.channel_gains = source;
            assert_eq!(status(&evaluate(&c, &t, &o), "exact_gain_filter"), expected);
        }
    }
}

#[test]
fn gain_warning_uses_strict_thresholds_nonzero_origin_and_never_current_gain_map() {
    for (origin, target_gain, warn) in [
        (100., 200., false),
        (99., 200., true),
        (100., 201., true),
        (200., 301., false),
        (199., 300., true),
        (0., 1000., false),
        (-1., 100., true),
    ] {
        let mut c = candidate();
        let mut t = target();
        t.channel_gains = map(&[("BL1", target_gain)]);
        c.reference.calibration.origin_channel_gains = map(&[("BL1", origin)]);
        c.reference.calibration.channel_gains = map(&[("BL1", target_gain)]);
        assert_eq!(
            status(&result(&c, &t), "large_gain_difference"),
            if warn {
                CheckStatus::ConfirmationRequired
            } else {
                CheckStatus::Pass
            },
            "origin={origin}, target={target_gain}"
        );
    }
    for origin in [SavedField::Null, map(&[]), map(&[("Other", 1.)])] {
        let mut c = candidate();
        c.reference.calibration.origin_channel_gains = origin;
        assert_eq!(
            status(&result(&c, &target()), "large_gain_difference"),
            CheckStatus::Pass
        );
    }
}

#[test]
fn serial_is_exact_optional_and_dataless_context_is_not_invented() {
    let c = candidate();
    let mut t = target();
    for (serial, expected) in [
        ("source-serial", CheckStatus::Pass),
        ("Source-serial", CheckStatus::FilteredOut),
    ] {
        let o = ImportOptions {
            serial_number: Some(serial.into()),
            ..Default::default()
        };
        assert_eq!(status(&evaluate(&c, &t, &o), "serial_filter"), expected);
    }
    t.has_data = false;
    assert_eq!(
        status(&result(&c, &t), "target_authority"),
        CheckStatus::Unavailable
    );
}

#[test]
fn third_party_and_only_unmixed_eligibility_is_required_authority() {
    let c = candidate();
    for (allowed, expected) in [
        (d(false), CheckStatus::Incompatible),
        (SavedField::Missing, CheckStatus::Unavailable),
        (SavedField::Null, CheckStatus::Unavailable),
    ] {
        let mut t = target();
        t.native_import_allowed = allowed;
        assert_eq!(status(&result(&c, &t), "target_kind"), expected);
    }
}

#[test]
fn wrong_kind_in_preferred_lite_slot_cannot_gain_full_callback_authority() {
    let mut c = candidate();
    let mut malformed = instrument(SavedImportInstrumentKind::Full, 0, 0);
    malformed.for_cyte2 = d(true);
    c.instrument = d(SavedImportInstrumentContext {
        full: SavedField::Missing,
        lite: d(malformed),
    });
    assert_eq!(
        result(&c, &target()).outcome,
        CheckStatus::Unavailable,
        "Full callbacks must not turn a malformed Lite slot into known compatible evidence"
    );
}

#[test]
fn malformed_signed_reference_cannot_be_accepted_by_preflight() {
    for invalid in [vec![1.], vec![1., f64::NAN], vec![1., f64::INFINITY]] {
        let mut c = candidate();
        c.reference.height.as_mut().unwrap().spectra[0].values = Some(invalid);
        assert_eq!(
            status(&result(&c, &target()), "reference_shape"),
            CheckStatus::Unavailable
        );
        assert_ne!(result(&c, &target()).outcome, CheckStatus::Pass);
    }
}

fn record() -> NativeLibraryRecord {
    serde_json::from_value(json!({"id":"authored","revision":1,"title":"Independent","dye":"X","source_name":"X control","is_unstained":false,
        "reference":reference(),"emission":{"status":"decoded","value":{"channel_id":0,"channels":{"rows":[],"missing_is_null":true}}},
        "instrument":{"status":"missing"},"import_instrument":candidate().instrument,
        "origin":{"sample_id":"owner","sample_name":"Owner","identity":{"kind":"library","group_id":"original"},"owner_acquisition":null}})).unwrap()
}
fn emission(r: &NativeLibraryRecord) -> SavedField<Option<String>> {
    ImportCandidate::from_library(r).emission_channel
}

#[test]
fn setup_emission_override_and_unstained_rule_are_separate_from_display_labels() {
    let mut r = record();
    if let SavedField::Decoded { value } = &mut r.emission {
        value.channel_id = 6;
    }
    assert_eq!(emission(&r), d(Some("RL1".into())));
    assert_eq!(
        status(
            &result(&ImportCandidate::from_library(&r), &target()),
            "emission"
        ),
        CheckStatus::Incompatible
    );
    r.is_unstained = true;
    assert_eq!(emission(&r), d(None));
    assert_eq!(
        status(
            &result(&ImportCandidate::from_library(&r), &target()),
            "emission"
        ),
        CheckStatus::Pass
    );
    r.is_unstained = false;
    r.emission = SavedField::Missing;
    assert!(matches!(emission(&r), SavedField::Invalid { .. }));
}

#[test]
fn reference_emission_h_record_null_or_empty_blocks_area_but_absent_record_falls_back() {
    let mut r = record();
    r.reference.area.as_mut().unwrap().spectra[0].emission_channel = Some("BL2".into());
    for h_emission in [None, Some(String::new())] {
        r.reference.height.as_mut().unwrap().spectra[0].emission_channel = h_emission.clone();
        assert_eq!(emission(&r), d(h_emission));
    }
    r.reference.height.as_mut().unwrap().spectra[0].dye = Some("Other".into());
    assert_eq!(emission(&r), d(Some("BL2".into())));
}

#[test]
fn emission_two_stage_parameter_lookup_honors_first_record_and_rejects_empty_parameter() {
    let mut r = record();
    let h = r.reference.height.as_mut().unwrap();
    let mut earlier = h.spectra[0].clone();
    earlier.dye = Some("Other".into());
    earlier.emission_channel = Some("BL2".into());
    h.spectra.insert(0, earlier);
    assert_eq!(
        emission(&r),
        d(Some("BL2".into())),
        "First matching Dye supplies parameter, then first parameter record supplies emission"
    );
    let mut r = record();
    r.reference.height.as_mut().unwrap().spectra[0].parameter = Some(String::new());
    r.reference.area.as_mut().unwrap().spectra[0].emission_channel = Some("BL2".into());
    assert_eq!(
        emission(&r),
        d(Some("BL2".into())),
        "Empty H parameter has no native record and must permit Area fallback"
    );
}

// Minimal NRBF encoder for separately authored input facts. No production
// serializer, normalization or effective-state builder supplies the oracle.
#[derive(Clone)]
enum Wire {
    Class(&'static str, Vec<(&'static str, Wire)>),
    Array(Vec<Wire>),
    Int(i32),
    Bool(bool),
    Double(f64),
    Text(&'static str),
    Null,
}
fn wire_text(out: &mut Vec<u8>, value: &str) {
    let mut n = value.len();
    while n >= 128 {
        out.push((n as u8 & 127) | 128);
        n >>= 7;
    }
    out.push(n as u8);
    out.extend(value.as_bytes());
}
fn wire(out: &mut Vec<u8>, next: &mut i32, value: Wire) {
    match value {
        Wire::Class(name, members) => {
            out.push(5);
            out.extend(next.to_le_bytes());
            *next += 1;
            wire_text(out, name);
            out.extend((members.len() as i32).to_le_bytes());
            for (name, _) in &members {
                wire_text(out, name)
            }
            out.extend(std::iter::repeat_n(2, members.len()));
            out.extend(1_i32.to_le_bytes());
            for (_, value) in members {
                wire(out, next, value)
            }
        }
        Wire::Array(values) => {
            out.push(16);
            out.extend(next.to_le_bytes());
            *next += 1;
            out.extend((values.len() as i32).to_le_bytes());
            for value in values {
                wire(out, next, value)
            }
        }
        Wire::Int(n) => {
            out.extend([8, 8]);
            out.extend(n.to_le_bytes());
        }
        Wire::Bool(value) => out.extend([8, 1, u8::from(value)]),
        Wire::Double(value) => {
            out.extend([8, 6]);
            out.extend(value.to_le_bytes())
        }
        Wire::Text(value) => {
            out.push(6);
            out.extend(next.to_le_bytes());
            *next += 1;
            wire_text(out, value)
        }
        Wire::Null => out.push(10),
    }
}
fn list(name: &'static str, items: Vec<Wire>) -> Wire {
    Wire::Class(
        name,
        vec![
            ("_size", Wire::Int(items.len() as i32)),
            ("_items", Wire::Array(items)),
        ],
    )
}
fn acquired_graph(
    ty: i32,
    firmware: Option<Wire>,
    unchecked: Wire,
    third: Wire,
    only_unmixed: Wire,
) -> Vec<u8> {
    let mut instrument = vec![
        ("_novoCyteType", Wire::Int(ty)),
        ("_advanteonType", Wire::Int(0)),
        ("_configName", Wire::Text("UVBYR")),
        ("_forCyte2", Wire::Bool(false)),
        (
            "_laserConfig",
            Wire::Class(
                "NovoCyte.SysClass.LaserConfig",
                vec![(
                    "_list",
                    Wire::Array(vec![Wire::Class(
                        "NovoCyte.SysClass.LaserInfo",
                        vec![("_id", Wire::Int(1))],
                    )]),
                )],
            ),
        ),
    ];
    if let Some(firmware) = firmware {
        let mut system = vec![Wire::Null; 6];
        system.push(firmware);
        instrument.push(("_systemInformation", Wire::Array(system)));
    }
    let channel = Wire::Class(
        "NovoCyte.ExpClass.FLChannel",
        vec![
            ("_id", Wire::Int(1)),
            ("_enableHeight", Wire::Bool(true)),
            ("_enableWidth", Wire::Bool(false)),
            ("_skip", Wire::Bool(true)),
        ],
    );
    let setting = Wire::Class(
        "NovoCyte.ExpClass.LaserPowerSetting",
        vec![
            ("_id", Wire::Int(1)),
            ("_maxPower", Wire::Double(100.)),
            ("_powerPercentage", Wire::Double(0.5)),
        ],
    );
    let graph=Wire::Class("NovoCyte.ExpClass.SampleGraph",vec![
        ("_cytometerInfo",Wire::Class("NovoCyte.SysClass.CytometerInfo",instrument)),
        ("_onlyUnmixedData",only_unmixed),
        ("_flChannelConfig",Wire::Class("NovoCyte.ExpClass.FLChannelConfig",vec![("Null",third),("_list",list("System.Collections.Generic.List`1[[NovoCyte.ExpClass.FLChannel, AuthoredFixture]]",vec![channel])),("_unCheckedLasers",unchecked)])),
        ("_laserPowerSettings",Wire::Class("NovoCyte.ExpClass.LaserPowerSettings",vec![("List`1+_size",Wire::Int(1)),("List`1+_items",Wire::Array(vec![setting]))])),
    ]);
    let mut out = vec![0];
    for n in [1_i32, -1, 1, 0] {
        out.extend(n.to_le_bytes())
    }
    out.push(12);
    out.extend(1_i32.to_le_bytes());
    wire_text(&mut out, "AuthoredFixture");
    wire(&mut out, &mut 1, graph);
    out.push(11);
    out
}

#[test]
fn acquired_graph_resolves_firmware_with_native_comparison_not_semver() {
    for (firmware, linear) in [
        (Wire::Null, true),
        (Wire::Text(""), true),
        (Wire::Text("5.1.99"), false),
        (Wire::Text("5.2.0"), true),
        (Wire::Text("v5.2.0a"), true),
        (Wire::Text("6"), true),
        (Wire::Text("5.2"), false),
        (Wire::Text("5.2.0.0"), true),
        (Wire::Text("5.2.0.-1"), true),
        (Wire::Text("no digits"), false),
        (Wire::Text("5.x.0"), true),
    ] {
        let bytes = acquired_graph(
            5,
            Some(firmware),
            Wire::Null,
            Wire::Bool(false),
            Wire::Bool(false),
        );
        let before = bytes.clone();
        let t = ImportTarget::from_acquired_graph(&bytes).unwrap();
        assert_eq!(t.instrument_linear_gain, d(linear));
        assert_eq!(bytes, before);
    }
    let bytes = acquired_graph(5, None, Wire::Null, Wire::Bool(false), Wire::Bool(false));
    assert!(matches!(
        ImportTarget::from_acquired_graph(&bytes)
            .unwrap()
            .instrument_linear_gain,
        SavedField::Invalid { .. }
    ));
    let bytes = acquired_graph(2, None, Wire::Null, Wire::Bool(false), Wire::Bool(false));
    assert_eq!(
        ImportTarget::from_acquired_graph(&bytes)
            .unwrap()
            .instrument_linear_gain,
        d(false)
    );
}

#[test]
fn acquired_graph_powers_multiply_fraction_and_unchecked_does_not_disable_channels() {
    let bytes = acquired_graph(2, None, Wire::Null, Wire::Bool(false), Wire::Bool(false));
    let t = ImportTarget::from_acquired_graph(&bytes).unwrap();
    assert_eq!(t.laser_powers, map(&[("nm488", 50.)]));
    assert_eq!(t.native_import_allowed, d(true));
    let unchecked = list(
        "System.Collections.Generic.List`1[[NovoCyte.ExpClass.Laser, AuthoredFixture]]",
        vec![Wire::Int(1)],
    );
    let bytes = acquired_graph(2, None, unchecked, Wire::Bool(false), Wire::Bool(false));
    let t = ImportTarget::from_acquired_graph(&bytes).unwrap();
    assert_eq!(t.laser_powers, map(&[]));
    let SavedField::Decoded { value } = t.channels else {
        panic!("expected physical channel authority")
    };
    assert_eq!(value.enabled_channel_ids, [1]);
    assert_eq!(value.present_laser_ids, [1]);
}

#[test]
fn acquired_graph_eligibility_recovers_both_flags_and_preserves_malformed_boolean() {
    for (third, only, expected) in [
        (Wire::Bool(true), Wire::Bool(false), Some(false)),
        (Wire::Bool(false), Wire::Bool(true), Some(false)),
        (Wire::Bool(false), Wire::Bool(false), Some(true)),
        (Wire::Text("false"), Wire::Bool(false), None),
        (Wire::Bool(false), Wire::Null, None),
    ] {
        let bytes = acquired_graph(2, None, Wire::Null, third, only);
        let t = ImportTarget::from_acquired_graph(&bytes).unwrap();
        if let Some(expected) = expected {
            assert_eq!(t.native_import_allowed, d(expected))
        } else {
            assert!(matches!(
                t.native_import_allowed,
                SavedField::Invalid { .. }
            ))
        }
    }
}
