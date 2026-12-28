//! Independent analytic checks for explicit saved-reference calibration transitions.
//! The contract was read from retained static evidence, not inferred from the Rust
//! implementation. Synthetic inputs do not establish native runtime parity.
use flow_core::{
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedBackground, SavedReferencePulse, SavedReferenceSpectra, SavedSpectrum},
    ncf_spectral_calibration::{SavedSpectralCalibration, SavedSpectrumCalibration},
    ncf_spectral_transition::{validate_gains, validate_lasers, SavedGainTarget, SavedLaserTarget},
};
use std::collections::BTreeMap;

fn decoded<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn map(entries: &[(&str, f64)]) -> BTreeMap<String, f64> {
    entries
        .iter()
        .map(|(key, value)| ((*key).into(), *value))
        .collect()
}
fn row_calibration() -> SavedSpectrumCalibration {
    SavedSpectrumCalibration {
        origin_channel_gains: decoded(map(&[("C1", 90.), ("C2", 180.)])),
        origin_gain_custom: decoded(true),
        use_qc_gain_coefficients: decoded(true),
    }
}
fn pulse(suffix: &str, qc: [f64; 2]) -> SavedReferencePulse {
    SavedReferencePulse {
        channel_parameter_qc_gain_coefficients: decoded(map(&[
            (&format!("C1-{suffix}"), qc[0]),
            (&format!("C2-{suffix}"), qc[1]),
        ])),
        channels: vec!["C1".into(), "C2".into()],
        channel_parameters: vec![format!("C1-{suffix}"), format!("C2-{suffix}")],
        channel_use_flags: Some(vec![true, false]),
        spectra: vec![SavedSpectrum {
            calibration: row_calibration(),
            dye: Some("Dye X".into()),
            parameter: Some(format!("Dye X-{suffix}")),
            values: Some(vec![1., 0.5]),
            normalize_channel: Some("C1".into()),
            emission_channel: Some("C1".into()),
            auto_fluorescence: Some(false),
            unstained_owner: Some("Cells".into()),
            archived_metadata_fields: vec!["acquisition_time".into()],
        }],
        backgrounds: vec![SavedBackground {
            calibration: row_calibration(),
            name: Some("Cells".into()),
            parameter: Some(format!("Cells-{suffix}")),
            unstained_owner: Some("Cells".into()),
            values: Some(vec![10., 20.]),
            archived_metadata_fields: vec!["acquisition_time".into()],
        }],
        archived_metadata_fields: vec![],
    }
}
fn references() -> SavedReferenceSpectra {
    SavedReferenceSpectra {
        calibration: SavedSpectralCalibration {
            spectra_normal_to_data_peak: decoded(false),
            laser_powers: decoded(map(&[("Violet", 10.), ("Blue", 20.)])),
            laser_power_percentages: decoded(map(&[("Violet", 50.), ("Blue", 75.)])),
            linear_gain: decoded(true),
            origin_channel_gains: decoded(map(&[("C1", 90.), ("C2", 180.)])),
            origin_gain_custom: decoded(true),
            channel_gains: decoded(map(&[("C1", 100.), ("C2", 200.)])),
        },
        height: Some(pulse("H", [1., 2.])),
        area: Some(pulse("A", [2., 1.])),
        disabled_dyes: vec!["Disabled dye".into()],
        unstained_controls: BTreeMap::from([("Cells".into(), 1)]),
        active_unstained_owner: Some("Cells".into()),
        archived_metadata_fields: vec!["unprojected".into()],
    }
}
fn target() -> SavedGainTarget {
    SavedGainTarget {
        linear_gain: true,
        channel_gains: Some(map(&[("C1", 200.), ("C2", 200.)])),
        height_qc: Some(map(&[("C1-H", 0.5), ("C2-H", 4.)])),
        area_qc: Some(map(&[("C1-A", 4.), ("C2-A", 0.5)])),
    }
}
fn laser_target() -> SavedLaserTarget {
    SavedLaserTarget {
        laser_powers: Some(map(&[("Violet", 10.), ("Blue", 20.)])),
        laser_power_percentages: Some(map(&[("Violet", 50.), ("Blue", 75.)])),
    }
}
fn close(actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len());
    for (actual, expected) in actual.iter().zip(expected) {
        assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
    }
}
fn spectrum_values(pulse: &SavedReferencePulse) -> &[f64] {
    pulse.spectra[0].values.as_ref().unwrap()
}

