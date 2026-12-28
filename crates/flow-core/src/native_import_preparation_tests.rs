use super::*;
use crate::{
    ncf_spectral::{SavedBackground, SavedSpectrum},
    ncf_spectral_calibration::{SavedSpectralCalibration, SavedSpectrumCalibration},
};

fn saved<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn names(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}
fn gains(a: &[(&str, f64)]) -> Map {
    a.iter().map(|(s, v)| (s.to_string(), *v)).collect()
}
fn row_cal() -> SavedSpectrumCalibration {
    SavedSpectrumCalibration {
        origin_channel_gains: saved(gains(&[("BL1", 100.), ("BL2", 100.), ("BL3", 100.)])),
        origin_gain_custom: saved(false),
        use_qc_gain_coefficients: saved(false),
        ..Default::default()
    }
}
fn spectrum(dye: &str, values: Vec<f64>, emission: Option<&str>, auto: bool) -> SavedSpectrum {
    SavedSpectrum {
        calibration: row_cal(),
        dye: Some(dye.into()),
        parameter: Some(format!("{dye}-H")),
        values: Some(values),
        normalize_channel: Some("BL1".into()),
        emission_channel: emission.map(str::to_string),
        auto_fluorescence: Some(auto),
        unstained_owner: Some("background".into()),
        archived_metadata_fields: vec!["original-note".into()],
    }
}
fn source() -> SavedReferenceSpectra {
    SavedReferenceSpectra {
        calibration: SavedSpectralCalibration {
            linear_gain: saved(true),
            channel_gains: row_cal().origin_channel_gains,
            origin_channel_gains: row_cal().origin_channel_gains,
            spectra_normal_to_data_peak: saved(false),
            laser_powers: saved(gains(&[("nm488", 50.)])),
            laser_power_percentages: saved(gains(&[("nm488", 0.5)])),
            ..Default::default()
        },
        height: Some(SavedReferencePulse {
            channels: names(&["BL1", "BL2", "BL3"]),
            channel_parameters: names(&["BL1-H", "BL2-H", "BL3-H"]),
            channel_parameter_qc_gain_coefficients: saved(gains(&[
                ("BL1-H", 2.),
                ("BL2-H", 3.),
                ("BL3-H", 4.),
            ])),
            channel_use_flags: Some(vec![true, false, true]),
            spectra: vec![spectrum("dye", vec![1., -2., 4.], Some("BL1"), false)],
            backgrounds: vec![SavedBackground {
                calibration: row_cal(),
                name: Some("background".into()),
                parameter: Some("background-H".into()),
                unstained_owner: Some("background".into()),
                values: Some(vec![2., 4., 6.]),
                archived_metadata_fields: vec![],
            }],
            archived_metadata_fields: vec![],
        }),
        area: Some(SavedReferencePulse {
            channels: vec![],
            channel_parameters: vec![],
            channel_use_flags: None,
            channel_parameter_qc_gain_coefficients: SavedField::Null,
            spectra: vec![],
            backgrounds: vec![],
            archived_metadata_fields: vec![],
        }),
        disabled_dyes: vec![],
        unstained_controls: BTreeMap::from([("background".into(), 1)]),
        active_unstained_owner: Some("background".into()),
        archived_metadata_fields: vec![],
    }
}
fn target() -> ImportPreparationTarget {
    ImportPreparationTarget {
        has_data: true,
        is_control: false,
        enabled_channels: names(&["BL1", "BL2"]),
        height: ImportPulseLayout {
            channels: names(&["BL2", "BL1"]),
            channel_parameters: names(&["BL2-H", "BL1-H"]),
        },
        area: ImportPulseLayout {
            channels: vec![],
            channel_parameters: vec![],
        },
        gains: SavedGainTarget {
            linear_gain: true,
            channel_gains: Some(gains(&[("BL1", 100.), ("BL2", 100.), ("BL3", 100.)])),
            height_qc: None,
            area_qc: None,
        },
    }
}

#[test]
fn signed_projection_keeps_exact_order_metadata_and_immutable_source() {
    let input = source();
    let original = serde_json::to_string(&input).unwrap();
    let out = prepare_reference(&input, &target()).unwrap();
    let h = out.reference.height.unwrap();
    assert!(out.channels_projected);
    assert_eq!(h.channels, names(&["BL2", "BL1"]));
    assert_eq!(h.spectra[0].values, Some(vec![-2., 1.]));
    assert_eq!(h.backgrounds[0].values, Some(vec![4., 2.]));
    assert_eq!(h.channel_use_flags, None);
    assert_eq!(
        h.spectra[0].calibration.origin_channel_gains,
        saved(gains(&[("BL1", 100.), ("BL2", 100.)]))
    );
    assert_eq!(
        h.channel_parameter_qc_gain_coefficients,
        saved(gains(&[("BL1-H", 2.), ("BL2-H", 3.)]))
    );
    assert_eq!(h.spectra[0].archived_metadata_fields, ["original-note"]);
    assert_eq!(
        out.reference.calibration.laser_powers,
        input.calibration.laser_powers
    );
    assert_eq!(serde_json::to_string(&input).unwrap(), original);
}