#[test]
fn linear_qc_uses_separate_height_area_factors_and_keeps_background_absolute() {
    let input = references();
    let original = input.clone();
    let result = validate_gains(&input, &target()).unwrap();
    assert!(result.changed);
    let height = result.references.height.as_ref().unwrap();
    let area = result.references.area.as_ref().unwrap();
    // H factors are [1, 2]; A factors are [4, 0.5]. Dye rows normalize
    // at C1, while backgrounds retain absolute detector units.
    close(spectrum_values(height), &[1., 1.]);
    close(spectrum_values(area), &[1., 0.0625]);
    close(height.backgrounds[0].values.as_ref().unwrap(), &[10., 40.]);
    close(area.backgrounds[0].values.as_ref().unwrap(), &[40., 10.]);
    assert_eq!(
        height.spectra[0].calibration,
        input.height.as_ref().unwrap().spectra[0].calibration
    );
    assert_eq!(result.references.disabled_dyes, input.disabled_dyes);
    assert_eq!(
        result.references.active_unstained_owner,
        input.active_unstained_owner
    );
    assert_eq!(
        input, original,
        "transition must not mutate source evidence"
    );
}

#[test]
fn row_qc_opt_out_uses_raw_gain_ratio_even_with_qc_available() {
    let mut input = references();
    let h = input.height.as_mut().unwrap();
    h.spectra[0].calibration.use_qc_gain_coefficients = decoded(false);
    h.backgrounds[0].calibration.use_qc_gain_coefficients = decoded(false);
    let result = validate_gains(&input, &target()).unwrap();
    let h = result.references.height.as_ref().unwrap();
    close(spectrum_values(h), &[1., 0.25]);
    close(h.backgrounds[0].values.as_ref().unwrap(), &[20., 20.]);
    assert_eq!(
        h.spectra[0].calibration.use_qc_gain_coefficients,
        decoded(false)
    );
}

#[test]
fn nonlinear_gain_uses_decades_per_500_and_discards_qc() {
    let mut input = references();
    input.calibration.linear_gain = decoded(false);
    let mut next = target();
    next.linear_gain = false;
    next.channel_gains = Some(map(&[("C1", 600.), ("C2", 200.)]));
    let result = validate_gains(&input, &next).unwrap();
    for p in [&result.references.height, &result.references.area] {
        let p = p.as_ref().unwrap();
        close(spectrum_values(p), &[1., 0.05]);
        close(p.backgrounds[0].values.as_ref().unwrap(), &[100., 20.]);
        assert_eq!(p.channel_parameter_qc_gain_coefficients, SavedField::Null);
        assert_eq!(
            p.spectra[0].calibration.use_qc_gain_coefficients,
            decoded(false)
        );
    }
}

#[test]
fn af_and_peak_option_choose_transformed_peak_including_disabled_detector() {
    let mut next = target();
    next.channel_gains = Some(map(&[("C1", 10.), ("C2", 200.)]));
    next.height_qc = None;
    next.area_qc = None;
    let fixed = validate_gains(&references(), &next).unwrap();
    close(
        spectrum_values(fixed.references.height.as_ref().unwrap()),
        &[1., 5.],
    );
    for af in [false, true] {
        let mut input = references();
        input.calibration.spectra_normal_to_data_peak = decoded(!af);
        input.height.as_mut().unwrap().spectra[0].auto_fluorescence = Some(af);
        let result = validate_gains(&input, &next).unwrap();
        let h = result.references.height.as_ref().unwrap();
        close(spectrum_values(h), &[0.2, 1.]);
        assert_eq!(h.spectra[0].normalize_channel.as_deref(), Some("C2"));
    }
}

#[test]
fn removing_qc_with_identity_raw_factors_does_not_rewrite_pulse() {
    let input = references();
    let mut next = target();
    next.channel_gains = Some(map(&[("C1", 100.), ("C2", 200.)]));
    next.height_qc = None;
    next.area_qc = None;
    let result = validate_gains(&input, &next).unwrap();
    assert!(
        result.changed,
        "outer context differs even when pulse returns early"
    );
    assert_eq!(result.references.height, input.height);
    assert_eq!(result.references.area, input.area);
}

#[test]
fn incomplete_new_qc_falls_back_to_raw_gains_for_that_pulse() {
    let mut next = target();
    next.height_qc = Some(map(&[("C1-H", 100.)]));
    let result = validate_gains(&references(), &next).unwrap();
    let h = result.references.height.as_ref().unwrap();
    close(spectrum_values(h), &[1., 0.25]);
    assert_eq!(h.channel_parameter_qc_gain_coefficients, SavedField::Null);
    assert_eq!(
        h.backgrounds[0].calibration.use_qc_gain_coefficients,
        decoded(false)
    );
    close(
        spectrum_values(result.references.area.as_ref().unwrap()),
        &[1., 0.0625],
    );
}

#[test]
fn mode_change_resets_pulse_axes_rows_flags_and_qc_but_keeps_global_identity() {
    let input = references();
    let mut next = target();
    next.linear_gain = false;
    let result = validate_gains(&input, &next).unwrap();
    assert!(result.changed);
    assert_eq!(result.references.calibration.linear_gain, decoded(false));
    for p in [&result.references.height, &result.references.area] {
        let p = p.as_ref().unwrap();
        assert!(p.channels.is_empty());
        assert!(p.channel_parameters.is_empty());
        assert!(p.spectra.is_empty());
        assert!(p.backgrounds.is_empty());
        assert_eq!(p.channel_use_flags, None);
        assert_eq!(p.channel_parameter_qc_gain_coefficients, SavedField::Null);
    }
    assert_eq!(
        result.references.unstained_controls,
        input.unstained_controls
    );
}

#[test]
fn failed_normalization_invalidates_only_reference_row_not_finite_background() {
    let mut input = references();
    input.height.as_mut().unwrap().spectra[0].values = Some(vec![0., 0.5]);
    let result = validate_gains(&input, &target()).unwrap();
    let h = result.references.height.as_ref().unwrap();
    assert_eq!(h.spectra[0].values, None);
    assert_eq!(h.spectra[0].normalize_channel, None);
    assert_eq!(
        h.spectra[0].calibration.origin_channel_gains,
        SavedField::Null
    );
    assert_eq!(h.spectra[0].calibration.origin_gain_custom, decoded(false));
    assert_eq!(
        h.spectra[0].calibration.use_qc_gain_coefficients,
        decoded(false)
    );
    close(h.backgrounds[0].values.as_ref().unwrap(), &[10., 40.]);
}

#[test]
fn missing_detector_gain_has_native_zero_factor_and_visible_diagnostic() {
    let mut next = target();
    next.channel_gains = Some(map(&[("C1", 200.)]));
    let result = validate_gains(&references(), &next).unwrap();
    close(
        spectrum_values(result.references.height.as_ref().unwrap()),
        &[1., 0.],
    );
    close(
        result.references.height.as_ref().unwrap().backgrounds[0]
            .values
            .as_ref()
            .unwrap(),
        &[10., 0.],
    );
    assert!(!result.diagnostics.is_empty());
}

#[test]
fn null_or_nonpositive_gain_maps_are_unchanged_but_unknown_map_is_not_null() {
    for gains in [
        None,
        Some(map(&[("C1", 0.), ("C2", 200.)])),
        Some(map(&[("C1", -1.), ("C2", 200.)])),
    ] {
        let input = references();
        let mut next = target();
        next.channel_gains = gains;
        let result = validate_gains(&input, &next).unwrap();
        assert!(!result.changed);
        assert_eq!(result.references, input);
    }
    let mut input = references();
    input.calibration.channel_gains = SavedField::Null;
    let result = validate_gains(&input, &target()).unwrap();
    assert!(!result.changed);
    assert_eq!(result.references, input);
    input.calibration.channel_gains = SavedField::Missing;
    assert!(validate_gains(&input, &target()).is_err());
}