#[test]
fn projection_uses_signed_threshold_and_af_emission_exception() {
    let mut input = source();
    let h = input.height.as_mut().unwrap();
    h.spectra = vec![
        spectrum("negative", vec![-1., -20., 7.], Some("BL1"), false),
        spectrum("zero", vec![0., -0., 7.], Some("BL1"), false),
        spectrum("edge", vec![1e-7, -0., 7.], Some("BL1"), false),
        spectrum("under", vec![1e-8, 0., 7.], Some("BL1"), false),
        spectrum("outside", vec![1., 2., 7.], Some("BL3"), false),
        spectrum("ordinary-blank", vec![1., 2., 7.], None, false),
        spectrum("af-blank", vec![1., 2., 7.], None, true),
        spectrum("af-outside", vec![1., 2., 7.], Some("BL3"), true),
    ];
    h.backgrounds[0].values = Some(vec![-1., -2., 5.]);
    let out = prepare_reference(&input, &target()).unwrap();
    let h = out.reference.height.unwrap();
    assert_eq!(
        h.spectra
            .iter()
            .map(|s| s.dye.as_deref().unwrap())
            .collect::<Vec<_>>(),
        ["edge", "af-blank"]
    );
    assert_eq!(
        h.spectra[0].values.as_ref().unwrap()[0].to_bits(),
        (-0.0f64).to_bits()
    );
    assert!(h.backgrounds.is_empty());
}

#[test]
fn same_members_gate_preserves_order_and_does_not_clean_negative_rows() {
    let mut input = source();
    input.height.as_mut().unwrap().spectra[0].values = Some(vec![-1., -2., -3.]);
    let mut t = target();
    t.enabled_channels = names(&["BL3", "BL2", "BL1"]);
    let out = prepare_reference(&input, &t).unwrap();
    assert!(!out.channels_projected);
    assert_eq!(out.reference, input);
    // Outer gate fires, but the per-family same-content test still preserves
    // original stored order and use flags instead of reordering to target.
    t.enabled_channels = names(&["BL1"]);
    t.height.channels = names(&["BL3", "BL2", "BL1"]);
    t.height.channel_parameters = names(&["BL3-H", "BL2-H", "BL1-H"]);
    let out = prepare_reference(&input, &t).unwrap();
    assert!(!out.channels_projected);
    assert_eq!(out.reference, input);
}

#[test]
fn incomplete_qc_becomes_null_and_missing_origin_key_is_atomic_error() {
    let mut input = source();
    input
        .height
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = saved(gains(&[("BL1-H", 2.)]));
    let out = prepare_reference(&input, &target()).unwrap();
    assert_eq!(
        out.reference
            .height
            .unwrap()
            .channel_parameter_qc_gain_coefficients,
        SavedField::Null
    );
    input.height.as_mut().unwrap().spectra[0]
        .calibration
        .origin_channel_gains = saved(gains(&[("BL1", 100.)]));
    let original = input.clone();
    assert!(prepare_reference(&input, &target())
        .unwrap_err()
        .contains("origin gain missing channel BL2"));
    assert_eq!(input, original);
}

#[test]
fn gain_adaptation_runs_after_subset_once_and_retains_laser_metadata() {
    let input = source();
    let mut t = target();
    t.gains.channel_gains = Some(gains(&[("BL1", 200.), ("BL2", 300.), ("BL3", 100.)]));
    let out = prepare_reference(&input, &t).unwrap();
    assert!(out.gains_changed);
    let h = out.reference.height.unwrap();
    assert_eq!(h.spectra[0].values, Some(vec![-3., 1.]));
    assert_eq!(h.backgrounds[0].values, Some(vec![12., 4.]));
    assert_eq!(
        out.reference.calibration.laser_powers,
        input.calibration.laser_powers
    );
    assert_eq!(
        out.reference.calibration.laser_power_percentages,
        input.calibration.laser_power_percentages
    );
}

#[test]
fn empty_projection_retains_old_gain_state_and_uncovered_layout_clears_rows() {
    let input = source();
    let mut t = target();
    t.height.channels = names(&["BL9"]);
    t.height.channel_parameters = names(&["BL9-H"]);
    t.enabled_channels = names(&["BL9"]);
    t.gains.channel_gains = Some(gains(&[("BL9", 200.)]));
    let out = prepare_reference(&input, &t).unwrap();
    let h = out.reference.height.unwrap();
    assert!(h.spectra.is_empty() && h.backgrounds.is_empty());
    assert_eq!(h.channels, ["BL9"]);
    assert_eq!(h.channel_parameter_qc_gain_coefficients, SavedField::Null);
    assert!(!out.gains_changed);
    assert_eq!(out.reference.calibration, input.calibration);
}