#[test]
fn malformed_old_qc_and_nonfinite_new_gain_are_rejected_without_source_mutation() {
    let mut input = references();
    input
        .height
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = decoded(map(&[("C1-H", 1.)]));
    let copy = input.clone();
    assert!(validate_gains(&input, &target()).is_err());
    assert_eq!(input, copy);
    for invalid in [f64::NAN, f64::INFINITY] {
        let mut next = target();
        next.channel_gains = Some(map(&[("C1", invalid), ("C2", 200.)]));
        assert!(validate_gains(&references(), &next).is_err());
    }
}

#[test]
fn laser_power_change_clears_rows_but_keeps_detector_context_and_source_immutable() {
    let input = references();
    let copy = input.clone();
    let mut next = laser_target();
    next.laser_powers
        .as_mut()
        .unwrap()
        .insert("Violet".into(), 10.001);
    let result = validate_lasers(&input, &next).unwrap();
    assert!(result.changed);
    for (after, before) in [
        (&result.references.height, &input.height),
        (&result.references.area, &input.area),
    ] {
        let after = after.as_ref().unwrap();
        let before = before.as_ref().unwrap();
        assert!(after.spectra.is_empty());
        assert!(after.backgrounds.is_empty());
        assert_eq!(after.channels, before.channels);
        assert_eq!(after.channel_parameters, before.channel_parameters);
        assert_eq!(after.channel_use_flags, before.channel_use_flags);
        assert_eq!(
            after.channel_parameter_qc_gain_coefficients,
            before.channel_parameter_qc_gain_coefficients
        );
    }
    assert_eq!(input, copy);
}

#[test]
fn percentage_changes_small_power_changes_and_removed_lasers_preserve_rows() {
    let input = references();
    let mut cases = vec![laser_target(); 4];
    cases[0]
        .laser_power_percentages
        .as_mut()
        .unwrap()
        .insert("Blue".into(), 5.);
    cases[1]
        .laser_powers
        .as_mut()
        .unwrap()
        .insert("Violet".into(), 10.00005);
    cases[2].laser_powers.as_mut().unwrap().remove("Blue");
    cases[3].laser_powers = None;
    for next in cases {
        let result = validate_lasers(&input, &next).unwrap();
        assert!(result.changed);
        assert_eq!(result.references.height, input.height);
        assert_eq!(result.references.area, input.area);
    }
}

#[test]
fn laser_initial_null_adopts_without_clearing_and_new_key_invalidates_known_context() {
    let mut input = references();
    input.calibration.laser_powers = SavedField::Null;
    let result = validate_lasers(&input, &laser_target()).unwrap();
    assert!(result.changed);
    assert_eq!(result.references.height, input.height);
    let mut next = laser_target();
    next.laser_powers.as_mut().unwrap().insert("Red".into(), 1.);
    let result = validate_lasers(&references(), &next).unwrap();
    assert!(result
        .references
        .height
        .as_ref()
        .unwrap()
        .spectra
        .is_empty());
}

#[test]
fn identical_laser_context_is_unchanged_and_unknown_saved_context_is_rejected() {
    let input = references();
    let result = validate_lasers(&input, &laser_target()).unwrap();
    assert!(!result.changed);
    assert_eq!(result.references, input);
    let mut input = input;
    input.calibration.laser_powers = SavedField::Missing;
    assert!(validate_lasers(&input, &laser_target()).is_err());
}

#[test]
fn laser_clear_threshold_is_strictly_greater_than_one_ten_thousandth() {
    let mut input = references();
    input.calibration.laser_powers = decoded(map(&[("Blue", 0.)]));
    let mut next = laser_target();
    next.laser_powers = Some(map(&[("Blue", 0.0001)]));
    let equal = validate_lasers(&input, &next).unwrap();
    assert!(equal.changed);
    assert_eq!(equal.references.height, input.height);
    let above = f64::from_bits(0.0001_f64.to_bits() + 1);
    next.laser_powers = Some(map(&[("Blue", above)]));
    let greater = validate_lasers(&input, &next).unwrap();
    assert!(greater
        .references
        .height
        .as_ref()
        .unwrap()
        .spectra
        .is_empty());
}

#[test]
fn small_gain_ratio_changes_retain_pulse_even_after_exact_context_changes() {
    let input = references();
    let mut next = target();
    next.height_qc = Some(map(&[("C1-H", 1.), ("C2-H", 2.)]));
    next.area_qc = Some(map(&[("C1-A", 2.), ("C2-A", 1.)]));
    // Absolute gain changes exceed 1e-7, but both ratios remain within 1e-7
    // of unity. The native second early-return compares ratios, not gains.
    next.channel_gains = Some(map(&[("C1", 100.000001), ("C2", 200.)]));
    let result = validate_gains(&input, &next).unwrap();
    assert!(result.changed);
    assert_eq!(result.references.height, input.height);
    assert_eq!(result.references.area, input.area);
    assert_eq!(
        result.references.calibration.channel_gains,
        decoded(next.channel_gains.unwrap())
    );
}

#[test]
fn shape_and_unknown_active_scalars_fail_without_invented_defaults() {
    let mut input = references();
    input.height.as_mut().unwrap().spectra[0].values = Some(vec![1.]);
    assert!(validate_gains(&input, &target()).is_err());
    let mut input = references();
    input.calibration.spectra_normal_to_data_peak = SavedField::Missing;
    assert!(validate_gains(&input, &target()).is_err());
    // A mode reset needs no normalization decision and must still succeed.
    let mut next = target();
    next.linear_gain = false;
    assert!(validate_gains(&input, &next)
        .unwrap()
        .references
        .height
        .as_ref()
        .unwrap()
        .spectra
        .is_empty());
    let mut input = references();
    input.height.as_mut().unwrap().spectra[0]
        .calibration
        .use_qc_gain_coefficients = SavedField::Missing;
    assert!(validate_gains(&input, &target()).is_err());
}

#[test]
fn overflowing_gain_qc_products_follow_native_unordered_comparison_fallback() {
    let mut input = references();
    let hq = map(&[("C1-H", f64::MAX), ("C2-H", f64::MAX)]);
    let aq = map(&[("C1-A", f64::MAX), ("C2-A", f64::MAX)]);
    input
        .height
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = decoded(hq.clone());
    input
        .area
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = decoded(aq.clone());
    let mut next = target();
    next.height_qc = Some(hq);
    next.area_qc = Some(aq);
    let result = validate_gains(&input, &next).unwrap();
    // Both old and new effective gains overflow to infinity. Their difference
    // is NaN, so native `abs(delta) > threshold` is false and QC factor stays 1.
    // Raw C1 gain still changes, forcing the row transformation branch to run.
    assert!(result.changed);
    for p in [&result.references.height, &result.references.area] {
        let p = p.as_ref().unwrap();
        close(spectrum_values(p), &[1., 0.5]);
        close(p.backgrounds[0].values.as_ref().unwrap(), &[10., 20.]);
    }
}

#[test]
fn mode_reset_does_not_require_unknown_source_qc_maps() {
    let mut input = references();
    input
        .height
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = SavedField::Missing;
    input
        .area
        .as_mut()
        .unwrap()
        .channel_parameter_qc_gain_coefficients = SavedField::Invalid {
        error: "unreadable saved QC".into(),
    };
    let mut next = target();
    next.linear_gain = false;
    let result = validate_gains(&input, &next).unwrap();
    assert!(result.changed);
    for p in [&result.references.height, &result.references.area] {
        let p = p.as_ref().unwrap();
        assert!(p.spectra.is_empty());
        assert!(p.channels.is_empty());
        assert_eq!(p.channel_parameter_qc_gain_coefficients, SavedField::Null);
    }
}