#[test]
fn unknown_gain_dataless_and_control_paths_remain_explicitly_unavailable() {
    for t in [
        ImportPreparationTarget {
            has_data: false,
            ..target()
        },
        ImportPreparationTarget {
            is_control: true,
            ..target()
        },
        ImportPreparationTarget {
            gains: SavedGainTarget {
                channel_gains: None,
                ..target().gains
            },
            ..target()
        },
        ImportPreparationTarget {
            gains: SavedGainTarget {
                channel_gains: Some(gains(&[("BL1", -1.)])),
                ..target().gains
            },
            ..target()
        },
    ] {
        assert!(prepare_reference(&source(), &t).is_err());
    }
    // Known nonpositive gains follow the native validator's no-op rather than
    // being confused with the special unknown-gain -1 baseline branch.
    let mut t = target();
    t.gains.channel_gains = Some(gains(&[("BL1", 0.)]));
    assert!(!prepare_reference(&source(), &t).unwrap().gains_changed);
}

#[test]
fn malformed_dimensions_and_unknown_required_calibration_are_rejected() {
    let mut input = source();
    input.height.as_mut().unwrap().spectra[0].values = Some(vec![1.]);
    assert!(prepare_reference(&input, &target()).is_err());
    let mut input = source();
    input
        .height
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = SavedField::Missing;
    assert!(prepare_reference(&input, &target())
        .unwrap_err()
        .contains("pulse QC"));
    let mut t = target();
    t.height.channel_parameters.pop();
    assert!(prepare_reference(&source(), &t).is_err());
}

#[test]
fn pulses_use_independent_layouts_and_only_both_null_qc_triggers_fallback() {
    let mut input = source();
    let mut area = input.height.clone().unwrap();
    area.channel_parameters = names(&["BL1-A", "BL2-A", "BL3-A"]);
    area.channel_parameter_qc_gain_coefficients =
        saved(gains(&[("BL1-A", 5.), ("BL2-A", 7.), ("BL3-A", 11.)]));
    area.spectra[0].parameter = Some("dye-A".into());
    area.spectra[0].values = Some(vec![1., -4., 2.]);
    area.spectra[0].calibration.use_qc_gain_coefficients = saved(true);
    area.backgrounds[0].parameter = Some("background-A".into());
    area.backgrounds[0].values = Some(vec![3., -2., 10.]);
    area.backgrounds[0].calibration.use_qc_gain_coefficients = saved(true);
    input.area = Some(area);
    let mut t = target();
    t.area = ImportPulseLayout {
        channels: names(&["BL1", "BL2"]),
        channel_parameters: names(&["BL1-A", "BL2-A"]),
    };
    t.gains.channel_gains = Some(gains(&[("BL1", 200.), ("BL2", 300.), ("BL3", 100.)]));
    // One family of acquisition QC is present, so the absent A QC does not
    // inherit source QC. Its values use plain gain factors, and flags clear.
    t.gains.height_qc = Some(gains(&[("BL1-H", 2.), ("BL2-H", 3.)]));
    let out = prepare_reference(&input, &t).unwrap();
    let h = out.reference.height.unwrap();
    let a = out.reference.area.unwrap();
    assert_eq!(h.channels, ["BL2", "BL1"]);
    assert_eq!(a.channels, ["BL1", "BL2"]);
    assert_eq!(h.spectra[0].values, Some(vec![-3., 1.]));
    assert_eq!(a.spectra[0].values, Some(vec![1., -6.]));
    assert_eq!(a.backgrounds[0].values, Some(vec![6., -6.]));
    assert_eq!(a.channel_parameter_qc_gain_coefficients, SavedField::Null);
    assert_eq!(
        a.spectra[0].calibration.use_qc_gain_coefficients,
        saved(false)
    );
    assert_eq!(
        a.backgrounds[0].calibration.use_qc_gain_coefficients,
        saved(false)
    );
}

#[test]
fn duplicate_enabled_names_preserve_native_count_gate_without_becoming_a_layout() {
    let mut input = source();
    let h = input.height.as_mut().unwrap();
    h.channels.pop();
    h.channel_parameters.pop();
    h.spectra[0].values.as_mut().unwrap().pop();
    h.backgrounds[0].values.as_mut().unwrap().pop();
    let mut t = target();
    t.enabled_channels = names(&["BL1", "BL2", "BL2"]);
    t.height = ImportPulseLayout {
        channels: names(&["BL1"]),
        channel_parameters: names(&["BL1-H"]),
    };
    let out = prepare_reference(&input, &t).unwrap();
    assert!(out.channels_projected);
    assert_eq!(out.reference.height.unwrap().channels, ["BL1"]);
    // Deduplicating enabled names would incorrectly skip projection here.
    t.enabled_channels.pop();
    let out = prepare_reference(&input, &t).unwrap();
    assert!(!out.channels_projected);
    assert_eq!(out.reference.height.unwrap().channels, ["BL1", "BL2"]);
}
